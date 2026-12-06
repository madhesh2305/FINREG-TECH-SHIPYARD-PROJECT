"""Backend integration tests verifying Stage-aligned ai-rag compatibility (scope, corpus_source, public HRQ)."""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.ai import AIAnalysis, ConflictGap
from app.models.audit import AuditEvent
from app.services.rag_service import RAGServiceClient
from tests.test_stage4_rag_ingestion_pipeline import _build_pdf_bytes, _create_project
from tests.test_uat_backend_packages import _register_and_login


def test_rag_analyze_and_query_corpus_scope_and_metadata_alignment(
    client: TestClient,
    tmp_path,
    monkeypatch,
):
    upload_dir = tmp_path / "isolated_align_uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("FINREG_UPLOAD_DIR", str(upload_dir))

    owner = _register_and_login(client, "BUILDER", "align_owner")
    pid = _create_project(client, owner["headers"], "ALIGN")

    pdf_bytes = _build_pdf_bytes(["Dual MLRO sign-off required for high-risk onboarding."])
    with (
        patch.object(
            RAGServiceClient,
            "stage_tenant_document",
            return_value={"status": "STAGED", "chunk_count": 1},
        ),
        patch.object(
            RAGServiceClient,
            "activate_tenant_document",
            return_value={"status": "ACTIVE", "fence_epoch": 1, "chunks_updated": 1},
        ),
    ):
        up_res = client.post(
            f"/api/v1/projects/{pid}/attachments",
            headers=owner["headers"],
            files={"file": ("tenant_sop.pdf", pdf_bytes, "application/pdf")},
        )
    assert up_res.status_code == 201, up_res.text
    assert up_res.json()["activation_state"] == "ACTIVE"
    att_doc_id = str(up_res.json()["attachment_id"])

    captured_calls: List[Dict[str, Any]] = []

    def _fake_query_rag(
        self,
        query: str,
        project_id=None,
        scope_tenant_documents: bool = False,
        context=None,
        authz_ctx=None,
        **_kwargs,
    ) -> Dict[str, Any]:
        captured_calls.append(
            {
                "query_text": query,
                "project_id": project_id,
                "scope_tenant_documents": scope_tenant_documents,
                "corpus_scope": authz_ctx.corpus_scope if authz_ctx else None,
                "context": dict(context) if context else None,
            }
        )
        return {
            "request_id": f"REQ-{uuid.uuid4().hex[:8].upper()}",
            "status": "GROUNDED",
            "grounded": True,
            "answer": "Dual approval applies.",
            "retrieved_evidence": [
                {
                    "chunk_id": f"PRIV-{att_doc_id}-C01",
                    "record_id": att_doc_id,
                    "document_id": att_doc_id,
                    "project_id": str(pid),
                    "source_title": "Tenant SOP",
                    "jurisdiction": "UK",
                    "text": "Dual MLRO sign-off required.",
                    "visibility": "PROJECT_PRIVATE",
                    "is_approved_for_rag": True,
                    "validation_status": "Approved",
                },
                {
                    "chunk_id": "UK-03-R001-C01",
                    "record_id": "UK-03-R001",
                    "project_id": None,
                    "source_title": "Bribery Act 2010",
                    "jurisdiction": "UK",
                    "text": "Adequate procedures defence.",
                    "visibility": "PUBLIC",
                    "is_approved_for_rag": True,
                    "validation_status": "Approved",
                },
            ],
            "citations": [
                {
                    "chunk_id": f"PRIV-{att_doc_id}-C01",
                    "record_id": att_doc_id,
                    "document_id": att_doc_id,
                    "project_id": str(pid),
                    "source_title": "Tenant SOP",
                    "visibility": "PROJECT_PRIVATE",
                    "is_approved_for_rag": True,
                },
                {
                    "chunk_id": "UK-03-R001-C01",
                    "record_id": "UK-03-R001",
                    "project_id": None,
                    "source_title": "Bribery Act 2010",
                    "visibility": "PUBLIC",
                    "is_approved_for_rag": True,
                },
            ],
            "provenance": [
                {
                    "chunk_id": "UK-03-R001-C01",
                    "record_id": "UK-03-R001",
                    "project_id": None,
                    "visibility": "PUBLIC",
                    "is_approved_for_rag": True,
                }
            ],
            "conflicts": [],
            "metadata": {
                "requires_human_review": False,
                "approved_evidence_count": 2,
                "unique_evidence_count": 2,
            },
        }

    with patch.object(RAGServiceClient, "query_rag", new=_fake_query_rag):
        # 1. /rag/analyze with context.scope="tenant_only" -> PROJECT_TENANT_ONLY
        r1 = client.post(
            "/api/v1/rag/analyze",
            headers=owner["headers"],
            json={
                "project_id": pid,
                "query": "Dual MLRO sign-off",
                "context": {"scope": "tenant_only"},
            },
        )
        assert r1.status_code == 200, r1.text
        assert captured_calls[-1]["scope_tenant_documents"] is True
        assert captured_calls[-1]["corpus_scope"] == "PROJECT_TENANT_ONLY"
        b1 = r1.json()
        assert b1["retrieved_evidence"][0]["corpus_source"] == "TENANT_PRIVATE"
        assert b1["retrieved_evidence"][0]["tenant_id"] == str(pid)
        assert b1["retrieved_evidence"][1]["corpus_source"] == "PUBLIC_SHARED"
        assert b1["retrieved_evidence"][1]["tenant_id"] is None

        # 2. /rag/analyze default (without tenant_only) -> preserves PUBLIC_AND_PROJECT_TENANT
        r2 = client.post(
            "/api/v1/rag/analyze",
            headers=owner["headers"],
            json={"project_id": pid, "query": "Bribery Act Section 7"},
        )
        assert r2.status_code == 200, r2.text
        assert captured_calls[-1]["scope_tenant_documents"] is False
        assert captured_calls[-1]["corpus_scope"] == "PUBLIC_AND_PROJECT_TENANT"

        # 3. /query with context.scope="shared_and_tenant" -> PUBLIC_AND_PROJECT_TENANT + metadata
        r3 = client.post(
            "/api/v1/query",
            headers=owner["headers"],
            json={
                "project_id": pid,
                "query": "Combine SOP and Bribery Act",
                "context": {"scope": "shared_and_tenant"},
            },
        )
        assert r3.status_code == 200, r3.text
        assert captured_calls[-1]["scope_tenant_documents"] is False
        assert captured_calls[-1]["corpus_scope"] == "PUBLIC_AND_PROJECT_TENANT"
        b3 = r3.json()
        assert b3["retrieved_evidence"][0]["corpus_source"] == "TENANT_PRIVATE"
        assert b3["retrieved_evidence"][0]["tenant_id"] == str(pid)
        assert b3["retrieved_evidence"][1]["corpus_source"] == "PUBLIC_SHARED"
        assert b3["citations"][0]["corpus_source"] == "TENANT_PRIVATE"
        assert b3["provenance"][0]["corpus_source"] == "PUBLIC_SHARED"

        # 4. /query default with project_id -> fail-closed PROJECT_TENANT_ONLY
        r4 = client.post(
            "/api/v1/query",
            headers=owner["headers"],
            json={"project_id": pid, "query": "Default project scope"},
        )
        assert r4.status_code == 200, r4.text
        assert captured_calls[-1]["scope_tenant_documents"] is True
        assert captured_calls[-1]["corpus_scope"] == "PROJECT_TENANT_ONLY"


