"""Client adapter and response mapper for the ABC Shield AI/RAG microservice."""

import base64
import gzip
import hashlib
import ipaddress
import json
import time
import uuid
import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple, Union

from urllib.parse import urlencode, urlparse
import httpx

from app.core.config import settings
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ServiceUnavailableError,
    ValidationError,
)
from app.security.rag_gateway_guard import (
    CORPUS_PUBLIC_AND_PROJECT_TENANT,
    CORPUS_PUBLIC_CANONICAL_ONLY,
    CORPUS_PROJECT_TENANT_ONLY,
    GatewayAuthzContext,
    compute_grant_sha256,
    sign_internal_request,
)

logger = logging.getLogger(__name__)


class StaleAuthorizationError(ConflictError):
    """Raised when :8001 rejects an authz_epoch superseded by a concurrent revocation/delete."""


class DetachedGrantCacheMissError(ConflictError):
    """Raised when :8001 requires the detached allowlist snapshot to be re-pushed."""


class RAGServiceClient:
    """HTTP client communicating with the isolated ABC Shield AI/RAG FastAPI microservice."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout: Optional[float] = None,
    ):
        self.base_url = (base_url or settings.RAG_SERVICE_URL).rstrip("/")
        self.timeout = timeout or settings.RAG_SERVICE_TIMEOUT_SECONDS

    def _is_loopback_target(self) -> bool:
        """Return True when base_url targets localhost/loopback so service calls bypass external proxies."""
        host = (urlparse(self.base_url).hostname or "").strip().lower()
        if host == "localhost" or host.endswith(".localhost"):
            return True
        try:
            return ipaddress.ip_address(host).is_loopback
        except ValueError:
            return False

    def _build_http_client(self) -> httpx.Client:
        """Create a narrowly scoped httpx.Client disabling env proxies strictly for loopback targets."""
        return httpx.Client(
            timeout=self.timeout,
            trust_env=not self._is_loopback_target(),
        )

    def _signed_request(
        self,
        method: str,
        path: str,
        *,
        query_string: str = "",
        payload: Optional[Dict[str, Any]] = None,
        verified_user_id: Union[int, str],
        verified_project_id: Optional[Union[int, str]],
        corpus_scope: str,
        authz_epoch: int = 0,
        authz_mode: str = "SCOPED_EMPTY",
        authz_count: int = 0,
        authz_grant_id: str = "",
        authz_grant_sha256: Optional[str] = None,
    ) -> Any:
        method_upper = method.strip().upper()
        if payload is not None and method_upper != "GET":
            body_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            if len(body_bytes) > settings.RAG_MAX_REQUEST_BODY_BYTES:
                raise ValidationError(
                    f"Request payload ({len(body_bytes)} bytes) exceeds maximum limit {settings.RAG_MAX_REQUEST_BODY_BYTES} bytes."
                )
        else:
            body_bytes = b""

        grant_sha = authz_grant_sha256 or compute_grant_sha256(())
        headers = sign_internal_request(
            method=method_upper,
            path=path,
            query_string=query_string,
            body_bytes=body_bytes,
            verified_user_id=verified_user_id,
            verified_project_id=verified_project_id,
            corpus_scope=corpus_scope,
            project_authz_epoch=authz_epoch,
            authz_mode=authz_mode,
            authz_count=authz_count,
            authz_grant_id=authz_grant_id,
            authz_grant_sha256=grant_sha,
        )
        if body_bytes:
            headers["Content-Type"] = "application/json"

        url = f"{self.base_url}{path}?{query_string}" if query_string else f"{self.base_url}{path}"
        try:
            with self._build_http_client() as client:
                resp = client.request(
                    method=method_upper,
                    url=url,
                    content=body_bytes if body_bytes else None,
                    headers=headers,
                )
        except httpx.ConnectError as exc:
            logger.error("AI/RAG service connection error on %s %s: %s", method_upper, path, exc)
            raise ServiceUnavailableError("Unable to reach AI/RAG service.")
        except httpx.TimeoutException as exc:
            logger.error("AI/RAG service timeout on %s %s: %s", method_upper, path, exc)
            raise ServiceUnavailableError("AI/RAG service request timed out.")

        if resp.status_code == 200:
            return resp.json()

        detail = resp.text
        try:
            detail = resp.json().get("detail", resp.text)
        except Exception:
            pass

        if resp.status_code == 403:
            raise ForbiddenError(detail)
        if resp.status_code == 404:
            raise NotFoundError(detail)
        if resp.status_code == 409:
            raise ConflictError(detail)
        if resp.status_code == 422:
            raise ValidationError(detail)
        raise ServiceUnavailableError(
            f"AI/RAG request {method_upper} {path} failed (HTTP {resp.status_code}): {detail}"
        )

    def get_human_reviews(
        self,
        *,
        verified_user_id: Union[int, str],
        project_id: Optional[Union[int, str]] = None,
        public_only: bool = False,
        status_filter: Optional[str] = None,
        include_closed: bool = True,
        authz_ctx: Optional[GatewayAuthzContext] = None,
    ) -> List[Dict[str, Any]]:
        params: List[Tuple[str, str]] = []
        if authz_ctx is not None and not public_only:
            eff_pid = str(authz_ctx.verified_project_id) if authz_ctx.verified_project_id is not None else None
            params.append(("project_id", eff_pid or ""))
            scope = authz_ctx.corpus_scope
            epoch = authz_ctx.project_authz_epoch
            mode = authz_ctx.authz_mode
            count = authz_ctx.authz_count
            grant_id = authz_ctx.authz_grant_id
            grant_sha = authz_ctx.authz_grant_sha256
        elif public_only or project_id is None:
            params.append(("public_only", "true"))
            eff_pid = None
            scope = CORPUS_PUBLIC_CANONICAL_ONLY
            epoch = 0
            mode = "SCOPED_EMPTY"
            count = 0
            grant_id = ""
            grant_sha = None
        else:
            eff_pid = str(project_id)
            params.append(("project_id", eff_pid))
            scope = CORPUS_PUBLIC_AND_PROJECT_TENANT
            epoch = 0
            mode = "SCOPED_EMPTY"
            count = 0
            grant_id = ""
            grant_sha = None

        if status_filter and status_filter.strip():
            params.append(("status", status_filter.strip().upper()))
        params.append(("include_closed", "true" if include_closed else "false"))

        query_string = urlencode(params)
        data = self._signed_request(
            "GET",
            "/api/v1/human-reviews",
            query_string=query_string,
            verified_user_id=verified_user_id,
            verified_project_id=eff_pid,
            corpus_scope=scope,
            authz_epoch=epoch,
            authz_mode=mode,
            authz_count=count,
            authz_grant_id=grant_id,
            authz_grant_sha256=grant_sha,
        )
        return data if isinstance(data, list) else []

    def update_human_review(
        self,
        review_id: str,
        *,
        status_value: str,
        reviewer_notes: Optional[str] = None,
        reviewed_by: Optional[str] = None,
        verified_user_id: Union[int, str],
        project_id: Optional[Union[int, str]] = None,
        authz_ctx: Optional[GatewayAuthzContext] = None,
    ) -> Dict[str, Any]:
        import re as _re
        clean_id = (review_id or "").strip()
        if not _re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", clean_id):
            raise ValidationError("Invalid human review identifier.")

        payload: Dict[str, Any] = {"status": status_value.strip().upper()}
        if reviewer_notes is not None:
            payload["reviewer_notes"] = reviewer_notes
        if reviewed_by is not None:
            payload["reviewed_by"] = reviewed_by

        if authz_ctx is not None:
            eff_pid = authz_ctx.verified_project_id
            scope = authz_ctx.corpus_scope
            epoch = authz_ctx.project_authz_epoch
            mode = authz_ctx.authz_mode
            count = authz_ctx.authz_count
            grant_id = authz_ctx.authz_grant_id
            grant_sha = authz_ctx.authz_grant_sha256
        elif project_id is not None:
            eff_pid = str(project_id)
            scope = CORPUS_PUBLIC_AND_PROJECT_TENANT
            epoch = 0
            mode = "SCOPED_EMPTY"
            count = 0
            grant_id = ""
            grant_sha = None
        else:
            eff_pid = None
            scope = CORPUS_PUBLIC_CANONICAL_ONLY
            epoch = 0
            mode = "SCOPED_EMPTY"
            count = 0
            grant_id = ""
            grant_sha = None

        return self._signed_request(
            "PATCH",
            f"/api/v1/human-reviews/{clean_id}",
            payload=payload,
            verified_user_id=verified_user_id,
            verified_project_id=eff_pid,
            corpus_scope=scope,
            authz_epoch=epoch,
            authz_mode=mode,
            authz_count=count,
            authz_grant_id=grant_id,
            authz_grant_sha256=grant_sha,
        )

    def _build_signed_post_bytes(
        self,
        path: str,
        payload: Dict[str, Any],
        *,
        verified_user_id: Union[int, str],
        verified_project_id: Optional[Union[int, str]],
        corpus_scope: str,
        authz_epoch: int,
        authz_mode: str,
        authz_count: int,
        authz_grant_id: str,
        authz_grant_sha256: str,
    ) -> tuple[bytes, Dict[str, str]]:
        body_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if len(body_bytes) > settings.RAG_MAX_REQUEST_BODY_BYTES:
            raise ValidationError(
                f"Request payload ({len(body_bytes)} bytes) exceeds maximum limit {settings.RAG_MAX_REQUEST_BODY_BYTES} bytes."
            )
        headers = sign_internal_request(
            method="POST",
            path=path,
            query_string="",
            body_bytes=body_bytes,
            verified_user_id=verified_user_id,
            verified_project_id=verified_project_id,
            corpus_scope=corpus_scope,
            project_authz_epoch=authz_epoch,
            authz_mode=authz_mode,
            authz_count=authz_count,
            authz_grant_id=authz_grant_id,
            authz_grant_sha256=authz_grant_sha256,
        )
        headers["Content-Type"] = "application/json"
        return body_bytes, headers

    def _signed_post(
        self,
        path: str,
        payload: Dict[str, Any],
        *,
        verified_user_id: Union[int, str],
        verified_project_id: Optional[Union[int, str]],
        corpus_scope: str,
        authz_epoch: int = 0,
        authz_mode: str = "SCOPED_EMPTY",
        authz_count: int = 0,
        authz_grant_id: str = "",
        authz_grant_sha256: Optional[str] = None,
    ) -> Dict[str, Any]:
        grant_sha = authz_grant_sha256 or compute_grant_sha256(())
        body_bytes, headers = self._build_signed_post_bytes(
            path=path,
            payload=payload,
            verified_user_id=verified_user_id,
            verified_project_id=verified_project_id,
            corpus_scope=corpus_scope,
            authz_epoch=authz_epoch,
            authz_mode=authz_mode,
            authz_count=authz_count,
            authz_grant_id=authz_grant_id,
            authz_grant_sha256=grant_sha,
        )
        url = f"{self.base_url}{path}"
        try:
            with self._build_http_client() as client:
                resp = client.post(url, content=body_bytes, headers=headers)
        except httpx.ConnectError as e:
            logger.error("RAG microservice unreachable on %s: %s", url, e)
            raise ServiceUnavailableError(
                "The regulatory AI intelligence service is currently unreachable on port 8001. "
                "Please verify that the ABC Shield service is started."
            ) from e
        except httpx.TimeoutException as e:
            logger.error("RAG microservice timed out on %s: %s", url, e)
            raise ServiceUnavailableError(
                f"The regulatory AI intelligence service timed out after {self.timeout}s."
            ) from e

        if resp.status_code == 200:
            return resp.json()
        if resp.status_code == 409:
            detail = resp.text
            if "AUTHZ_GRANT_CACHE_MISS" in detail:
                raise DetachedGrantCacheMissError(detail)
            if "STALE_AUTHORIZATION_EPOCH" in detail or "AUTHZ_GRANT_EXPIRED" in detail:
                raise StaleAuthorizationError(detail)
            raise ConflictError(f"RAG service conflict: {detail}")
        if resp.status_code in (413, 422):
            raise ValidationError(f"RAG service validation failed: {resp.text}")
        if resp.status_code in (401, 403):
            raise ServiceUnavailableError(f"Internal RAG service authentication failed (HTTP {resp.status_code}).")
        raise ServiceUnavailableError(
            f"RAG service returned unexpected status HTTP {resp.status_code}: {resp.text}"
        )

    def push_authz_snapshot(self, authz_ctx: GatewayAuthzContext) -> Dict[str, Any]:
        """Push compressed signed allowlist snapshot for large projects (> 2,000 docs)."""
        assert authz_ctx.verified_project_id is not None
        raw_json = json.dumps(list(authz_ctx.authorized_doc_ids), separators=(",", ":")).encode("utf-8")
        gz_bytes = gzip.compress(raw_json)
        snapshot_payload = {
            "grant_id": authz_ctx.grant_id,
            "project_id": authz_ctx.verified_project_id,
            "actor_user_id": str(authz_ctx.actor_user_id),
            "authz_epoch": authz_ctx.authz_epoch,
            "doc_count": len(authz_ctx.authorized_doc_ids),
            "grant_sha256": authz_ctx.grant_sha256,
            "gzip_doc_ids_b64": base64.b64encode(gz_bytes).decode("ascii"),
            "ttl_seconds": 120,
        }
        return self._signed_post(
            "/internal/v1/tenant/authz-snapshots",
            snapshot_payload,
            verified_user_id=authz_ctx.actor_user_id,
            verified_project_id=authz_ctx.verified_project_id,
            corpus_scope=authz_ctx.corpus_scope,
            authz_epoch=authz_ctx.authz_epoch,
            authz_mode="SCOPED_EMPTY",
            authz_count=0,
        )

    def _attach_authz_grant_to_payload(
        self,
        payload: Dict[str, Any],
        authz_ctx: Optional[GatewayAuthzContext],
        fallback_project_id: Optional[Union[int, str]],
        tenant_only: bool,
    ) -> tuple[Union[int, str], Optional[str], str, int, str, int, str, str]:
        if authz_ctx is not None:
            if authz_ctx.grant_mode == "INLINE_GRANT":
                payload["_internal_authz_grant"] = {
                    "grant_id": authz_ctx.grant_id,
                    "project_id": authz_ctx.verified_project_id,
                    "actor_user_id": str(authz_ctx.actor_user_id),
                    "epoch": authz_ctx.authz_epoch,
                    "expires_at": time.time() + settings.RAG_GRANT_TTL_SECONDS,
                    "doc_ids": list(authz_ctx.authorized_doc_ids),
                }
            elif authz_ctx.grant_mode == "DETACHED_GRANT":
                self.push_authz_snapshot(authz_ctx)
            return (
                authz_ctx.actor_user_id,
                authz_ctx.verified_project_id,
                authz_ctx.corpus_scope,
                authz_ctx.authz_epoch,
                authz_ctx.grant_mode,
                len(authz_ctx.authorized_doc_ids),
                authz_ctx.grant_id,
                authz_ctx.grant_sha256,
            )

        pid_str = str(fallback_project_id) if fallback_project_id is not None else None
        if pid_str is None:
            return (
                "service:system",
                None,
                CORPUS_PUBLIC_CANONICAL_ONLY,
                0,
                "NONE",
                0,
                "",
                compute_grant_sha256(()),
            )
        scope = CORPUS_PROJECT_TENANT_ONLY if tenant_only else CORPUS_PUBLIC_AND_PROJECT_TENANT
        return (
            "service:system",
            pid_str,
            scope,
            0,
            "SCOPED_EMPTY",
            0,
            "",
            compute_grant_sha256(()),
        )

    def stage_tenant_document(
        self,
        *,
        project_id: Union[int, str],
        document_id: Union[int, str],
        document_owner_id: Union[int, str],
        actor_user_id: Union[int, str],
        visibility: str,
        fence_epoch: int,
        document_sha256: str,
        filename: str,
        chunks: List[Dict[str, Any]],
        category: Optional[str] = None,
        project_jurisdiction: Optional[str] = None,
        created_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        pid = str(project_id)
        payload: Dict[str, Any] = {
            "project_id": pid,
            "document_id": str(document_id),
            "document_owner_id": str(document_owner_id),
            "owner_user_id": str(document_owner_id),
            "actor_user_id": str(actor_user_id),
            "visibility": visibility,
            "fence_epoch": fence_epoch,
            "document_sha256": document_sha256,
            "filename": filename,
            "replace_existing": True,
            "chunks": chunks,
        }
        if category:
            payload["category"] = category
        if project_jurisdiction:
            payload["project_jurisdiction"] = project_jurisdiction
        if created_at:
            payload["created_at"] = created_at
        return self._signed_post(
            "/internal/v1/tenant/documents/stage",
            payload,
            verified_user_id=actor_user_id,
            verified_project_id=pid,
            corpus_scope=CORPUS_PROJECT_TENANT_ONLY,
            authz_epoch=fence_epoch,
            authz_mode="SCOPED_EMPTY",
        )

    def activate_tenant_document(
        self,
        *,
        project_id: Union[int, str],
        document_id: Union[int, str],
        actor_user_id: Union[int, str],
        fence_epoch: int,
    ) -> Dict[str, Any]:
        pid = str(project_id)
        return self._signed_post(
            "/internal/v1/tenant/documents/activate",
            {"project_id": pid, "document_id": str(document_id), "fence_epoch": fence_epoch},
            verified_user_id=actor_user_id,
            verified_project_id=pid,
            corpus_scope=CORPUS_PROJECT_TENANT_ONLY,
            authz_epoch=fence_epoch,
            authz_mode="SCOPED_EMPTY",
        )

    def deactivate_tenant_document(
        self,
        *,
        project_id: Union[int, str],
        document_id: Union[int, str],
        actor_user_id: Union[int, str],
        fence_epoch: int,
    ) -> Dict[str, Any]:
        pid = str(project_id)
        return self._signed_post(
            "/internal/v1/tenant/documents/deactivate",
            {"project_id": pid, "document_id": str(document_id), "fence_epoch": fence_epoch},
            verified_user_id=actor_user_id,
            verified_project_id=pid,
            corpus_scope=CORPUS_PROJECT_TENANT_ONLY,
            authz_epoch=fence_epoch,
            authz_mode="SCOPED_EMPTY",
        )

    def revoke_tenant_document(
        self,
        *,
        project_id: Union[int, str],
        document_id: Union[int, str],
        actor_user_id: Union[int, str],
        fence_epoch: int,
    ) -> Dict[str, Any]:
        pid = str(project_id)
        return self._signed_post(
            "/internal/v1/tenant/documents/revoke",
            {"project_id": pid, "document_id": str(document_id), "fence_epoch": fence_epoch},
            verified_user_id=actor_user_id,
            verified_project_id=pid,
            corpus_scope=CORPUS_PROJECT_TENANT_ONLY,
            authz_epoch=fence_epoch,
            authz_mode="SCOPED_EMPTY",
        )

    def purge_tenant_project(
        self,
        *,
        project_id: Union[int, str],
        actor_user_id: Union[int, str],
        fence_epoch: int,
    ) -> Dict[str, Any]:
        pid = str(project_id)
        return self._signed_post(
            "/internal/v1/tenant/projects/purge",
            {"project_id": pid, "fence_epoch": fence_epoch},
            verified_user_id=actor_user_id,
            verified_project_id=pid,
            corpus_scope=CORPUS_PROJECT_TENANT_ONLY,
            authz_epoch=fence_epoch,
            authz_mode="SCOPED_EMPTY",
        )

    def check_health(self) -> Dict[str, Any]:
        """Query the remote RAG microservice health endpoint."""
        url = f"{self.base_url}/api/v1/health"
        try:
            with self._build_http_client() as client:
                resp = client.get(url)
                if resp.status_code == 200:
                    data = resp.json()
                    return {
                        "status": "connected",
                        "service_status": data.get("status", "ok"),
                        "chromadb_status": data.get("chromadb_status", "connected"),
                        "rag_pipeline_initialized": data.get("rag_pipeline_initialized", True),
                        "details": data,
                    }
                return {
                    "status": "degraded",
                    "status_code": resp.status_code,
                    "error": f"RAG service returned HTTP {resp.status_code}",
                }
        except httpx.ConnectError:
            logger.warning("Failed to connect to RAG service at %s", url)
            return {
                "status": "unreachable",
                "error": f"Connection refused on {self.base_url}",
            }
        except httpx.TimeoutException:
            logger.warning("Timeout connecting to RAG service at %s", url)
            return {
                "status": "timeout",
                "error": f"Health probe timed out after {self.timeout}s",
            }
        except Exception as e:
            logger.error("Unexpected error checking RAG service health: %s", e)
            return {
                "status": "error",
                "error": str(e),
            }

    def query_rag(
        self,
        query: str,
        project_id: Optional[Union[int, str]] = None,
        requirement_ids: Optional[List[str]] = None,
        advisor_advice_ids: Optional[List[Union[int, str]]] = None,
        context: Optional[Dict[str, Any]] = None,
        scope_tenant_documents: bool = False,
        authz_ctx: Optional[GatewayAuthzContext] = None,
    ) -> Dict[str, Any]:
        """Forward a signed regulatory query to the ABC Shield RAG microservice."""
        clean_query = query.strip()
        if not clean_query:
            raise ValidationError("Query cannot be empty or whitespace-only.")

        payload: Dict[str, Any] = {"query": clean_query}
        effective_pid = authz_ctx.verified_project_id if authz_ctx is not None else (
            str(project_id) if project_id is not None else None
        )
        if effective_pid is not None:
            payload["project_id"] = effective_pid
        ctx = dict(context) if context else {}
        ctx.pop("project_id", None)
        if ctx:
            payload["context"] = ctx
        if requirement_ids:
            payload["requirement_ids"] = requirement_ids
        if advisor_advice_ids:
            payload["advisor_advice_ids"] = [str(x) for x in advisor_advice_ids]

        user_id, v_pid, scope, epoch, mode, count, gid, gsha = self._attach_authz_grant_to_payload(
            payload, authz_ctx, project_id, scope_tenant_documents
        )
        try:
            return self._signed_post(
                "/api/v1/query",
                payload,
                verified_user_id=user_id,
                verified_project_id=v_pid,
                corpus_scope=scope,
                authz_epoch=epoch,
                authz_mode=mode,
                authz_count=count,
                authz_grant_id=gid,
                authz_grant_sha256=gsha,
            )
        except DetachedGrantCacheMissError:
            if authz_ctx is not None and authz_ctx.grant_mode == "DETACHED_GRANT":
                self.push_authz_snapshot(authz_ctx)
                return self._signed_post(
                    "/api/v1/query",
                    payload,
                    verified_user_id=user_id,
                    verified_project_id=v_pid,
                    corpus_scope=scope,
                    authz_epoch=epoch,
                    authz_mode=mode,
                    authz_count=count,
                    authz_grant_id=gid,
                    authz_grant_sha256=gsha,
                )
            raise

    def _sanitize_advisor_payload(self, adv: Dict[str, Any], default_id: str = "ADV-001") -> Dict[str, Any]:
        """Strip extra non-schema fields to comply with strict Pydantic models in the RAG microservice."""
        clean = {
            "advice_id": str(adv.get("advice_id") or default_id),
            "advisor_name": str(adv.get("advisor_name") or "Advisor"),
            "advice_text": str(adv.get("advice_text") or adv.get("recommendation") or adv.get("title") or ""),
        }
        ref = adv.get("source_reference") or adv.get("source_ref") or adv.get("source") or adv.get("title")
        if ref:
            clean["source_reference"] = str(ref)
        return clean

    def compare_advice(
        self,
        advisor_1: Dict[str, Any],
        advisor_2: Dict[str, Any],
        comparison_id: Optional[str] = None,
        project_id: Optional[Union[int, str]] = None,
        requirement_ids: Optional[List[str]] = None,
        context: Optional[Dict[str, Any]] = None,
        authz_ctx: Optional[GatewayAuthzContext] = None,
    ) -> Dict[str, Any]:
        """Forward a signed advisor advice comparison request to the ABC Shield RAG microservice."""
        payload: Dict[str, Any] = {
            "advisor_1": self._sanitize_advisor_payload(advisor_1, "ADV-101"),
            "advisor_2": self._sanitize_advisor_payload(advisor_2, "ADV-102"),
        }
        if comparison_id:
            payload["comparison_id"] = comparison_id
        effective_pid = authz_ctx.verified_project_id if authz_ctx is not None else (
            str(project_id) if project_id is not None else None
        )
        if effective_pid is not None:
            payload["project_id"] = effective_pid
        if requirement_ids:
            payload["requirement_ids"] = requirement_ids
        if context:
            ctx = dict(context)
            ctx.pop("project_id", None)
            if ctx:
                payload["context"] = ctx

        user_id, v_pid, scope, epoch, mode, count, gid, gsha = self._attach_authz_grant_to_payload(
            payload, authz_ctx, project_id, False
        )
        try:
            return self._signed_post(
                "/api/v1/compare",
                payload,
                verified_user_id=user_id,
                verified_project_id=v_pid,
                corpus_scope=scope,
                authz_epoch=epoch,
                authz_mode=mode,
                authz_count=count,
                authz_grant_id=gid,
                authz_grant_sha256=gsha,
            )
        except DetachedGrantCacheMissError:
            if authz_ctx is not None and authz_ctx.grant_mode == "DETACHED_GRANT":
                self.push_authz_snapshot(authz_ctx)
                return self._signed_post(
                    "/api/v1/compare",
                    payload,
                    verified_user_id=user_id,
                    verified_project_id=v_pid,
                    corpus_scope=scope,
                    authz_epoch=epoch,
                    authz_mode=mode,
                    authz_count=count,
                    authz_grant_id=gid,
                    authz_grant_sha256=gsha,
                )
            raise


APPROVAL_EXPLICIT_APPROVED = "EXPLICIT_APPROVED"
APPROVAL_EXPLICIT_UNAPPROVED = "EXPLICIT_UNAPPROVED"
APPROVAL_METADATA_OMITTED = "METADATA_OMITTED"

AGGREGATE_NO_EVIDENCE = "NO_EVIDENCE"
AGGREGATE_MIXED = "MIXED"

_APPROVAL_PRECEDENCE = {
    APPROVAL_EXPLICIT_UNAPPROVED: 3,
    APPROVAL_METADATA_OMITTED: 2,
    APPROVAL_EXPLICIT_APPROVED: 1,
}
_UNAPPROVED_STATUS_MARKERS = (
    "PENDING",
    "UNAPPROVED",
    "CANDIDATE",
    "REJECTED",
    "CHANGES_REQUESTED",
    "AWAITING",
)
_APPROVED_STATUS_EXACT = frozenset({"APPROVED", "VALIDATED", "SME_APPROVED"})
_AMBIGUOUS_ENTITY = object()


def classify_item_approval(item: Dict[str, Any]) -> str:
    """Classify an evidence/citation/provenance item into the strict tri-state approval model."""
    if not isinstance(item, dict):
        return APPROVAL_METADATA_OMITTED
    raw_flag = item.get("is_approved_for_rag")
    if raw_flag is True:
        return APPROVAL_EXPLICIT_APPROVED
    if raw_flag is False:
        return APPROVAL_EXPLICIT_UNAPPROVED

    raw_status = str(item.get("validation_status") or item.get("validationStatus") or "").strip()
    if raw_status:
        upper_status = raw_status.upper()
        if any(marker in upper_status for marker in _UNAPPROVED_STATUS_MARKERS):
            return APPROVAL_EXPLICIT_UNAPPROVED
        if upper_status in _APPROVED_STATUS_EXACT:
            return APPROVAL_EXPLICIT_APPROVED

    return APPROVAL_METADATA_OMITTED


def _clean_id_token(val: Any) -> str:
    if val is None:
        return ""
    return str(val).strip()


def evaluate_def27_governance(
    rag_result: Dict[str, Any],
    *,
    is_comparison: bool = False,
) -> Dict[str, Any]:
    """Pure deterministic DEF-27 evaluator with non-collapsing unique evidence & tri-state approval.

    Performs zero database writes.
    """
    if not isinstance(rag_result, dict):
        rag_result = {}

    meta_raw = rag_result.get("metadata")
    if not isinstance(meta_raw, dict):
        meta_raw = {}

    records: Dict[Any, Dict[str, Any]] = {}
    entity_to_chunk_key: Dict[Tuple[str, ...], Any] = {}
    list_occ: Dict[Tuple[str, Tuple[Any, ...]], int] = {}

    for list_name in ("retrieved_evidence", "citations", "provenance"):
        items = rag_result.get(list_name) or []
        if not isinstance(items, list):
            continue
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                continue

            cid = _clean_id_token(item.get("chunk_id"))
            did = _clean_id_token(item.get("document_id"))
            rid = _clean_id_token(item.get("record_id") or item.get("recordId"))
            sid = _clean_id_token(item.get("source_id") or item.get("sourceId"))
            cit_id = _clean_id_token(item.get("citation_id"))
            sec = _clean_id_token(item.get("section_article") or item.get("section")).lower()

            has_identifier = bool(cid or did or rid or sid or cit_id)
            if cid:
                canonical_key: Any = ("chunk", cid)
                if did or sid:
                    esig = ("ent_sig", did, sid, sec)
                    existing = entity_to_chunk_key.get(esig)
                    if existing is None:
                        entity_to_chunk_key[esig] = canonical_key
                    elif existing != canonical_key:
                        entity_to_chunk_key[esig] = _AMBIGUOUS_ENTITY
            elif did or rid or sid or cit_id:
                matched_chunk_key = None
                if (did or sid) and list_name != "retrieved_evidence":
                    esig = ("ent_sig", did, sid, sec)
                    candidate = entity_to_chunk_key.get(esig)
                    if candidate is not None and candidate is not _AMBIGUOUS_ENTITY:
                        if list_occ.get((list_name, esig), 0) == 0:
                            matched_chunk_key = candidate
                        list_occ[(list_name, esig)] = list_occ.get((list_name, esig), 0) + 1

                if matched_chunk_key is not None:
                    canonical_key = matched_chunk_key
                else:
                    base_entity: Tuple[Any, ...] = (
                        ("entity", did, rid, sid, sec) if (did or rid or sid) else ("cit", cit_id, sec)
                    )
                    occ = list_occ.get((list_name, base_entity), 0)
                    list_occ[(list_name, base_entity)] = occ + 1
                    canonical_key = (*base_entity, occ)
            else:
                ttl = _clean_id_token(item.get("title") or item.get("sourceTitle") or item.get("regulation"))
                url = _clean_id_token(item.get("official_source") or item.get("officialSource") or item.get("url") or item.get("sourceUrl"))
                txt = _clean_id_token(item.get("text") or item.get("content"))
                fp = hashlib.sha256(f"{ttl}|{sec}|{url}|{txt}".encode("utf-8")).hexdigest()[:16]
                canonical_key = ("unkeyed", list_name, idx, fp)

            item_state = classify_item_approval(item)
            existing_rec = records.get(canonical_key)
            if existing_rec is None:
                records[canonical_key] = {
                    "state": item_state,
                    "has_identifier": has_identifier,
                }
            else:
                if _APPROVAL_PRECEDENCE[item_state] > _APPROVAL_PRECEDENCE[existing_rec["state"]]:
                    existing_rec["state"] = item_state
                existing_rec["has_identifier"] = existing_rec["has_identifier"] and has_identifier

    approved_count = sum(1 for r in records.values() if r["state"] == APPROVAL_EXPLICIT_APPROVED)
    unapproved_count = sum(1 for r in records.values() if r["state"] == APPROVAL_EXPLICIT_UNAPPROVED)
    omitted_count = sum(1 for r in records.values() if r["state"] == APPROVAL_METADATA_OMITTED)
    total_unique = len(records)
    has_unkeyed = any(not r["has_identifier"] for r in records.values())

    if total_unique == 0:
        approval_state = AGGREGATE_NO_EVIDENCE
    elif approved_count == total_unique:
        approval_state = APPROVAL_EXPLICIT_APPROVED
    elif unapproved_count == total_unique:
        approval_state = APPROVAL_EXPLICIT_UNAPPROVED
    elif omitted_count == total_unique:
        approval_state = APPROVAL_METADATA_OMITTED
    else:
        approval_state = AGGREGATE_MIXED

    raw_status = str(rag_result.get("status") or "").strip().upper()
    grounded_val = rag_result.get("grounded") is True
    gap_raw = rag_result.get("gap")
    has_gap = bool(
        (isinstance(gap_raw, dict) and (gap_raw.get("is_gap") or gap_raw.get("isGapDetected")))
        or meta_raw.get("has_gap", False)
    )
    conflicts_raw = rag_result.get("conflicts") or []
    differences_raw = rag_result.get("differences") or []
    has_conflict = bool(
        conflicts_raw
        or differences_raw
        or raw_status in ("CONFLICTING_EVIDENCE", "CONFLICT_DETECTED")
    )
    bad_status = raw_status in (
        "INSUFFICIENT_EVIDENCE",
        "OUT_OF_SCOPE",
        "UNAPPROVED_EVIDENCE",
        "CONFLICTING_EVIDENCE",
        "NEEDS_HUMAN_REVIEW",
        "GAP_DETECTED",
        "NO_SOURCE_FOUND",
        "ERROR",
    )
    upstream_review = bool(
        meta_raw.get("requires_human_review") is True
        or rag_result.get("human_review_required") is True
    )

    requires_human_review = bool(
        is_comparison
        or has_conflict
        or has_gap
        or not grounded_val
        or bad_status
        or unapproved_count > 0
        or omitted_count > 0
        or approved_count == 0
        or has_unkeyed
        or upstream_review
    )

    has_candidate = unapproved_count > 0
    if total_unique == 0 and isinstance(meta_raw.get("has_candidate_evidence"), bool):
        has_candidate = bool(meta_raw.get("has_candidate_evidence"))

    return {
        "approval_state": approval_state,
        "unique_evidence_count": total_unique,
        "approved_evidence_count": approved_count,
        "unapproved_evidence_count": unapproved_count,
        "omitted_approval_evidence_count": omitted_count,
        "has_unkeyed_evidence": has_unkeyed,
        "requires_human_review": requires_human_review,
        "has_candidate_evidence": has_candidate,
        "has_gap": has_gap,
        "has_conflict": has_conflict,
    }


def corpus_metadata_fields(item: Dict[str, Any]) -> Dict[str, Any]:
    """Derive consistent tenant_id and corpus_source tags without mutating original flags."""
    pid = item.get("project_id")
    tid = item.get("tenant_id")
    if tid is None and pid is not None:
        tid = str(pid)
    source = item.get("corpus_source") or (
        "TENANT_PRIVATE" if pid is not None else "PUBLIC_SHARED"
    )
    return {"tenant_id": tid, "corpus_source": source}


def enrich_corpus_metadata_items(items: Any) -> List[Any]:
    """Preserve every existing item field while ensuring tenant_id and corpus_source are present."""
    if not isinstance(items, list):
        return []
    enriched: List[Any] = []
    for item in items:
        if isinstance(item, dict):
            updated = dict(item)
            updated.update(corpus_metadata_fields(item))
            enriched.append(updated)
        else:
            enriched.append(item)
    return enriched


def format_rag_response_for_frontend(
    rag_result: Dict[str, Any],
    query_text: str,
    project_id: Optional[Union[int, str]] = None,
) -> Dict[str, Any]:
    """Map ABC Shield microservice responses into the exact contract expected by Harshini's DashboardView.jsx."""
    citations_raw = rag_result.get("citations", [])
    provenance_raw = rag_result.get("provenance", [])
    conflicts_raw = rag_result.get("conflicts", [])
    differences_raw = rag_result.get("differences", [])
    relationships_raw = rag_result.get("relationships", [])
    retrieved_raw = rag_result.get("retrieved_evidence", [])
    meta_raw = rag_result.get("metadata", {}) or {}

    is_comparison = bool(differences_raw or rag_result.get("comparison_id"))
    gov = evaluate_def27_governance(rag_result, is_comparison=is_comparison)

    # Format citations preserving both statutory naming styles and omitted vs explicit approval state
    formatted_citations = []
    for c in citations_raw:
        if not isinstance(c, dict):
            continue
        sec = c.get("section_article") or c.get("section") or ""
        url = c.get("official_source") or c.get("sourceUrl") or c.get("url") or ""
        item_state = classify_item_approval(c)
        cit_entry: Dict[str, Any] = {
            "source_id": c.get("source_id", ""),
            "citation_id": c.get("citation_id", ""),
            "chunk_id": c.get("chunk_id", ""),
            "title": c.get("title") or c.get("sourceTitle") or c.get("regulation", ""),
            "regulation": c.get("regulation", ""),
            "regulator": c.get("regulator") or c.get("issuingAuthority") or "",
            "jurisdiction": c.get("jurisdiction", "UK"),
            "section": sec,
            "section_article": sec,
            "url": url,
            "official_source": url,
            "version_date": c.get("version_date", ""),
            "relevance_summary": c.get("relevance_summary") or c.get("relevanceSummary") or "",
            "applicability_rationale": c.get("applicability_rationale") or c.get("applicabilityRationale") or "",
            "formatted_citation": c.get("formatted_citation", ""),
            "project_id": c.get("project_id"),
            **corpus_metadata_fields(c),
            "document_id": c.get("document_id"),
            "visibility": c.get("visibility"),
            "approval_state": item_state,
        }
        if "validation_status" in c and c.get("validation_status") is not None:
            cit_entry["validation_status"] = c["validation_status"]
        elif "validationStatus" in c and c.get("validationStatus") is not None:
            cit_entry["validation_status"] = c["validationStatus"]
        if isinstance(c.get("is_approved_for_rag"), bool):
            cit_entry["is_approved_for_rag"] = c["is_approved_for_rag"]
        elif "is_approved_for_rag" in c:
            cit_entry["is_approved_for_rag"] = c["is_approved_for_rag"]
        formatted_citations.append(cit_entry)

    # Format provenance preserving both camelCase and snake_case and tri-state approval
    formatted_provenance = []
    for p in provenance_raw:
        if not isinstance(p, dict):
            continue
        sec = p.get("section_article") or p.get("section") or ""
        src = p.get("official_source") or p.get("officialSource") or ""
        vdate = str(p.get("version_date") or p.get("versionDate") or "")
        item_state = classify_item_approval(p)
        raw_vstatus = p.get("validation_status") if p.get("validation_status") is not None else p.get("validationStatus")
        prov_entry: Dict[str, Any] = {
            "recordId": p.get("record_id") or p.get("recordId") or "",
            "record_id": p.get("record_id") or p.get("recordId") or "",
            "sourceId": p.get("source_id") or p.get("sourceId") or "",
            "source_id": p.get("source_id") or p.get("sourceId") or "",
            "chunk_id": p.get("chunk_id", ""),
            "section": sec,
            "section_article": sec,
            "officialSource": src,
            "official_source": src,
            "versionDate": vdate,
            "version_date": vdate,
            "project_id": p.get("project_id"),
            **corpus_metadata_fields(p),
            "document_id": p.get("document_id"),
            "visibility": p.get("visibility"),
            "approval_state": item_state,
        }
        if raw_vstatus is not None:
            prov_entry["validationStatus"] = raw_vstatus
            prov_entry["validation_status"] = raw_vstatus
        if isinstance(p.get("is_approved_for_rag"), bool):
            prov_entry["is_approved_for_rag"] = p["is_approved_for_rag"]
        elif "is_approved_for_rag" in p:
            prov_entry["is_approved_for_rag"] = p["is_approved_for_rag"]
        formatted_provenance.append(prov_entry)

    # Format conflicts from either comparison differences or conflict findings
    formatted_conflicts = []
    # A. If comparing advice, differences are primary
    if differences_raw:
        for idx, diff in enumerate(differences_raw):
            formatted_conflicts.append({
                "conflictId": f"DIFF-{idx+1:03d}",
                "topic": diff.get("difference_type", "ADVICE_DIFFERENCE"),
                "advisorA": {
                    "name": rag_result.get("advisor_1", {}).get("advisor_name") or "Advisor 1",
                    "recommendation": diff.get("advisor_1_position", ""),
                },
                "advisorB": {
                    "name": rag_result.get("advisor_2", {}).get("advisor_name") or "Advisor 2",
                    "recommendation": diff.get("advisor_2_position", ""),
                },
                "contradictionType": diff.get("difference_type", "POLICY_DISCREPANCY"),
                "severity": "HIGH" if diff.get("is_contradiction") else "MEDIUM",
                "summary": diff.get("summary", ""),
            })
    # B. Also include any registered regulatory overlaps (CO-001, etc.)
    all_rel = relationships_raw or conflicts_raw
    for c in all_rel:
        cid = c.get("conflict_id") or c.get("conflictId") or f"CONF-{uuid.uuid4().hex[:4].upper()}"
        formatted_conflicts.append({
            "conflictId": cid,
            "conflict_id": cid,
            "topic": c.get("topic", "Regulatory Overlap"),
            "advisorA": {
                "name": c.get("source_1") or "Regulatory Source 1",
                "recommendation": c.get("requirement_comparison") or c.get("source_1", ""),
            },
            "advisorB": {
                "name": c.get("source_2") or "Regulatory Source 2",
                "recommendation": c.get("scope_difference") or c.get("source_2", ""),
            },
            "contradictionType": c.get("conflict_type") or "REGULATORY_OVERLAP",
            "severity": "MEDIUM",
            "relationship": c.get("relationship", ""),
            "message": c.get("message", ""),
        })

    # Status mapping matching frontend expectations in DashboardView.jsx
    raw_status = rag_result.get("status", "GROUNDED")
    if formatted_conflicts and raw_status in ("GROUNDED", "SUCCESS"):
        display_status = "CONFLICT_DETECTED"
    elif raw_status == "GROUNDED":
        display_status = "SUCCESS"
    else:
        display_status = raw_status

    answer_text = rag_result.get("answer") or ""
    if not answer_text and differences_raw:
        answer_text = (
            f"Advice comparison complete: Identified {len(differences_raw)} difference(s) "
            f"and {len(relationships_raw)} regulatory relationship(s). "
            f"{rag_result.get('disclaimer', '')}"
        )

    # Operational metadata (DEF-27 unified deterministic governance)
    disclaimer_text = (
        rag_result.get("disclaimer")
        or meta_raw.get("disclaimer")
        or "Grounded AI synthesis derived from statutory corpus. Requires human compliance officer ratification."
    )

    gap_raw = rag_result.get("gap")
    resolved_gap_type = meta_raw.get("gap_type")
    if isinstance(gap_raw, dict):
        resolved_gap_type = gap_raw.get("gap_type") or gap_raw.get("description") or resolved_gap_type

    metadata = {
        "retrieved_count": meta_raw.get("retrieved_count", len(retrieved_raw)),
        "approved_evidence_count": gov["approved_evidence_count"],
        "unique_evidence_count": gov["unique_evidence_count"],
        "unapproved_evidence_count": gov["unapproved_evidence_count"],
        "omitted_approval_evidence_count": gov["omitted_approval_evidence_count"],
        "approval_state": gov["approval_state"],
        "citation_count": len(formatted_citations),
        "conflict_count": len(formatted_conflicts),
        "has_gap": gov["has_gap"],
        "gap_type": resolved_gap_type,
        "requires_human_review": gov["requires_human_review"],
        "has_candidate_evidence": gov["has_candidate_evidence"],
        "disclaimer": disclaimer_text,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

    # Format gap ensuring both snake_case and camelCase
    if gap_raw and isinstance(gap_raw, dict):
        is_gap = bool(gap_raw.get("is_gap") or gap_raw.get("isGapDetected") or meta_raw.get("has_gap", False))
        gap_type = gap_raw.get("gap_type") or gap_raw.get("description") or meta_raw.get("gap_type")
        formatted_gap = {
            "is_gap": is_gap,
            "isGapDetected": is_gap,
            "gap_type": str(gap_type) if gap_type else None,
            "description": str(gap_type) if gap_type else None,
            "message": gap_raw.get("message") or gap_raw.get("user_safe_message") or "",
            "user_safe_message": gap_raw.get("user_safe_message") or gap_raw.get("message") or "",
        }
    else:
        is_gap = bool(meta_raw.get("has_gap", False))
        gap_type = meta_raw.get("gap_type")
        formatted_gap = {
            "is_gap": is_gap,
            "isGapDetected": is_gap,
            "gap_type": str(gap_type) if gap_type else None,
            "description": str(gap_type) if gap_type else None,
            "message": "",
            "user_safe_message": "",
        }

    # Format retrieved evidence chunks while preserving omitted vs explicit approval state
    formatted_evidence = []
    for ev in retrieved_raw:
        if not isinstance(ev, dict):
            continue
        item_state = classify_item_approval(ev)
        ev_entry: Dict[str, Any] = {
            "chunk_id": ev.get("chunk_id", ""),
            "content": ev.get("text") or ev.get("content") or "",
            "text": ev.get("text") or ev.get("content") or "",
            "regulation": ev.get("regulation", ""),
            "regulator": ev.get("regulator", ""),
            "section_article": ev.get("section_article") or ev.get("section") or "",
            "title": ev.get("title", ""),
            "similarity_score": ev.get("similarity_score"),
            "project_id": ev.get("project_id"),
            **corpus_metadata_fields(ev),
            "document_id": ev.get("document_id"),
            "record_id": ev.get("record_id"),
            "source_id": ev.get("source_id"),
            "visibility": ev.get("visibility"),
            "approval_state": item_state,
        }
        if ev.get("validation_status") is not None:
            ev_entry["validation_status"] = ev["validation_status"]
        elif ev.get("validationStatus") is not None:
            ev_entry["validation_status"] = ev["validationStatus"]
        if isinstance(ev.get("is_approved_for_rag"), bool):
            ev_entry["is_approved_for_rag"] = ev["is_approved_for_rag"]
        elif "is_approved_for_rag" in ev:
            ev_entry["is_approved_for_rag"] = ev["is_approved_for_rag"]
        formatted_evidence.append(ev_entry)

    # Format UI-ready findings directly matching Harshini's AiRagFindingsView.jsx
    formatted_findings = []
    finding_idx = 1

    for conf in formatted_conflicts:
        conf_msg = conf.get("message") or "Direct conflict detected between regulatory positions."
        formatted_findings.append({
            "id": f"FND-CONF-{finding_idx}",
            "finding": f"Regulatory Conflict: {conf.get('topic') or 'Statutory Divergence'}",
            "type": "Conflict",
            "requirement": "Cross-Border / Multi-Regime",
            "supportingSource": f"{conf.get('advisorA', {}).get('name', 'Regime A')} vs {conf.get('advisorB', {}).get('name', 'Regime B')}",
            "humanReview": "Needs human review",
            "analysis": conf_msg,
            "recommendedAction": "SME compliance officer must review and ratify position before sign-off.",
            "reviewDetails": f"{conf_msg} Scope difference: {conf.get('advisorA', {}).get('recommendation', '')} vs {conf.get('advisorB', {}).get('recommendation', '')}.",
            "typeBadge": "border-amber-800/80 bg-amber-950/40 text-amber-300",
            "typeDetailBadge": "border-amber-800/80 bg-amber-950/40 text-amber-300",
            "typeDot": "bg-amber-400",
            "statusBadge": "border-red-800/80 bg-red-950/40 text-red-300",
            "detailStatusBadge": "border-red-800/80 bg-red-950/40 text-red-300",
            "statusDot": "bg-red-400",
            "detailStatusDot": "bg-red-400",
        })
        finding_idx += 1

    if formatted_gap.get("is_gap"):
        gap_msg = formatted_gap.get("user_safe_message") or "Insufficient statutory evidence in approved corpus."
        formatted_findings.append({
            "id": f"FND-GAP-{finding_idx}",
            "finding": f"Evidence Gap: {formatted_gap.get('gap_type') or 'Missing Statutory Corpus'}",
            "type": "Evidence Gap",
            "requirement": "Corpus Coverage",
            "supportingSource": "No reliable source found in approved knowledge base",
            "humanReview": "Needs human review",
            "analysis": gap_msg,
            "recommendedAction": "Upload and approve authoritative statutory texts.",
            "reviewDetails": f"{gap_msg} Statutory coverage gap requires compliance specialist verification before advice can be certified.",
            "typeBadge": "border-rose-800/80 bg-rose-950/40 text-rose-300",
            "typeDetailBadge": "border-rose-800/80 bg-rose-950/40 text-rose-300",
            "typeDot": "bg-rose-400",
            "statusBadge": "border-yellow-800/80 bg-yellow-950/40 text-yellow-300",
            "detailStatusBadge": "border-yellow-800/80 bg-yellow-950/40 text-yellow-300",
            "statusDot": "bg-yellow-400",
            "detailStatusDot": "bg-yellow-400",
        })
        finding_idx += 1

    for cit in formatted_citations:
        cit_title = cit.get("sourceTitle") or cit.get("title") or cit.get("regulation") or "Regulatory Source"
        cit_auth = cit.get("issuingAuthority") or cit.get("regulator") or "Statutory Authority"
        cit_url = cit.get("sourceUrl") or cit.get("official_source") or cit.get("url") or ""
        cit_topic = cit.get("topic") or cit_title
        cit_state = cit.get("approval_state") or classify_item_approval(cit)
        cit_verified = (cit_state == APPROVAL_EXPLICIT_APPROVED and not gov["requires_human_review"])

        if cit_verified:
            cit_human_review = "Verified"
            default_cit_msg = "Verified citation from approved regulatory corpus."
            badge_cls = "border-emerald-800/80 bg-emerald-950/40 text-emerald-300"
            dot_cls = "bg-emerald-400"
        elif cit_state == APPROVAL_METADATA_OMITTED:
            cit_human_review = "Pending verification (approval metadata omitted)"
            default_cit_msg = "Approval metadata omitted — pending compliance verification."
            badge_cls = "border-yellow-800/80 bg-yellow-950/40 text-yellow-300"
            dot_cls = "bg-yellow-400"
        else:
            cit_human_review = "Needs human review"
            default_cit_msg = "Candidate/unapproved source — requires human compliance verification."
            badge_cls = "border-yellow-800/80 bg-yellow-950/40 text-yellow-300"
            dot_cls = "bg-yellow-400"

        cit_analysis = (
            cit.get("relevanceSummary")
            or cit.get("relevance_summary")
            or cit.get("applicabilityRationale")
            or cit.get("applicability_rationale")
            or default_cit_msg
        )
        formatted_findings.append({
            "id": f"FND-CIT-{finding_idx}",
            "finding": f"Statutory Evidence: {cit_topic}",
            "type": "Source Grounded",
            "requirement": cit_topic or "Statutory Compliance",
            "supportingSource": f"{cit_title} ({cit_auth})",
            "humanReview": cit_human_review,
            "approvalState": cit_state,
            "analysis": cit_analysis,
            "recommendedAction": (
                "Incorporate into regulatory compliance filing with citation link."
                if cit_verified
                else "Verify approval status with compliance SME before relying on citation."
            ),
            "reviewDetails": f"Grounding rationale: {cit.get('applicabilityRationale') or cit.get('applicability_rationale') or cit_analysis}. Authority: {cit_auth}. URL: {cit_url}.",
            "typeBadge": badge_cls,
            "typeDetailBadge": badge_cls,
            "typeDot": dot_cls,
            "statusBadge": badge_cls,
            "detailStatusBadge": badge_cls,
            "statusDot": dot_cls,
            "detailStatusDot": dot_cls,
        })
        finding_idx += 1

    return {
        "schema_version": "1.0",
        "request_id": rag_result.get("request_id") or f"req_rag_{uuid.uuid4().hex[:8]}",
        "query": query_text,
        "status": display_status,
        "answer": answer_text,
        "grounded": bool(rag_result.get("grounded", len(formatted_citations) > 0)),
        "gap": formatted_gap,
        "citations": formatted_citations,
        "provenance": formatted_provenance,
        "conflicts": formatted_conflicts,
        "findings": formatted_findings,
        "retrieved_evidence": formatted_evidence,
        "metadata": metadata,
    }


_client_instance: Optional[RAGServiceClient] = None


def get_rag_service_client() -> RAGServiceClient:
    """Retrieve or initialize the shared singleton RAGServiceClient."""
    global _client_instance
    if _client_instance is None:
        _client_instance = RAGServiceClient()
    return _client_instance
