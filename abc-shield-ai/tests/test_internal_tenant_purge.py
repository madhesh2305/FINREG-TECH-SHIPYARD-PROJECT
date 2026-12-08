"""Regression and contract verification suite for POST /internal/v1/tenant/projects/purge.

Covers all 14 required verification scenarios using temporary tenant ChromaDB collections,
temporary SQLite fence/HRQ stores, and dynamically generated ephemeral test keys:
1. Correct signed request authentication (plus rotated key lookup via INTERNAL_SERVICE_PREVIOUS_SECRETS).
2. Missing authentication headers.
3. Invalid HMAC signature.
4. Invalid X-Internal-Body-SHA256 digest.
5. Expired X-Internal-Timestamp.
6. Replayed X-Internal-Nonce.
7. Verified project ID mismatch (X-Verified-Project-Id != payload.project_id).
8. Valid project purge (deletes target project vectors, preserves other projects).
9. Zero-vector idempotent purge returning HTTP 200.
10. Repeated purge requests (same epoch and higher epoch).
11. Fence registration and stale-epoch rejection (HTTP 409) persisting across restarts.
12. Canonical public collections remain untouched (25 canonical vectors preserved).
13. Human Review Queue audit records remain untouched.
14. Invalid project_id and invalid fence_epoch validation (HTTP 422).
"""

from __future__ import annotations

import hashlib
import hmac
import json
from pathlib import Path
import secrets
import time
from typing import Any, Dict, Optional
from unittest.mock import MagicMock

import chromadb
from fastapi.testclient import TestClient
import pytest

from api.dependencies import (
    get_human_review_store,
    get_purge_fence_registry,
    get_tenant_vector_store,
    reset_grounded_generator,
    reset_purge_fence_registry,
)
from api.main import app
from config.settings import settings
from rag.output.response_builder import StructuredResponseBuilder
from rag.generation.grounded_generator import GroundedResponse
from rag.pipeline.human_review_store import HumanReviewStore
from rag.pipeline.tenant_indexer import TenantDocumentIndexer
from rag.retrieval.embeddings import EmbeddingManager
from rag.retrieval.vector_store import ChromaVectorStore
from rag.security.internal_auth import (
    CORPUS_PROJECT_TENANT_ONLY,
    CORPUS_PUBLIC_CANONICAL_ONLY,
    build_canonical_signing_string,
    compute_grant_sha256,
)


STAGED_CANONICAL_CHROMA = Path("data/staging/madhesh_handover/step6/chroma_db")


def _sign_purge_request(
    *,
    secret: str,
    payload: Any,
    verified_project_id: Optional[str] = None,
    verified_user_id: str = "service:recovery:101",
    corpus_scope: str = CORPUS_PROJECT_TENANT_ONLY,
    authz_epoch: Optional[int] = None,
    authz_mode: str = "SCOPED_EMPTY",
    authz_count: int = 0,
    authz_grant_id: str = "",
    key_id: str = "k1",
    service_id: str = "finreg-backend-gateway",
    timestamp: Optional[int] = None,
    nonce: Optional[str] = None,
    raw_body_override: Optional[bytes] = None,
) -> tuple[bytes, Dict[str, str]]:
    """Produce backend-exact canonical signed request headers using an ephemeral test secret."""
    if raw_body_override is not None:
        body_bytes = raw_body_override
    else:
        body_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")

    pid_val = verified_project_id if verified_project_id is not None else (
        str(payload.get("project_id", "")) if isinstance(payload, dict) else ""
    )
    epoch_val = authz_epoch if authz_epoch is not None else (
        int(payload.get("fence_epoch", 0))
        if isinstance(payload, dict) and isinstance(payload.get("fence_epoch"), int) and not isinstance(payload.get("fence_epoch"), bool)
        else 0
    )
    ts_str = str(int(time.time()) if timestamp is None else int(timestamp))
    nonce_str = nonce if nonce is not None else secrets.token_hex(16)
    grant_sha = compute_grant_sha256(())
    body_sha = hashlib.sha256(body_bytes).hexdigest()

    canonical = build_canonical_signing_string(
        method="POST",
        path="/internal/v1/tenant/projects/purge",
        query_string="",
        service_id=service_id,
        key_id=key_id,
        timestamp=ts_str,
        nonce=nonce_str,
        verified_user_id=str(verified_user_id),
        verified_project_id=pid_val,
        corpus_scope=corpus_scope,
        project_authz_epoch=str(epoch_val),
        authz_mode=authz_mode,
        authz_count=str(authz_count),
        authz_grant_id=authz_grant_id,
        authz_grant_sha256=grant_sha,
        body_sha256=body_sha,
    )
    sig = hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
    headers = {
        "Content-Type": "application/json",
        "X-Internal-Service-Id": service_id,
        "X-Internal-Key-Id": key_id,
        "X-Internal-Timestamp": ts_str,
        "X-Internal-Nonce": nonce_str,
        "X-Verified-User-Id": str(verified_user_id),
        "X-Verified-Project-Id": pid_val,
        "X-Corpus-Scope": corpus_scope,
        "X-Project-Authz-Epoch": str(epoch_val),
        "X-Authz-Mode": authz_mode,
        "X-Authz-Count": str(authz_count),
        "X-Authz-Grant-Id": authz_grant_id,
        "X-Authz-Grant-SHA256": grant_sha,
        "X-Internal-Body-SHA256": body_sha,
        "X-Internal-Signature": sig,
    }
    return body_bytes, headers


