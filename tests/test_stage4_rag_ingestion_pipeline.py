"""Stage 4 isolated end-to-end backend tests for PDF ingestion, dedup, lifecycle gating, and retrieval."""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.audit import AuditEvent
from app.models.identity import User
from app.models.project import Project
from app.security.rag_gateway_guard import (
    authorize_rag_execution,
    reconcile_pending_rag_revocations,
)
from app.services.rag_service import RAGServiceClient
from tests.test_uat_backend_packages import _register_and_login


def _build_pdf_bytes(lines: List[str]) -> bytes:
    """Construct a valid minimal PDF 1.4 containing extractable Helvetica text (or blank page if empty)."""
    if lines:
        ops = ["BT", "/F1 12 Tf", "72 720 Td"]
        for idx, raw in enumerate(lines):
            esc = raw.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            if idx > 0:
                ops.append("0 -18 Td")
            ops.append(f"({esc}) Tj")
        ops.append("ET")
        stream_data = "\n".join(ops).encode("latin-1")
    else:
        stream_data = b""

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream_data)} >>\nstream\n".encode("ascii")
            + stream_data
            + b"\nendstream\nendobj\n"
        ),
    ]

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


class _InMemoryAiGateway:
    """Deterministic stateful simulator of :8001 tenant ChromaDB + fencing + public canonical retrieval."""

    def __init__(self) -> None:
        self.vectors: Dict[tuple[str, str], List[Dict[str, Any]]] = {}
        self.doc_fences: Dict[tuple[str, str], int] = {}
        self.stage_calls: List[Dict[str, Any]] = []
        self.fail_activate_once = False
        self.fail_deactivate_once = False
        self.leak_unauthorized_doc_once: Optional[Dict[str, Any]] = None

    def stage(
        self,
        *,
        project_id: int,
        document_id: str,
        document_owner_id: str,
        actor_user_id: str,
        visibility: str,
        fence_epoch: int,
        document_sha256: str,
        filename: str,
        chunks: List[Dict[str, Any]],
        category: Optional[str] = None,
        project_jurisdiction: Optional[str] = None,
        created_at: Optional[str] = None,
        replace_existing: bool = True,
    ) -> Dict[str, Any]:
        pid = str(project_id)
        did = str(document_id)
        key = (pid, did)
        if int(fence_epoch) < self.doc_fences.get(key, 0):
            raise ValueError("Stale fence epoch during stage")
        self.doc_fences[key] = int(fence_epoch)
        self.stage_calls.append(
            {
                "project_id": pid,
                "document_id": did,
                "document_owner_id": str(document_owner_id),
                "visibility": visibility,
                "fence_epoch": int(fence_epoch),
                "document_sha256": document_sha256,
                "filename": filename,
                "category": category,
                "project_jurisdiction": project_jurisdiction,
                "created_at": created_at,
                "replace_existing": replace_existing,
                "chunk_count": len(chunks),
            }
        )
        existing = [] if replace_existing else list(self.vectors.get(key, []))
        for ch in chunks:
            existing.append(
                {
                    "project_id": pid,
                    "document_id": did,
                    "document_owner_id": str(document_owner_id),
                    "owner_user_id": str(document_owner_id),
                    "visibility": visibility,
                    "activation_state": "STAGING",
                    "document_status": "STAGING",
                    "chunk_id": ch["chunk_id"],
                    "text": ch["text"],
                    "section_article": ch.get("section_article") or "Page 1",
                    "title": ch.get("title") or filename,
                    "regulation": filename,
                    "document_sha256": document_sha256,
                    "category": category or "ADVISORY_REFERENCE",
                    "created_at": created_at or "",
                }
            )
        self.vectors[key] = existing
        return {"status": "STAGING", "project_id": pid, "document_id": did, "chunks_staged": len(chunks)}

    def activate(self, *, project_id: int, document_id: str, actor_user_id: str, fence_epoch: int) -> Dict[str, Any]:
        if self.fail_activate_once:
            self.fail_activate_once = False
            raise httpx.ConnectError("Simulated :8001 outage during activate")
        key = (str(project_id), str(document_id))
        if int(fence_epoch) < self.doc_fences.get(key, 0):
            raise ValueError("Stale fence epoch during activate")
        rows = self.vectors.get(key, [])
        for row in rows:
            row["activation_state"] = "ACTIVE"
            row["document_status"] = "ACTIVE"
        return {"status": "ACTIVE", "project_id": str(project_id), "document_id": str(document_id), "chunks_updated": len(rows)}

    def deactivate(self, *, project_id: int, document_id: str, actor_user_id: str, fence_epoch: int) -> Dict[str, Any]:
        if self.fail_deactivate_once:
            self.fail_deactivate_once = False
            raise httpx.ConnectError("Simulated :8001 outage during deactivate")
        key = (str(project_id), str(document_id))
        self.doc_fences[key] = max(self.doc_fences.get(key, 0), int(fence_epoch))
        rows = self.vectors.get(key, [])
        for row in rows:
            row["activation_state"] = "RECOVERY_PENDING"
            row["document_status"] = "RECOVERY_PENDING"
        return {"status": "RECOVERY_PENDING", "chunks_updated": len(rows)}

    def revoke(self, *, project_id: int, document_id: str, actor_user_id: str, fence_epoch: int) -> Dict[str, Any]:
        key = (str(project_id), str(document_id))
        self.doc_fences[key] = max(self.doc_fences.get(key, 0), int(fence_epoch))
        removed = len(self.vectors.pop(key, []))
        return {"status": "REVOKED_AND_DELETED", "chunks_deleted": removed}

    def query(
        self,
        query: str,
        project_id: Optional[str] = None,
        requirement_ids: Optional[List[str]] = None,
        advisor_advice_ids: Optional[List[str]] = None,
        context: Optional[Dict[str, Any]] = None,
        scope_tenant_documents: bool = False,
        authz_ctx: Optional[Any] = None,
        **kwargs,
    ) -> Dict[str, Any]:
        if self.leak_unauthorized_doc_once is not None:
            leaked = self.leak_unauthorized_doc_once
            self.leak_unauthorized_doc_once = None
            return leaked

        scope = getattr(authz_ctx, "corpus_scope", None) or ("PROJECT_TENANT_ONLY" if scope_tenant_documents else "PUBLIC_CANONICAL_ONLY")
        verified_pid = getattr(authz_ctx, "verified_project_id", None) or project_id
        verified_uid = str(getattr(authz_ctx, "actor_user_id", "") or "")
        grant_docs = set(getattr(authz_ctx, "authorized_doc_set", set()) or ())

        evidence: List[Dict[str, Any]] = []
        citations: List[Dict[str, Any]] = []
        provenance: List[Dict[str, Any]] = []

        if scope in ("PROJECT_TENANT_ONLY", "PUBLIC_AND_PROJECT_TENANT") and verified_pid is not None:
            for (pid, did), rows in self.vectors.items():
                if pid != str(verified_pid) or did not in grant_docs:
                    continue
                for row in rows:
                    if row["activation_state"] != "ACTIVE":
                        continue
                    if row["visibility"] == "USER_PRIVATE" and row["document_owner_id"] != verified_uid:
                        continue
                    evidence.append({
                        "chunk_id": row["chunk_id"],
                        "text": row["text"],
                        "regulation": row["regulation"],
                        "regulator": "Tenant Upload",
                        "section_article": row["section_article"],
                        "title": row["title"],
                        "project_id": pid,
                        "document_id": did,
                        "visibility": row["visibility"],
                        "similarity_score": 0.91,
                        "is_approved_for_rag": True,
                    })
                    citations.append({
                        "source_id": f"TENANT-DOC-{did}",
                        "regulation": row["regulation"],
                        "regulator": "Tenant Upload",
                        "section_article": row["section_article"],
                        "title": row["title"],
                        "official_source": f"Project Upload: {row['regulation']}",
                        "authority": "Project Document",
                        "relevance_score": 0.91,
                        "project_id": pid,
                        "document_id": did,
                        "visibility": row["visibility"],
                        "is_approved_for_rag": True,
                    })
                    provenance.append({
                        "record_id": f"TENANT-{pid}-{did}-{row['chunk_id']}",
                        "source_id": f"TENANT-DOC-{did}",
                        "chunk_id": row["chunk_id"],
                        "regulation": row["regulation"],
                        "section_article": row["section_article"],
                        "validation_status": "Approved",
                        "project_id": pid,
                        "document_id": did,
                        "visibility": row["visibility"],
                    })

        if scope in ("PUBLIC_CANONICAL_ONLY", "PUBLIC_AND_PROJECT_TENANT"):
            evidence.append({
                "chunk_id": "PUB-CAN-001",
                "text": "FCA Bribery Act and SYSC governance canonical reference.",
                "regulation": "Bribery Act 2010",
                "regulator": "UK Parliament",
                "section_article": "Section 7",
                "title": "Adequate Procedures",
                "project_id": None,
                "document_id": None,
                "visibility": "PUBLIC",
                "similarity_score": 0.85,
                "is_approved_for_rag": True,
            })
            citations.append({
                "source_id": "PUB-BRIBERY-S7",
                "regulation": "Bribery Act 2010",
                "regulator": "UK Parliament",
                "section_article": "Section 7",
                "title": "Adequate Procedures",
                "official_source": "legislation.gov.uk",
                "authority": "Statute",
                "relevance_score": 0.85,
                "project_id": None,
                "document_id": None,
                "visibility": "PUBLIC",
                "is_approved_for_rag": True,
            })
            provenance.append({
                "record_id": "REC-PUB-001",
                "source_id": "PUB-BRIBERY-S7",
                "chunk_id": "PUB-CAN-001",
                "regulation": "Bribery Act 2010",
                "section_article": "Section 7",
                "validation_status": "Approved",
                "project_id": None,
                "document_id": None,
                "visibility": "PUBLIC",
            })

        grounded = len(evidence) > 0
        answer = " | ".join(ev["text"] for ev in evidence) if grounded else None
        return {
            "request_id": f"req-test-{uuid.uuid4().hex[:6]}",
            "status": "GROUNDED" if grounded else "INSUFFICIENT_EVIDENCE",
            "grounded": grounded,
            "answer": answer,
            "citations": citations,
            "provenance": provenance,
            "conflicts": [],
            "retrieved_evidence": evidence,
            "metadata": {
                "corpus_scope": scope,
                "tenant_only": scope == "PROJECT_TENANT_ONLY",
                "model_name": "stage4-test-sim",
            },
        }