def test_retrieval_scope_matrix_public_tenant_and_shared_supplied_or_omitted(
    client: TestClient,
    tmp_path,
    monkeypatch,
):
    """Explicitly test public_only, tenant_only, and shared_and_tenant with supplied vs omitted project_id."""
    upload_dir = tmp_path / "isolated_public_only_uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("FINREG_UPLOAD_DIR", str(upload_dir))

    owner = _register_and_login(client, "BUILDER", "pub_scope_owner")
    outsider = _register_and_login(client, "BUILDER", "pub_scope_outsider")
    pid = _create_project(client, owner["headers"], "PUBSCOPE")

    pdf_bytes = _build_pdf_bytes(["Confidential internal SOP threshold is £250."])
    with (
        patch.object(
            RAGServiceClient,
            "stage_tenant_document",
            return_value={"status": "STAGED", "chunk_count": 1},
        ),
        patch.object(
            RAGServiceClient,
            "activate_tenant_document",
            return_value={"status": "ACTIVE", "fence_epoch": 1, "chunks_updated": 1},
        ),
    ):
        up_res = client.post(
            f"/api/v1/projects/{pid}/attachments",
            headers=owner["headers"],
            files={"file": ("secret_sop.pdf", pdf_bytes, "application/pdf")},
        )
    assert up_res.status_code == 201, up_res.text
    att_doc_id = str(up_res.json()["attachment_id"])

    wire_requests: List[Dict[str, Any]] = []

    def _fake_signed_post(
        self,
        path: str,
        payload: Dict[str, Any],
        *,
        verified_user_id,
        verified_project_id,
        corpus_scope: str,
        authz_epoch: int = 0,
        authz_mode: str = "SCOPED_EMPTY",
        authz_count: int = 0,
        authz_grant_id: str = "",
        authz_grant_sha256: Optional[str] = None,
    ) -> Dict[str, Any]:
        wire_requests.append(
            {
                "path": path,
                "payload": dict(payload),
                "verified_user_id": verified_user_id,
                "verified_project_id": verified_project_id,
                "corpus_scope": corpus_scope,
                "authz_mode": authz_mode,
                "authz_count": authz_count,
            }
        )
        pub_ev = {
            "chunk_id": "UK-03-R001-C01",
            "record_id": "UK-03-R001",
            "project_id": None,
            "source_title": "Bribery Act 2010",
            "jurisdiction": "UK",
            "text": "Adequate procedures defence.",
            "visibility": "PUBLIC",
            "is_approved_for_rag": True,
            "validation_status": "Approved",
        }
        ten_ev = {
            "chunk_id": f"PRIV-{att_doc_id}-C01",
            "record_id": att_doc_id,
            "document_id": att_doc_id,
            "project_id": str(pid),
            "source_title": "Secret SOP",
            "jurisdiction": "UK",
            "text": "Confidential internal SOP threshold is £250.",
            "visibility": "PROJECT_SHARED",
            "is_approved_for_rag": True,
            "validation_status": "Approved",
        }
        if corpus_scope == "PUBLIC_CANONICAL_ONLY":
            items = [pub_ev]
        elif corpus_scope == "PROJECT_TENANT_ONLY":
            items = [ten_ev]
        else:
            items = [ten_ev, pub_ev]
        return {
            "request_id": f"REQ-{uuid.uuid4().hex[:8].upper()}",
            "status": "GROUNDED",
            "grounded": True,
            "answer": "Grounded compliance synthesis.",
            "retrieved_evidence": [dict(i) for i in items],
            "citations": [dict(i) for i in items],
            "provenance": [dict(i) for i in items],
            "conflicts": [],
            "metadata": {
                "requires_human_review": False,
                "approved_evidence_count": len(items),
                "unique_evidence_count": len(items),
            },
        }

    with patch.object(RAGServiceClient, "_signed_post", new=_fake_signed_post):
        # 1A. public_only (+ canonical_only, shared_only) with project_id SUPPLIED -> PUBLIC_CANONICAL_ONLY
        for endpoint in ("/api/v1/query", "/api/v1/rag/analyze"):
            for scope_name in ("public_only", "canonical_only", "shared_only"):
                resp = client.post(
                    endpoint,
                    headers=owner["headers"],
                    json={
                        "project_id": pid,
                        "query": "Bribery Act Section 7 adequate procedures",
                        "context": {"scope": scope_name, "tenant_id": str(pid)},
                    },
                )
                assert resp.status_code == 200, f"{endpoint} ({scope_name}): {resp.text}"
                wire = wire_requests[-1]
                assert wire["corpus_scope"] == "PUBLIC_CANONICAL_ONLY"
                assert wire["verified_project_id"] is None
                assert wire["authz_mode"] == "NONE"
                assert wire["authz_count"] == 0
                assert "project_id" not in wire["payload"]
                assert "tenant_id" not in (wire["payload"].get("context") or {})
                body = resp.json()
                assert body.get("human_review_task") is None
                assert all(
                    ev.get("corpus_source") == "PUBLIC_SHARED" and ev.get("project_id") is None
                    for ev in body.get("retrieved_evidence", [])
                )

        # 1B. public_only with project_id OMITTED (explicit None AND key omitted) -> PUBLIC_CANONICAL_ONLY
        for endpoint in ("/api/v1/query", "/api/v1/rag/analyze"):
            for req_json in (
                {"project_id": None, "query": "Bribery Act", "context": {"scope": "public_only"}},
                {"query": "Bribery Act", "context": {"scope": "public_only"}},
            ):
                r_pub_omitted = client.post(endpoint, headers=owner["headers"], json=req_json)
                assert r_pub_omitted.status_code == 200, r_pub_omitted.text
                wire = wire_requests[-1]
                assert wire["corpus_scope"] == "PUBLIC_CANONICAL_ONLY"
                assert wire["verified_project_id"] is None
                assert wire["authz_mode"] == "NONE"
                assert "project_id" not in wire["payload"]

        # 2A. tenant_only with project_id SUPPLIED -> PROJECT_TENANT_ONLY on both /query and /rag/analyze
        for endpoint in ("/api/v1/query", "/api/v1/rag/analyze"):
            r_ten = client.post(
                endpoint,
                headers=owner["headers"],
                json={"project_id": pid, "query": "Secret SOP", "context": {"scope": "tenant_only"}},
            )
            assert r_ten.status_code == 200, f"{endpoint}: {r_ten.text}"
            wire = wire_requests[-1]
            assert wire["corpus_scope"] == "PROJECT_TENANT_ONLY"
            assert wire["verified_project_id"] == str(pid)
            assert wire["authz_count"] >= 1
            assert wire["payload"]["project_id"] == str(pid)
            assert all(
                ev.get("corpus_source") == "TENANT_PRIVATE" and ev.get("tenant_id") == str(pid)
                for ev in r_ten.json().get("retrieved_evidence", [])
            )

        # 2B. tenant_only with project_id OMITTED (explicit None AND key omitted) -> fail closed 422
        calls_before = len(wire_requests)
        for endpoint in ("/api/v1/query", "/api/v1/rag/analyze"):
            for req_json in (
                {"project_id": None, "query": "No pid", "context": {"scope": "tenant_only"}},
                {"query": "No pid", "context": {"scope": "tenant_only"}},
            ):
                r_ten_missing = client.post(endpoint, headers=owner["headers"], json=req_json)
                assert r_ten_missing.status_code == 422, r_ten_missing.text
        assert len(wire_requests) == calls_before

        # 3A. shared_and_tenant (and combined) with project_id SUPPLIED -> PUBLIC_AND_PROJECT_TENANT
        for endpoint in ("/api/v1/query", "/api/v1/rag/analyze"):
            for scope_name in ("shared_and_tenant", "combined"):
                r_comb = client.post(
                    endpoint,
                    headers=owner["headers"],
                    json={"project_id": pid, "query": "Bribery Act + Secret SOP", "context": {"scope": scope_name}},
                )
                assert r_comb.status_code == 200, f"{endpoint} ({scope_name}): {r_comb.text}"
                wire = wire_requests[-1]
                assert wire["corpus_scope"] == "PUBLIC_AND_PROJECT_TENANT"
                assert wire["verified_project_id"] == str(pid)
                sources = {ev.get("corpus_source") for ev in r_comb.json().get("retrieved_evidence", [])}
                assert sources == {"PUBLIC_SHARED", "TENANT_PRIVATE"}

        # 3B. shared_and_tenant with project_id OMITTED (None or omitted) -> safe PUBLIC_CANONICAL_ONLY (0 tenant docs)
        for endpoint in ("/api/v1/query", "/api/v1/rag/analyze"):
            for req_json in (
                {"project_id": None, "query": "Bribery Act", "context": {"scope": "shared_and_tenant"}},
                {"query": "Bribery Act", "context": {"scope": "shared_and_tenant"}},
            ):
                r_shared_omitted = client.post(endpoint, headers=owner["headers"], json=req_json)
                assert r_shared_omitted.status_code == 200, r_shared_omitted.text
                wire = wire_requests[-1]
                assert wire["corpus_scope"] == "PUBLIC_CANONICAL_ONLY"
                assert wire["verified_project_id"] is None
                assert wire["authz_mode"] == "NONE"
                assert wire["authz_count"] == 0
                assert all(
                    ev.get("corpus_source") == "PUBLIC_SHARED" and ev.get("project_id") is None
                    for ev in r_shared_omitted.json().get("retrieved_evidence", [])
                )

        # 4. Non-member sending project_id alongside public_only still fails closed 403
        r_outsider = client.post(
            "/api/v1/query",
            headers=outsider["headers"],
            json={"project_id": pid, "query": "Bribery Act", "context": {"scope": "public_only"}},
        )
        assert r_outsider.status_code == 403

        # 5. Conflicting or invalid scopes fail closed 422
        assert (
            client.post(
                "/api/v1/query",
                headers=owner["headers"],
                json={"project_id": pid, "query": "Conflict", "context": {"scope": "public_only", "tenant_only": True}},
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/api/v1/query",
                headers=owner["headers"],
                json={"project_id": pid, "query": "Bad scope", "context": {"scope": "unknown_scope"}},
            ).status_code
            == 422
        )

    # 6. Barrier 3 blocks leaked tenant chunks returned during a public_only query (403)
    with patch.object(
        RAGServiceClient,
        "query_rag",
        return_value={
            "request_id": "REQ-LEAK",
            "status": "GROUNDED",
            "grounded": True,
            "answer": "Leaked tenant answer",
            "retrieved_evidence": [
                {
                    "chunk_id": "PRIV-1-C01",
                    "project_id": str(pid),
                    "document_id": att_doc_id,
                    "corpus_source": "TENANT_PRIVATE",
                    "text": "Leaked confidential SOP",
                    "is_approved_for_rag": True,
                }
            ],
            "citations": [],
            "provenance": [],
            "conflicts": [],
            "metadata": {"requires_human_review": False, "approved_evidence_count": 1},
        },
    ):
        leak_res = client.post(
            "/api/v1/query",
            headers=owner["headers"],
            json={"project_id": pid, "query": "Secret SOP", "context": {"scope": "public_only"}},
        )
        assert leak_res.status_code == 403