@pytest.fixture
def purge_env(tmp_path):
    """Configure isolated disposable tenant ChromaDB, HRQ SQLite, fence SQLite, and ephemeral HMAC secret."""
    orig_secret = settings.internal_service_secret
    orig_key_id = settings.internal_service_key_id
    orig_prev = settings.internal_service_previous_secrets
    orig_req_auth = settings.require_service_auth
    orig_tenant_dir = settings.tenant_chroma_persist_dir
    orig_hrq_db = settings.human_review_db_path
    orig_fence_db = settings.purge_fence_db_path

    ephemeral_secret = secrets.token_hex(32)
    settings.internal_service_secret = ephemeral_secret
    settings.internal_service_key_id = "k1"
    settings.internal_service_previous_secrets = None
    settings.require_service_auth = True
    settings.tenant_chroma_persist_dir = tmp_path / "tenant_chroma_purge"
    settings.human_review_db_path = tmp_path / "hrq_purge.sqlite3"
    settings.purge_fence_db_path = tmp_path / "fence_purge.sqlite3"
    reset_grounded_generator()

    try:
        yield {
            "secret": ephemeral_secret,
            "tmp_path": tmp_path,
        }
    finally:
        settings.internal_service_secret = orig_secret
        settings.internal_service_key_id = orig_key_id
        settings.internal_service_previous_secrets = orig_prev
        settings.require_service_auth = orig_req_auth
        settings.tenant_chroma_persist_dir = orig_tenant_dir
        settings.human_review_db_path = orig_hrq_db
        settings.purge_fence_db_path = orig_fence_db
        reset_grounded_generator()


def _mock_embedder():
    emb = MagicMock(spec=EmbeddingManager)
    emb.embed_text.return_value = [0.2] * 384
    emb.embed_texts.side_effect = lambda texts: [[0.2] * 384 for _ in texts]
    emb.embedding_dimension = 384
    return emb


