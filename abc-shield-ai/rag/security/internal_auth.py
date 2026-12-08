"""Signed-request authentication verifier aligned with the Main Backend gateway protocol.

Verifies the canonical 16-line HMAC-SHA256 signature, key ID / rotation secrets,
body SHA-256 integrity, timestamp skew window, nonce replay protection, verified
user/project headers, and authorization context headers.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import json
import logging
import re
import time
from typing import Dict, Iterable, List, Mapping, Optional, Tuple
from urllib.parse import quote

from rag.security.purge_fence import PurgeFenceError, PurgeFenceRegistry

logger = logging.getLogger(__name__)

CORPUS_PUBLIC_CANONICAL_ONLY = "PUBLIC_CANONICAL_ONLY"
CORPUS_PROJECT_TENANT_ONLY = "PROJECT_TENANT_ONLY"
CORPUS_PUBLIC_AND_PROJECT_TENANT = "PUBLIC_AND_PROJECT_TENANT"

VALID_CORPUS_SCOPES = frozenset({
    CORPUS_PUBLIC_CANONICAL_ONLY,
    CORPUS_PROJECT_TENANT_ONLY,
    CORPUS_PUBLIC_AND_PROJECT_TENANT,
})

VALID_AUTHZ_MODES = frozenset({
    "NONE",
    "SCOPED_EMPTY",
    "INLINE_GRANT",
    "DETACHED_GRANT",
})

REQUIRED_INTERNAL_HEADERS: Tuple[str, ...] = (
    "X-Internal-Service-Id",
    "X-Internal-Key-Id",
    "X-Internal-Timestamp",
    "X-Internal-Nonce",
    "X-Verified-User-Id",
    "X-Verified-Project-Id",
    "X-Corpus-Scope",
    "X-Project-Authz-Epoch",
    "X-Authz-Mode",
    "X-Authz-Count",
    "X-Authz-Grant-Id",
    "X-Authz-Grant-SHA256",
    "X-Internal-Body-SHA256",
    "X-Internal-Signature",
)

_HEX64_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class InternalAuthError(Exception):
    """Raised when internal signed-request authentication or integrity verification fails."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


@dataclass(frozen=True)
class InternalAuthContext:
    """Verified internal caller identity and authorization metadata."""

    service_id: str
    key_id: str
    timestamp: int
    nonce: str
    verified_user_id: str
    verified_project_id: Optional[str]
    corpus_scope: str
    project_authz_epoch: int
    authz_mode: str
    authz_count: int
    authz_grant_id: str
    authz_grant_sha256: str