def test_human_reviews_gateway_public_and_project_scope(
    client: TestClient,
    db: Session,
):
    owner = _register_and_login(client, "BUILDER", "hrq_owner")
    outsider = _register_and_login(client, "BUILDER", "hrq_outsider")
    pid = _create_project(client, owner["headers"], "HRQGATE")

    analysis = AIAnalysis(
        project_id=pid,
        analysis_type="HUMAN_REVIEW_REQUIRED",
        prompt_text="Unapproved evidence check",
        output_summary="Requires review",
        model_name="abc-shield-ai",
        analysis_status="COMPLETED",
    )
    db.add(analysis)
    db.flush()

    gap = ConflictGap(
        analysis_id=analysis.analysis_id,
        project_id=pid,
        issue_type="GAP",
        title="Unapproved Source Gap",
        description="Pending reviewer approval.",
        severity="HIGH",
        review_status="OPEN",
    )
    db.add(gap)
    db.commit()
    db.refresh(gap)

    signed_requests: List[Dict[str, Any]] = []
    public_item = {
        "review_id": "HRQ-PUB001",
        "project_id": None,
        "tenant_id": None,
        "scope_type": "PUBLIC",
        "query": "Bribery Act candidate",
        "status": "OPEN",
        "occurrence_count": 2,
    }

    def _fake_signed_request(
        self,
        method: str,
        path: str,
        *,
        query_string: str = "",
        payload: Optional[Dict[str, Any]] = None,
        verified_user_id,
        verified_project_id,
        corpus_scope: str,
        **_kwargs,
    ):
        signed_requests.append(
            {
                "method": method,
                "path": path,
                "query_string": query_string,
                "payload": payload,
                "verified_user_id": verified_user_id,
                "verified_project_id": verified_project_id,
                "corpus_scope": corpus_scope,
            }
        )
        if method == "GET" and path == "/api/v1/human-reviews":
            return [dict(public_item)]
        if method == "PATCH" and path == "/api/v1/human-reviews/HRQ-PUB001":
            updated = dict(public_item)
            updated["status"] = payload["status"]
            updated["reviewer_notes"] = payload.get("reviewer_notes")
            return updated
        raise AssertionError(f"Unexpected call: {method} {path}")

    # 1. Unauthenticated requests fail 401
    assert client.get("/api/v1/human-reviews?public_only=true").status_code == 401
    assert (
        client.patch(
            "/api/v1/human-reviews/HRQ-PUB001",
            json={"status": "RESOLVED"},
        ).status_code
        == 401
    )

    with patch.object(RAGServiceClient, "_signed_request", new=_fake_signed_request):
        # 2. Public HRQ proxy list enforces PUBLIC_CANONICAL_ONLY + verified_project_id=None
        pub_list = client.get(
            "/api/v1/human-reviews?public_only=true",
            headers=owner["headers"],
        )
        assert pub_list.status_code == 200, pub_list.text
        assert len(pub_list.json()) == 1
        assert pub_list.json()[0]["review_id"] == "HRQ-PUB001"
        assert signed_requests[-1]["corpus_scope"] == "PUBLIC_CANONICAL_ONLY"
        assert signed_requests[-1]["verified_project_id"] is None

        # 3. Project HRQ list enforces project membership (outsider blocked 403)
        outsider_list = client.get(
            f"/api/v1/human-reviews?project_id={pid}",
            headers=outsider["headers"],
        )
        assert outsider_list.status_code == 403

        member_list = client.get(
            f"/api/v1/human-reviews?project_id={pid}",
            headers=owner["headers"],
        )
        assert member_list.status_code == 200, member_list.text
        assert any(int(r["conflict_gap_id"]) == gap.conflict_gap_id for r in member_list.json())

        # 4. Invalid status or traversal ID fails 422
        assert (
            client.patch(
                "/api/v1/human-reviews/HRQ-PUB001",
                headers=owner["headers"],
                json={"status": "BYPASS"},
            ).status_code
            == 422
        )
        assert (
            client.patch(
                "/api/v1/human-reviews/bad@id",
                headers=owner["headers"],
                json={"status": "RESOLVED"},
            ).status_code
            == 422
        )

        # 5. Public HRQ patch succeeds via signed PUBLIC_CANONICAL_ONLY and records AuditEvent
        patch_pub = client.patch(
            "/api/v1/human-reviews/HRQ-PUB001",
            headers=owner["headers"],
            json={"review_status": "RESOLVED", "resolution_notes": "Checked canonical text"},
        )
        assert patch_pub.status_code == 200, patch_pub.text
        assert patch_pub.json()["status"] == "RESOLVED"
        assert signed_requests[-1]["corpus_scope"] == "PUBLIC_CANONICAL_ONLY"
        assert signed_requests[-1]["verified_project_id"] is None

        audit = (
            db.query(AuditEvent)
            .filter(AuditEvent.event_type == "PUBLIC_HUMAN_REVIEW_UPDATED")
            .order_by(AuditEvent.audit_event_id.desc())
            .first()
        )
        assert audit is not None
        assert audit.actor_user_id == owner["user"]["user_id"]

        # 6. Project HRQ patch blocks outsider (403) and succeeds for owner
        assert (
            client.patch(
                f"/api/v1/human-reviews/{gap.conflict_gap_id}?project_id={pid}",
                headers=outsider["headers"],
                json={"status": "RESOLVED"},
            ).status_code
            == 403
        )
        patch_proj = client.patch(
            f"/api/v1/human-reviews/{gap.conflict_gap_id}?project_id={pid}",
            headers=owner["headers"],
            json={"status": "RESOLVED", "resolution_notes": "Resolved in project"},
        )
        assert patch_proj.status_code == 200, patch_proj.text
        assert patch_proj.json()["review_status"] == "RESOLVED"