class TestTenantPurgeAuthentication:
    """Verify signed-request authentication contract on POST /internal/v1/tenant/projects/purge."""

    def test_1_correct_signed_request_and_key_rotation(self, purge_env):
        """1. Valid signed request succeeds (200); rotated previous secret in INTERNAL_SERVICE_PREVIOUS_SECRETS also verifies."""
        payload = {"project_id": "196", "fence_epoch": 42}
        body, headers = _sign_purge_request(secret=purge_env["secret"], payload=payload)

        with TestClient(app) as client:
            res = client.post("/internal/v1/tenant/projects/purge", content=body, headers=headers)
            assert res.status_code == 200
            assert res.json() == {
                "status": "PROJECT_PURGED",
                "project_id": "196",
                "chunks_deleted": 0,
                "fence_epoch": 42,
            }

            # Verify rotated key lookup via INTERNAL_SERVICE_PREVIOUS_SECRETS
            old_secret = secrets.token_hex(32)
            settings.internal_service_key_id = "k2"
            settings.internal_service_previous_secrets = json.dumps({"k1": old_secret})
            body2, headers2 = _sign_purge_request(
                secret=old_secret,
                key_id="k1",
                payload={"project_id": "196", "fence_epoch": 43},
            )
            res2 = client.post("/internal/v1/tenant/projects/purge", content=body2, headers=headers2)
            assert res2.status_code == 200
            assert res2.json()["fence_epoch"] == 43

    def test_2_missing_authentication_headers_rejected_401(self, purge_env):
        """2. Missing all or partial required signed headers returns HTTP 401."""
        payload = {"project_id": "196", "fence_epoch": 42}
        body, headers = _sign_purge_request(secret=purge_env["secret"], payload=payload)

        with TestClient(app) as client:
            res_none = client.post("/internal/v1/tenant/projects/purge", json=payload)
            assert res_none.status_code == 401

            partial_headers = dict(headers)
            partial_headers.pop("X-Internal-Signature")
            res_partial = client.post("/internal/v1/tenant/projects/purge", content=body, headers=partial_headers)
            assert res_partial.status_code == 401

            # Also verify fail-closed 401 when secret is unconfigured
            settings.internal_service_secret = None
            res_no_secret = client.post("/internal/v1/tenant/projects/purge", content=body, headers=headers)
            assert res_no_secret.status_code == 401

    def test_3_invalid_signature_rejected_403(self, purge_env):
        """3. Tampered or wrong-secret HMAC signature returns HTTP 403 without leaking secrets."""
        payload = {"project_id": "196", "fence_epoch": 42}
        body, headers = _sign_purge_request(secret=purge_env["secret"], payload=payload)
        bad_headers = dict(headers)
        bad_headers["X-Internal-Signature"] = "0" * 64

        with TestClient(app) as client:
            res = client.post("/internal/v1/tenant/projects/purge", content=body, headers=bad_headers)
            assert res.status_code == 403
            assert purge_env["secret"] not in res.text

    def test_4_invalid_body_hash_rejected_403(self, purge_env):
        """4. Mismatched X-Internal-Body-SHA256 returns HTTP 403."""
        payload = {"project_id": "196", "fence_epoch": 42}
        body, headers = _sign_purge_request(secret=purge_env["secret"], payload=payload)
        tampered_body = b'{"project_id":"197","fence_epoch":42}'

        with TestClient(app) as client:
            res = client.post("/internal/v1/tenant/projects/purge", content=tampered_body, headers=headers)
            assert res.status_code == 403

            bad_hash_headers = dict(headers)
            bad_hash_headers["X-Internal-Body-SHA256"] = "a" * 64
            res2 = client.post("/internal/v1/tenant/projects/purge", content=body, headers=bad_hash_headers)
            assert res2.status_code == 403

    def test_5_expired_timestamp_rejected_401(self, purge_env):
        """5. Expired or far-future X-Internal-Timestamp returns HTTP 401."""
        payload = {"project_id": "196", "fence_epoch": 42}
        expired_ts = int(time.time()) - 900
        body, headers = _sign_purge_request(
            secret=purge_env["secret"],
            payload=payload,
            timestamp=expired_ts,
        )

        with TestClient(app) as client:
            res = client.post("/internal/v1/tenant/projects/purge", content=body, headers=headers)
            assert res.status_code == 401

    def test_6_replayed_nonce_rejected_401(self, purge_env):
        """6. Reusing the exact signed nonce returns HTTP 401 on replay."""
        payload = {"project_id": "196", "fence_epoch": 42}
        fixed_nonce = secrets.token_hex(16)
        body, headers = _sign_purge_request(
            secret=purge_env["secret"],
            payload=payload,
            nonce=fixed_nonce,
        )

        with TestClient(app) as client:
            first = client.post("/internal/v1/tenant/projects/purge", content=body, headers=headers)
            assert first.status_code == 200

            replay = client.post("/internal/v1/tenant/projects/purge", content=body, headers=headers)
            assert replay.status_code == 401

    def test_7_verified_project_id_and_scope_mismatch_rejected_403(self, purge_env):
        """7. Mismatched X-Verified-Project-Id or invalid X-Corpus-Scope returns HTTP 403."""
        payload = {"project_id": "196", "fence_epoch": 42}

        body_pid, headers_pid = _sign_purge_request(
            secret=purge_env["secret"],
            payload=payload,
            verified_project_id="999",
        )
        body_scope, headers_scope = _sign_purge_request(
            secret=purge_env["secret"],
            payload=payload,
            corpus_scope=CORPUS_PUBLIC_CANONICAL_ONLY,
        )

        with TestClient(app) as client:
            res_pid = client.post("/internal/v1/tenant/projects/purge", content=body_pid, headers=headers_pid)
            assert res_pid.status_code == 403

            res_scope = client.post("/internal/v1/tenant/projects/purge", content=body_scope, headers=headers_scope)
            assert res_scope.status_code == 403