def compute_grant_sha256(sorted_doc_ids: Iterable[str]) -> str:
    """Compute canonical SHA-256 hex digest of an allowlist document ID sequence."""
    canonical = json.dumps(list(sorted_doc_ids), separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def build_canonical_signing_string(
    *,
    method: str,
    path: str,
    query_string: str,
    service_id: str,
    key_id: str,
    timestamp: str,
    nonce: str,
    verified_user_id: str,
    verified_project_id: str,
    corpus_scope: str,
    project_authz_epoch: str,
    authz_mode: str,
    authz_count: str,
    authz_grant_id: str,
    authz_grant_sha256: str,
    body_sha256: str,
) -> str:
    """Build the exact 16-line canonical HMAC-SHA256 payload matching backend sign_internal_request."""
    safe_path = quote(path, safe="/:@-._~!$&'()*+,;=%")
    canonical_lines = [
        method.strip().upper(),
        safe_path,
        query_string or "",
        service_id,
        key_id,
        timestamp,
        nonce,
        verified_user_id,
        verified_project_id,
        corpus_scope,
        project_authz_epoch,
        authz_mode,
        authz_count,
        authz_grant_id,
        authz_grant_sha256,
        body_sha256,
    ]
    return "\n".join(canonical_lines)


def _resolve_candidate_secrets(
    *,
    key_id: str,
    primary_key_id: str,
    primary_secret: Optional[str],
    previous_secrets_raw: Optional[str],
) -> List[str]:
    """Resolve candidate HMAC secrets for key_id without hardcoding or logging secrets."""
    key_map: Dict[str, str] = {}
    fallback_secrets: List[str] = []

    if isinstance(primary_secret, str) and primary_secret.strip():
        clean_primary_kid = (primary_key_id or "k1").strip()
        key_map[clean_primary_kid] = primary_secret.strip()

    if isinstance(previous_secrets_raw, str) and previous_secrets_raw.strip():
        raw = previous_secrets_raw.strip()
        parsed_json = False
        if raw.startswith("{"):
            try:
                loaded = json.loads(raw)
                if isinstance(loaded, dict):
                    parsed_json = True
                    for k, v in loaded.items():
                        if isinstance(k, str) and k.strip() and isinstance(v, str) and v.strip():
                            key_map.setdefault(k.strip(), v.strip())
            except json.JSONDecodeError:
                parsed_json = False
        if not parsed_json:
            for entry in raw.split(","):
                item = entry.strip()
                if not item:
                    continue
                if ":" in item:
                    kid, sec = item.split(":", 1)
                    if kid.strip() and sec.strip():
                        key_map.setdefault(kid.strip(), sec.strip())
                else:
                    fallback_secrets.append(item)

    candidates: List[str] = []
    if key_id in key_map:
        candidates.append(key_map[key_id])
    elif key_id != (primary_key_id or "k1").strip():
        candidates.extend(fallback_secrets)
    else:
        candidates.extend(fallback_secrets)
    return candidates


def verify_internal_signed_request(
    *,
    method: str,
    path: str,
    query_string: str,
    headers: Mapping[str, str],
    body_bytes: bytes,
    fence_registry: PurgeFenceRegistry,
    primary_secret: Optional[str],
    primary_key_id: str = "k1",
    previous_secrets_raw: Optional[str] = None,
    allowed_service_ids_raw: str = "finreg-backend-gateway",
    max_timestamp_skew_seconds: int = 300,
    now_ts: Optional[int] = None,
) -> InternalAuthContext:
    """Validate all 14 signed headers, body digest, timestamp skew, signature, and nonce replay."""
    # Case-insensitive header lookup
    lower_headers: Dict[str, str] = {k.lower(): v for k, v in headers.items()}

    missing = [h for h in REQUIRED_INTERNAL_HEADERS if h.lower() not in lower_headers]
    if missing:
        logger.warning("Rejected internal request missing required signed headers: count=%d", len(missing))
        raise InternalAuthError(401, f"Missing required internal authentication header(s): {', '.join(missing)}.")

    service_id = lower_headers["x-internal-service-id"].strip()
    key_id = lower_headers["x-internal-key-id"].strip()
    ts_raw = lower_headers["x-internal-timestamp"].strip()
    nonce = lower_headers["x-internal-nonce"].strip()
    verified_user_id = lower_headers["x-verified-user-id"].strip()
    verified_project_id_raw = lower_headers["x-verified-project-id"]
    corpus_scope = lower_headers["x-corpus-scope"].strip()
    authz_epoch_raw = lower_headers["x-project-authz-epoch"].strip()
    authz_mode = lower_headers["x-authz-mode"].strip()
    authz_count_raw = lower_headers["x-authz-count"].strip()
    authz_grant_id = lower_headers["x-authz-grant-id"]
    authz_grant_sha256 = lower_headers["x-authz-grant-sha256"].strip()
    body_sha256 = lower_headers["x-internal-body-sha256"].strip()
    signature = lower_headers["x-internal-signature"].strip()

    if not service_id or not key_id or not ts_raw or not nonce or not verified_user_id:
        raise InternalAuthError(401, "Internal authentication headers cannot be blank.")

    if len(nonce) > 128 or ":" in nonce:
        raise InternalAuthError(401, "Invalid internal request nonce format.")

    allowed_services = {
        s.strip() for s in (allowed_service_ids_raw or "").split(",") if s.strip()
    }
    if allowed_services and service_id not in allowed_services:
        logger.warning("Rejected unauthorized internal service_id='%s'", service_id)
        raise InternalAuthError(403, f"Unauthorized internal service identity '{service_id}'.")

    if corpus_scope not in VALID_CORPUS_SCOPES:
        raise InternalAuthError(403, f"Invalid X-Corpus-Scope value '{corpus_scope}'.")

    if authz_mode not in VALID_AUTHZ_MODES:
        raise InternalAuthError(403, f"Invalid X-Authz-Mode value '{authz_mode}'.")

    try:
        req_ts = int(ts_raw)
    except ValueError:
        raise InternalAuthError(401, "Invalid X-Internal-Timestamp header; expected integer Unix timestamp.")

    current_ts = int(time.time()) if now_ts is None else int(now_ts)
    if abs(current_ts - req_ts) > max(1, int(max_timestamp_skew_seconds)):
        logger.warning(
            "Rejected expired/skewed internal request (service_id=%s, delta_s=%d)",
            service_id,
            current_ts - req_ts,
        )
        raise InternalAuthError(401, "Expired or out-of-window internal request timestamp.")

    try:
        authz_epoch = int(authz_epoch_raw)
        authz_count = int(authz_count_raw)
    except ValueError:
        raise InternalAuthError(403, "Invalid integer value in authorization epoch or count header.")
    if authz_epoch < 0 or authz_count < 0:
        raise InternalAuthError(403, "Authorization epoch and count must be non-negative.")

    if not _HEX64_RE.fullmatch(authz_grant_sha256):
        raise InternalAuthError(403, "Malformed X-Authz-Grant-SHA256 digest header.")

    if not _HEX64_RE.fullmatch(body_sha256):
        raise InternalAuthError(403, "Malformed X-Internal-Body-SHA256 digest header.")

    if not _HEX64_RE.fullmatch(signature):
        raise InternalAuthError(403, "Malformed X-Internal-Signature header.")

    # Verify body SHA-256 digest before signature acceptance
    actual_body_sha = hashlib.sha256(body_bytes).hexdigest()
    if not hmac.compare_digest(actual_body_sha.lower(), body_sha256.lower()):
        logger.warning("Rejected internal request with body SHA-256 mismatch (service_id=%s)", service_id)
        raise InternalAuthError(403, "Internal request body digest mismatch.")

    candidate_secrets = _resolve_candidate_secrets(
        key_id=key_id,
        primary_key_id=primary_key_id,
        primary_secret=primary_secret,
        previous_secrets_raw=previous_secrets_raw,
    )
    if not candidate_secrets:
        logger.error("Internal authentication fail-closed: no configured secret for key_id='%s'", key_id)
        raise InternalAuthError(401, "Internal service signing key is not configured or unknown key ID.")

    canonical_str = build_canonical_signing_string(
        method=method,
        path=path,
        query_string=query_string,
        service_id=service_id,
        key_id=key_id,
        timestamp=ts_raw,
        nonce=nonce,
        verified_user_id=verified_user_id,
        verified_project_id=verified_project_id_raw,
        corpus_scope=corpus_scope,
        project_authz_epoch=authz_epoch_raw,
        authz_mode=authz_mode,
        authz_count=authz_count_raw,
        authz_grant_id=authz_grant_id,
        authz_grant_sha256=authz_grant_sha256,
        body_sha256=body_sha256,
    )
    canonical_bytes = canonical_str.encode("utf-8")

    sig_valid = False
    for sec in candidate_secrets:
        expected_sig = hmac.new(sec.encode("utf-8"), canonical_bytes, hashlib.sha256).hexdigest()
        if hmac.compare_digest(expected_sig.lower(), signature.lower()):
            sig_valid = True

    if not sig_valid:
        logger.warning(
            "Rejected internal request with invalid HMAC signature (service_id=%s, key_id=%s)",
            service_id,
            key_id,
        )
        raise InternalAuthError(403, "Invalid internal request signature.")

    # Replay check runs only after cryptographic signature validation
    try:
        fresh = fence_registry.check_and_record_nonce(
            service_id=service_id,
            key_id=key_id,
            nonce=nonce,
            now_ts=current_ts,
            ttl_seconds=max_timestamp_skew_seconds,
        )
    except PurgeFenceError as exc:
        logger.exception("Nonce replay persistence check failed: %s", exc)
        raise InternalAuthError(500, "Internal replay protection store failure.")

    if not fresh:
        logger.warning(
            "Rejected replayed internal request nonce (service_id=%s, key_id=%s)",
            service_id,
            key_id,
        )
        raise InternalAuthError(401, "Replayed internal request nonce detected.")

    verified_pid = verified_project_id_raw.strip() or None
    return InternalAuthContext(
        service_id=service_id,
        key_id=key_id,
        timestamp=req_ts,
        nonce=nonce,
        verified_user_id=verified_user_id,
        verified_project_id=verified_pid,
        corpus_scope=corpus_scope,
        project_authz_epoch=authz_epoch,
        authz_mode=authz_mode,
        authz_count=authz_count,
        authz_grant_id=authz_grant_id,
        authz_grant_sha256=authz_grant_sha256,
    )