@pytest.fixture
def stage4_env(tmp_path, monkeypatch):
    """Isolate uploads to tmp_path and bind RAGServiceClient to an in-memory vector gateway."""
    upload_dir = tmp_path / "isolated_uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("FINREG_UPLOAD_DIR", str(upload_dir))

    gw = _InMemoryAiGateway()

    def _stage(self, **kwargs):
        return gw.stage(**kwargs)

    def _activate(self, **kwargs):
        return gw.activate(**kwargs)

    def _deactivate(self, **kwargs):
        return gw.deactivate(**kwargs)

    def _revoke(self, **kwargs):
        return gw.revoke(**kwargs)

    def _query(self, **kwargs):
        return gw.query(**kwargs)

    with (
        patch.object(RAGServiceClient, "stage_tenant_document", new=_stage),
        patch.object(RAGServiceClient, "activate_tenant_document", new=_activate),
        patch.object(RAGServiceClient, "deactivate_tenant_document", new=_deactivate),
        patch.object(RAGServiceClient, "revoke_tenant_document", new=_revoke),
        patch.object(RAGServiceClient, "query_rag", new=_query),
    ):
        yield gw, upload_dir


def _create_project(client: TestClient, headers: dict, prefix: str = "S4") -> int:
    uid = uuid.uuid4().hex[:6].upper()
    resp = client.post(
        "/api/v1/projects",
        headers=headers,
        json={
            "project_name": f"{prefix} Project {uid}",
            "project_code": f"PRJ-{prefix}-{uid}",
            "description": "Stage 4 test project",
            "jurisdiction": "UK",
            "regulatory_scope": "FCA SYSC & AML",
        },
    )
    assert resp.status_code == 201, resp.text
    return int(resp.json()["project_id"])