class TestTenantPurgeBehaviorAndSafety:
    """Verify tenant vector deletion, idempotency, fence enforcement, canonical & HRQ preservation."""

    def test_8_to_13_purge_behavior_idempotency_fence_canonical_and_hrq(self, purge_env):
        """Covers scenarios 8, 9, 10, 11, 12, and 13 end-to-end against isolated stores."""
        tenant_store = get_tenant_vector_store()
        indexer = TenantDocumentIndexer(vector_store=tenant_store, embedding_manager=_mock_embedder())

        # Index 2 vectors for project "196" and 1 vector for project "PRJ-KEEP"
        indexer.index_documents(
            project_id="196",
            documents=[
                {"chunk_id": "196-C01", "text": "Project 196 confidential policy 1", "validation_status": "Approved", "is_approved_for_rag": True},
                {"chunk_id": "196-C02", "text": "Project 196 confidential policy 2", "validation_status": "Approved", "is_approved_for_rag": True},
            ],
        )
        indexer.index_documents(
            project_id="PRJ-KEEP",
            documents=[
                {"chunk_id": "KEEP-C01", "text": "Unrelated project policy", "validation_status": "Approved", "is_approved_for_rag": True},
            ],
        )
        assert indexer.count_project_chunks("196") == 2
        assert indexer.count_project_chunks("PRJ-KEEP") == 1

        # Create an HRQ record for project "196" to confirm HRQ audit records remain untouched (Scenario 13)
        hrq_store: HumanReviewStore = get_human_review_store()
        grounded_gap = GroundedResponse(
            query="FCA SYSC 6.1 check",
            answer="Insufficient evidence",
            confidence_status="INSUFFICIENT_EVIDENCE",
            grounded=False,
        )
        struct_resp = StructuredResponseBuilder.build(grounded_gap, retrieved_chunks=[], request_id="REQ-HRQ-196")
        struct_resp.metadata.requires_human_review = True
        hrq_item = hrq_store.enqueue_from_response(
            response=struct_resp,
            project_id="196",
            external_status="GAP_DETECTED",
        )
        assert hrq_item is not None

        with TestClient(app) as client:
            # 8. Valid project purge deletes 2 chunks for "196" and preserves "PRJ-KEEP"
            body1, headers1 = _sign_purge_request(
                secret=purge_env["secret"],
                payload={"project_id": "196", "fence_epoch": 42},
            )
            r1 = client.post("/internal/v1/tenant/projects/purge", content=body1, headers=headers1)
            assert r1.status_code == 200
            assert r1.json() == {
                "status": "PROJECT_PURGED",
                "project_id": "196",
                "chunks_deleted": 2,
                "fence_epoch": 42,
            }
            assert indexer.count_project_chunks("196") == 0
            assert indexer.count_project_chunks("PRJ-KEEP") == 1

            # 9 & 10. Repeated purge at same fence_epoch=42 returns HTTP 200 with chunks_deleted=0
            body2, headers2 = _sign_purge_request(
                secret=purge_env["secret"],
                payload={"project_id": "196", "fence_epoch": 42},
            )
            r2 = client.post("/internal/v1/tenant/projects/purge", content=body2, headers=headers2)
            assert r2.status_code == 200
            assert r2.json() == {
                "status": "PROJECT_PURGED",
                "project_id": "196",
                "chunks_deleted": 0,
                "fence_epoch": 42,
            }

            # 10b. Higher fence_epoch=45 advances the fence cleanly (HTTP 200)
            body3, headers3 = _sign_purge_request(
                secret=purge_env["secret"],
                payload={"project_id": "196", "fence_epoch": 45},
            )
            r3 = client.post("/internal/v1/tenant/projects/purge", content=body3, headers=headers3)
            assert r3.status_code == 200
            assert r3.json()["fence_epoch"] == 45

            # 11. Stale epoch (44 < 45) returns HTTP 409 STALE_AUTHORIZATION_EPOCH even after singleton restart
            reset_purge_fence_registry()
            assert get_purge_fence_registry().get_fence_epoch("196") == 45
            body_stale, headers_stale = _sign_purge_request(
                secret=purge_env["secret"],
                payload={"project_id": "196", "fence_epoch": 44},
            )
            r_stale = client.post("/internal/v1/tenant/projects/purge", content=body_stale, headers=headers_stale)
            assert r_stale.status_code == 409
            assert "STALE_AUTHORIZATION_EPOCH" in r_stale.text

            # 9b. Project that never had any vectors returns HTTP 200 (never 404)
            body_zero, headers_zero = _sign_purge_request(
                secret=purge_env["secret"],
                payload={"project_id": "PRJ-NEVER-EXISTED", "fence_epoch": 1},
            )
            r_zero = client.post("/internal/v1/tenant/projects/purge", content=body_zero, headers=headers_zero)
            assert r_zero.status_code == 200
            assert r_zero.json() == {
                "status": "PROJECT_PURGED",
                "project_id": "PRJ-NEVER-EXISTED",
                "chunks_deleted": 0,
                "fence_epoch": 1,
            }

        # 12. Canonical public collection remains strictly untouched (25 records, Approved)
        canonical_client = chromadb.PersistentClient(path=str(STAGED_CANONICAL_CHROMA))
        canonical_col = canonical_client.get_collection("canonical_regulatory_records")
        assert canonical_col.count() == 25

        # 13. Human Review Queue records for project "196" remain intact
        hrq_items = hrq_store.list_reviews(project_id="196")
        assert len(hrq_items) == 1
        assert hrq_items[0].review_id == hrq_item.review_id

    @pytest.mark.parametrize(
        "bad_payload",
        [
            {"project_id": "", "fence_epoch": 1},
            {"project_id": "   ", "fence_epoch": 1},
            {"project_id": "P" * 65, "fence_epoch": 1},
            {"project_id": "196", "fence_epoch": -1},
            {"project_id": "196", "fence_epoch": True},
            {"project_id": "196", "fence_epoch": "42"},
            {"project_id": "196"},
            {"fence_epoch": 42},
            {"project_id": "196", "fence_epoch": 42, "extra": "forbidden"},
        ],
    )
    def test_14_invalid_project_id_and_fence_epoch_rejected_422(self, purge_env, bad_payload):
        """14. Strict validation returns HTTP 422 on invalid project_id or invalid fence_epoch."""
        body, headers = _sign_purge_request(
            secret=purge_env["secret"],
            payload=bad_payload,
            verified_project_id=str(bad_payload.get("project_id") or "196"),
            authz_epoch=0,
        )
        with TestClient(app) as client:
            res = client.post("/internal/v1/tenant/projects/purge", content=body, headers=headers)
            assert res.status_code == 422