def test_stage4_pdf_upload_extraction_staging_activation_and_retrieval(
    client: TestClient,
    stage4_env,
):
    gw, _ = stage4_env
    owner = _register_and_login(client, "BUILDER", "s4_owner")
    pid = _create_project(client, owner["headers"], "INGEST")

    pdf_bytes = _build_pdf_bytes([
        "Acme FinTech Escalation Standard Operating Procedure.",
        "Dual MLRO approval is mandatory before releasing high-risk cross-border transfers over GBP 5000.",
    ])

    up = client.post(
        f"/api/v1/projects/{pid}/attachments",
        headers=owner["headers"],
        files={"file": ("escalation_sop.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 201, up.text
    up_body = up.json()
    aid = up_body["attachment_id"]
    assert up_body["activation_state"] == "ACTIVE"
    assert up_body["indexing_status"] == "ACTIVE"
    assert up_body["chunk_count"] >= 1
    assert up_body["visibility"] == "PROJECT_SHARED"
    assert len(up_body["document_sha256"]) == 64

    # Staging call forwarded verified metadata (never untrusted frontend metadata)
    assert len(gw.stage_calls) == 1
    staged_req = gw.stage_calls[0]
    assert staged_req["project_id"] == str(pid)
    assert staged_req["document_id"] == str(aid)
    assert staged_req["document_owner_id"] == str(owner["user"]["user_id"])
    assert staged_req["visibility"] == "PROJECT_SHARED"
    assert staged_req["project_jurisdiction"] == "UK"

    # List & download reflect ACTIVE indexed state and authentic PDF bytes
    lst = client.get(f"/api/v1/projects/{pid}/attachments", headers=owner["headers"])
    assert lst.status_code == 200
    assert lst.json()[0]["activation_state"] == "ACTIVE"
    assert lst.json()[0]["chunk_count"] == up_body["chunk_count"]

    dl = client.get(f"/api/v1/projects/{pid}/attachments/{aid}", headers=owner["headers"])
    assert dl.status_code == 200
    assert dl.content == pdf_bytes

    # Project-scoped RAG query returns grounded answer citing this uploaded document
    q_res = client.post(
        "/api/v1/query",
        headers=owner["headers"],
        json={"project_id": pid, "query": "When is dual MLRO approval required?"},
    )
    assert q_res.status_code == 200, q_res.text
    q_body = q_res.json()
    assert q_body["grounded"] is True
    assert "MLRO" in q_body["answer"]
    assert any(c.get("document_id") == str(aid) and c.get("project_id") == str(pid) for c in q_body["citations"])
    assert all(ev.get("project_id") == str(pid) for ev in q_body["retrieved_evidence"])

    # Combined public + project query merges both corpora safely when explicitly requested
    q_combo = client.post(
        "/api/v1/query",
        headers=owner["headers"],
        json={
            "project_id": pid,
            "query": "Combine MLRO SOP with Bribery Act Section 7",
            "context": {"include_public_corpus": True},
        },
    )
    assert q_combo.status_code == 200, q_combo.text
    combo_ev = q_combo.json()["retrieved_evidence"]
    assert any(ev.get("project_id") == str(pid) and ev.get("document_id") == str(aid) for ev in combo_ev)
    assert any(ev.get("project_id") is None and ev.get("visibility") == "PUBLIC" for ev in combo_ev)

    # Pure public query NEVER leaks tenant document chunks
    q_pub = client.post(
        "/api/v1/query",
        headers=owner["headers"],
        json={"project_id": None, "query": "Dual MLRO approval threshold"},
    )
    assert q_pub.status_code == 200
    assert all(ev.get("project_id") is None for ev in q_pub.json()["retrieved_evidence"])
    assert "Dual MLRO approval" not in (q_pub.json().get("answer") or "")


def test_stage4_blank_pdf_and_duplicate_conflict_and_reindex_idempotency(
    client: TestClient,
    db: Session,
    stage4_env,
):
    gw, _ = stage4_env
    owner = _register_and_login(client, "BUILDER", "s4_dup")
    p1 = _create_project(client, owner["headers"], "DUP1")
    p2 = _create_project(client, owner["headers"], "DUP2")

    # 1. Invalid spoofed non-PDF fails 422
    bad = client.post(
        f"/api/v1/projects/{p1}/attachments",
        headers=owner["headers"],
        files={"file": ("spoof.pdf", b"NOT_A_PDF_HEADER", "application/pdf")},
    )
    assert bad.status_code == 422

    # 2. Blank valid PDF succeeds 201 as NOT_YET_INDEXED and stays excluded from authorized RAG docs
    blank_pdf = _build_pdf_bytes([])
    blank_res = client.post(
        f"/api/v1/projects/{p1}/attachments",
        headers=owner["headers"],
        files={"file": ("blank.pdf", blank_pdf, "application/pdf")},
    )
    assert blank_res.status_code == 201, blank_res.text
    blank_id = blank_res.json()["attachment_id"]
    assert blank_res.json()["activation_state"] == "NOT_YET_INDEXED"
    assert blank_res.json()["chunk_count"] == 0

    owner_user = db.query(User).filter(User.user_id == owner["user"]["user_id"]).first()
    authz_ctx = authorize_rag_execution(
        db=db,
        current_user=owner_user,
        raw_project_id=p1,
        tenant_only=True,
    )
    assert str(blank_id) not in authz_ctx.authorized_doc_set

    # 3. Duplicate upload of active PDF in same project fails 409 Conflict without creating extra rows/vectors
    policy_pdf = _build_pdf_bytes(["Mandatory capital liquidity ratio buffer is 12.5 percent."])
    first = client.post(
        f"/api/v1/projects/{p1}/attachments",
        headers=owner["headers"],
        files={"file": ("liquidity.pdf", policy_pdf, "application/pdf")},
    )
    assert first.status_code == 201
    first_id = first.json()["attachment_id"]
    vec_count_before = len(gw.vectors[(str(p1), str(first_id))])

    dup = client.post(
        f"/api/v1/projects/{p1}/attachments",
        headers=owner["headers"],
        files={"file": ("liquidity_copy.pdf", policy_pdf, "application/pdf")},
    )
    assert dup.status_code == 409

    # Same content in a different project is allowed (project-scoped deduplication)
    other_proj = client.post(
        f"/api/v1/projects/{p2}/attachments",
        headers=owner["headers"],
        files={"file": ("liquidity.pdf", policy_pdf, "application/pdf")},
    )
    assert other_proj.status_code == 201

    # 4. Reindex replaces existing vectors idempotently (zero duplicate vectors)
    reidx = client.post(
        f"/api/v1/projects/{p1}/attachments/{first_id}/reindex",
        headers=owner["headers"],
    )
    assert reidx.status_code == 200, reidx.text
    assert reidx.json()["activation_state"] == "ACTIVE"
    assert len(gw.vectors[(str(p1), str(first_id))]) == vec_count_before


def test_stage4_staging_invisibility_and_private_and_cross_project_isolation(
    client: TestClient,
    db: Session,
    stage4_env,
):
    gw, _ = stage4_env
    owner_a = _register_and_login(client, "BUILDER", "s4_a")
    member_b = _register_and_login(client, "ADVISOR", "s4_b")
    outsider = _register_and_login(client, "BUILDER", "s4_out")

    pid = _create_project(client, owner_a["headers"], "PRIV")
    # Invite & accept member_b into same project
    inv = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations",
        headers=owner_a["headers"],
        json={
            "advisor_email": member_b["user"]["email"],
            "access_level": "LEGAL",
        },
    )
    assert inv.status_code == 201, inv.text
    inv_id = inv.json()["invitation_id"]
    acc = client.post(
        f"/api/v1/advisors/me/invitations/{inv_id}/accept",
        headers=member_b["headers"],
    )
    assert acc.status_code == 200, acc.text

    # 1. Owner A uploads a USER_PRIVATE document
    priv_pdf = _build_pdf_bytes(["Private legal privilege note TOKEN-PRIVATE-771 for owner only."])
    up_priv = client.post(
        f"/api/v1/projects/{pid}/attachments",
        headers=owner_a["headers"],
        data={"category": "USER_PRIVATE"},
        files={"file": ("priv_legal.pdf", priv_pdf, "application/pdf")},
    )
    assert up_priv.status_code == 201, up_priv.text
    priv_id = up_priv.json()["attachment_id"]
    assert up_priv.json()["visibility"] == "USER_PRIVATE"

    # Member B cannot list, download, reindex, delete, or query Owner A's USER_PRIVATE doc
    b_list = client.get(f"/api/v1/projects/{pid}/attachments", headers=member_b["headers"])
    assert b_list.status_code == 200
    assert all(item["attachment_id"] != priv_id for item in b_list.json())

    assert client.get(f"/api/v1/projects/{pid}/attachments/{priv_id}", headers=member_b["headers"]).status_code == 403
    assert client.post(f"/api/v1/projects/{pid}/attachments/{priv_id}/reindex", headers=member_b["headers"]).status_code == 403
    assert client.delete(f"/api/v1/projects/{pid}/attachments/{priv_id}", headers=member_b["headers"]).status_code == 403

    q_b = client.post(
        "/api/v1/query",
        headers=member_b["headers"],
        json={"project_id": pid, "query": "What does TOKEN-PRIVATE-771 say?"},
    )
    assert q_b.status_code == 200
    assert "TOKEN-PRIVATE-771" not in (q_b.json().get("answer") or "")

    # Owner A CAN retrieve their own USER_PRIVATE doc
    q_a = client.post(
        "/api/v1/query",
        headers=owner_a["headers"],
        json={"project_id": pid, "query": "What does TOKEN-PRIVATE-771 say?"},
    )
    assert q_a.status_code == 200
    assert "TOKEN-PRIVATE-771" in q_a.json()["answer"]

    # Member B can upload identical PDF content into their own USER_PRIVATE scope without 409 collision
    up_b_priv = client.post(
        f"/api/v1/projects/{pid}/attachments",
        headers=member_b["headers"],
        data={"category": "USER_PRIVATE"},
        files={"file": ("b_priv.pdf", priv_pdf, "application/pdf")},
    )
    assert up_b_priv.status_code == 201

    # 2. Simulate STAGING doc (unactivated) -> excluded from authz & blocked by Barrier 3 if :8001 leaks it
    db.add(
        AuditEvent(
            project_id=pid,
            actor_user_id=owner_a["user"]["user_id"],
            event_type="RAG_DOC_STAGING",
            entity_type="ATTACHMENT",
            entity_id=priv_id,
            event_description="Simulated re-staging in progress",
            new_values={"state": "STAGING"},
        )
    )
    db.commit()
    owner_a_user = db.query(User).filter(User.user_id == owner_a["user"]["user_id"]).first()
    authz_staging = authorize_rag_execution(
        db=db,
        current_user=owner_a_user,
        raw_project_id=pid,
        tenant_only=True,
    )
    assert str(priv_id) not in authz_staging.authorized_doc_set

    # If :8001 leaks that unactivated doc_id on first try, Barrier 3 rejects & retries safely
    gw.leak_unauthorized_doc_once = {
        "request_id": "req-leak",
        "status": "GROUNDED",
        "grounded": True,
        "answer": "STALE_STAGING_LEAK",
        "citations": [{"source_id": "X", "title": "Stale", "project_id": str(pid), "document_id": str(priv_id)}],
        "provenance": [],
        "conflicts": [],
        "retrieved_evidence": [{"chunk_id": "c1", "text": "STALE_STAGING_LEAK", "project_id": str(pid), "document_id": str(priv_id)}],
        "metadata": {},
    }
    q_stale = client.post(
        "/api/v1/query",
        headers=owner_a["headers"],
        json={"project_id": pid, "query": "Check staging leak guard"},
    )
    assert q_stale.status_code == 200
    assert "STALE_STAGING_LEAK" not in (q_stale.json().get("answer") or "")

    # 3. Outsider non-member receives 403 across all endpoints
    assert client.get(f"/api/v1/projects/{pid}/attachments", headers=outsider["headers"]).status_code == 403
    assert client.post("/api/v1/query", headers=outsider["headers"], json={"project_id": pid, "query": "leak"}).status_code == 403


def test_stage4_partial_failure_recovery_and_delete_revocation(
    client: TestClient,
    db: Session,
    stage4_env,
):
    gw, _ = stage4_env
    owner = _register_and_login(client, "BUILDER", "s4_rec")
    pid = _create_project(client, owner["headers"], "REC")

    # Simulate partial failure where stage succeeds, activate fails, AND deactivate fails -> logs RAG_RECOVERY_PENDING
    gw.fail_activate_once = True
    gw.fail_deactivate_once = True
    rec_pdf = _build_pdf_bytes(["Recovery clause 99.1 must stay invisible until reindexed safely."])
    up = client.post(
        f"/api/v1/projects/{pid}/attachments",
        headers=owner["headers"],
        files={"file": ("recovery_clause.pdf", rec_pdf, "application/pdf")},
    )
    assert up.status_code == 201, up.text
    up_body = up.json()
    aid = up_body["attachment_id"]
    assert up_body["activation_state"] == "RECOVERY_PENDING"
    assert up_body["chunk_count"] == 0

    # Document must remain blocked from RAG query authorization
    owner_user = db.query(User).filter(User.user_id == owner["user"]["user_id"]).first()
    authz = authorize_rag_execution(db=db, current_user=owner_user, raw_project_id=pid, tenant_only=True)
    assert str(aid) not in authz.authorized_doc_set

    # Background reconciliation cleans up stale chunks and resolves RAG_RECOVERY_PENDING
    summary = reconcile_pending_rag_revocations(db, RAGServiceClient())
    assert summary["reconciled"] >= 1
    assert gw.vectors[(str(pid), str(aid))][0]["activation_state"] == "RECOVERY_PENDING"

    # Manual reindex retry promotes cleanly to ACTIVE without duplicate chunks
    reidx = client.post(f"/api/v1/projects/{pid}/attachments/{aid}/reindex", headers=owner["headers"])
    assert reidx.status_code == 200
    assert reidx.json()["activation_state"] == "ACTIVE"
    assert reidx.json()["chunk_count"] == 1
    assert len(gw.vectors[(str(pid), str(aid))]) == 1

    # Delete revokes vectors synchronously & removes file + DB row
    del_res = client.delete(f"/api/v1/projects/{pid}/attachments/{aid}", headers=owner["headers"])
    assert del_res.status_code == 204
    assert (str(pid), str(aid)) not in gw.vectors
    assert client.get(f"/api/v1/projects/{pid}/attachments/{aid}", headers=owner["headers"]).status_code == 404


def test_stage4_disabled_project_blocks_upload_reindex_and_delete(
    client: TestClient,
    db: Session,
    stage4_env,
):
    owner = _register_and_login(client, "BUILDER", "s4_dis")
    pid = _create_project(client, owner["headers"], "DIS")
    pdf = _build_pdf_bytes(["Active doc prior to administrative disable."])
    up = client.post(
        f"/api/v1/projects/{pid}/attachments",
        headers=owner["headers"],
        files={"file": ("pre_disable.pdf", pdf, "application/pdf")},
    )
    assert up.status_code == 201
    aid = up.json()["attachment_id"]

    proj = db.query(Project).filter(Project.project_id == pid).first()
    proj.status = "DISABLED"
    db.commit()

    assert client.post(
        f"/api/v1/projects/{pid}/attachments",
        headers=owner["headers"],
        files={"file": ("blocked.pdf", _build_pdf_bytes(["Should be rejected."]), "application/pdf")},
    ).status_code == 403
    assert client.post(f"/api/v1/projects/{pid}/attachments/{aid}/reindex", headers=owner["headers"]).status_code == 403
    assert client.delete(f"/api/v1/projects/{pid}/attachments/{aid}", headers=owner["headers"]).status_code == 403
