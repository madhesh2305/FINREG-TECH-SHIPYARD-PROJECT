"""Stage 1 backend security isolation, concurrency, deletion-race, and recovery tests."""

from __future__ import annotations

import uuid
from unittest.mock import MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.rate_limit import reset_rate_limits
from app.models.advice import Advice
from app.models.attachment import ProjectAttachment
from app.models.audit import AuditEvent
from app.models.project import Project, ProjectMember
from app.security.rag_gateway_guard import (
    authorize_rag_execution,
    reconcile_pending_rag_revocations,
)
from app.services.audit_service import sanitize_payload
from app.services.rag_service import StaleAuthorizationError
from tests.test_uat_backend_packages import _register_and_login


def test_stage1_protected_rag_endpoints_reject_unauthenticated(client: TestClient):
    """All RAG gateway endpoints strictly require valid JWT (401)."""
    for endpoint, payload in [
        ("/api/v1/query", {"query": "test bribery act", "project_id": None}),
        ("/api/v1/compare", {"project_id": None, "advisor_1_id": "ADV-101", "advisor_2_id": "ADV-102"}),
        ("/api/v1/rag/analyze", {"query": "test bribery act", "projectId": None}),
        (
            "/api/v1/rag/compare",
            {
                "advisor_1": {"advice_id": "A1", "advice_text": "One"},
                "advisor_2": {"advice_id": "A2", "advice_text": "Two"},
            },
        ),
    ]:
        resp = client.post(endpoint, json=payload)
        assert resp.status_code == 401, f"Expected 401 on {endpoint}, got {resp.status_code}"


def test_stage1_admin_bypass_and_prj001_alias_removed(
    client: TestClient,
    admin_auth_headers: dict,
    builder_auth_headers: dict,
):
    """Platform ADMIN without ProjectMember fails 403; forged PRJ-001 alias fails 404."""
    r_adm = client.post(
        "/api/v1/query",
        headers=admin_auth_headers,
        json={"project_id": 1, "query": "What is Section 7 of Bribery Act?"},
    )
    assert r_adm.status_code == 403

    r_alias = client.post(
        "/api/v1/query",
        headers=builder_auth_headers,
        json={"project_id": "PRJ-001", "query": "What is Section 7 of Bribery Act?"},
    )
    # Never aliases PRJ-001 -> Project 1; either blocked (403 if PRJ-001 belongs to another team) or 404
    assert r_alias.status_code in (403, 404)

    r_missing = client.post(
        "/api/v1/query",
        headers=builder_auth_headers,
        json={"project_id": f"PRJ-NOALIAS-{uuid.uuid4().hex[:6].upper()}", "query": "What is Section 7 of Bribery Act?"},
    )
    assert r_missing.status_code == 404


def test_stage1_disabled_project_blocked_and_cross_project_advice_idor_blocked(
    client: TestClient,
    db: Session,
    admin_auth_headers: dict,
):
    """Disabled projects and cross-project Advice IDs on /compare fail closed."""
    b1 = _register_and_login(client, "BUILDER", "s1_b1")
    b2 = _register_and_login(client, "BUILDER", "s1_b2")
    uid1 = uuid.uuid4().hex[:6].upper()
    uid2 = uuid.uuid4().hex[:6].upper()

    p1 = client.post(
        "/api/v1/projects",
        headers=b1["headers"],
        json={
            "project_name": f"Proj1 {uid1}",
            "project_code": f"PRJ-S1A-{uid1}",
            "description": "P1",
            "jurisdiction": "UK",
            "regulatory_scope": "MLR 2017",
        },
    ).json()
    p2 = client.post(
        "/api/v1/projects",
        headers=b2["headers"],
        json={
            "project_name": f"Proj2 {uid2}",
            "project_code": f"PRJ-S1B-{uid2}",
            "description": "P2",
            "jurisdiction": "UK",
            "regulatory_scope": "MLR 2017",
        },
    ).json()

    # Create secret advice inside Project 2 (or via advisor_profile_id if needed)
    adv_foreign = client.post(
        f"/api/v1/projects/{p2['project_id']}/advice",
        headers=b2["headers"],
        json={
            "title": "Secret P2 Advice",
            "advice_text": "Confidential P2 position never meant for P1.",
            "recommendation": "Keep secret",
            "assumptions": "None",
        },
    )
    if adv_foreign.status_code in (200, 201):
        foreign_adv_id = adv_foreign.json()["advice_id"]
        # Builder 1 tries to reference Builder 2's advice inside Project 1 /compare
        r_idor = client.post(
            "/api/v1/compare",
            headers=b1["headers"],
            json={
                "project_id": p1["project_id"],
                "advisor_1_id": str(foreign_adv_id),
                "advisor_2_id": "ADV-102",
            },
        )
        assert r_idor.status_code == 404

    # Non-numeric BOLA identifier on /rag/analyze must also fail 404
    r_nonnum = client.post(
        "/api/v1/rag/analyze",
        headers=b1["headers"],
        json={
            "query": "Bribery Act guidance",
            "projectId": p1["project_id"],
            "advisor_advice_ids": ["ADV-NOTEXIST"],
        },
    )
    assert r_nonnum.status_code == 404

    # Disable Project 1 via Admin -> RAG queries blocked 403
    dis = client.patch(
        f"/api/v1/admin/projects/{p1['project_id']}/status",
        headers=admin_auth_headers,
        json={"status": "DISABLED", "reason": "Security hold"},
    )
    assert dis.status_code == 200
    r_dis = client.post(
        "/api/v1/query",
        headers=b1["headers"],
        json={"project_id": p1["project_id"], "query": "Any policy"},
    )
    assert r_dis.status_code == 403


def test_stage1_visibility_shared_vs_user_private_allowlist_and_limit(
    client: TestClient,
    db: Session,
    monkeypatch,
):
    """USER_PRIVATE attachment only enters uploader's allowlist; > MAX_PROJECT_AUTHZ_DOCS fails 422 without truncation."""
    owner = _register_and_login(client, "BUILDER", "vis_own")
    peer = _register_and_login(client, "ADVISOR", "vis_peer")
    uid = uuid.uuid4().hex[:6].upper()

    proj = client.post(
        "/api/v1/projects",
        headers=owner["headers"],
        json={
            "project_name": f"Vis Proj {uid}",
            "project_code": f"PRJ-VIS-{uid}",
            "description": "Visibility check",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    # Add peer as active member
    inv = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations",
        headers=owner["headers"],
        json={"advisor_email": peer["email"], "access_level": "REGULATORY"},
    ).json()
    client.post(f"/api/v1/projects/{pid}/advisor-invitations/{inv['invitation_id']}/accept", headers=peer["headers"])

    owner_uid = owner["user"]["user_id"]
    peer_uid = peer["user"]["user_id"]

    att_shared = ProjectAttachment(
        project_id=pid,
        uploaded_by=owner_uid,
        original_filename="shared.pdf",
        stored_filename="shared.pdf",
        file_size=100,
        category="ADVISORY_REFERENCE",
        storage_path="/tmp/shared.pdf",
    )
    att_private = ProjectAttachment(
        project_id=pid,
        uploaded_by=owner_uid,
        original_filename="private.pdf",
        stored_filename="private.pdf",
        file_size=100,
        category="USER_PRIVATE",
        storage_path="/tmp/private.pdf",
    )
    db.add_all([att_shared, att_private])
    db.commit()
    db.refresh(att_shared)
    db.refresh(att_private)

    from app.models.identity import User
    owner_user = db.query(User).filter(User.user_id == owner_uid).first()
    peer_user = db.query(User).filter(User.user_id == peer_uid).first()

    ctx_owner = authorize_rag_execution(db, owner_user, pid, tenant_only=True)
    ctx_peer = authorize_rag_execution(db, peer_user, pid, tenant_only=True)

    assert str(att_shared.attachment_id) in ctx_owner.authorized_doc_set
    assert str(att_private.attachment_id) in ctx_owner.authorized_doc_set
    assert str(att_shared.attachment_id) in ctx_peer.authorized_doc_set
    assert str(att_private.attachment_id) not in ctx_peer.authorized_doc_set

    # Over MAX_PROJECT_AUTHZ_DOCS fails closed 422 without truncating
    monkeypatch.setattr(settings, "RAG_MAX_PROJECT_AUTHZ_DOCS", 1)
    with pytest.raises(Exception) as exc_info:
        authorize_rag_execution(db, owner_user, pid, tenant_only=True)
    assert "AUTHORIZED_DOC_LIMIT_EXCEEDED" in str(exc_info.value)


def test_stage1_stale_authorization_during_concurrent_deletion_race(
    client: TestClient,
    db: Session,
):
    """Barrier 3: If attachment is deleted while :8001 is in flight, stale doc text is scrubbed and never returned."""
    builder = _register_and_login(client, "BUILDER", "race_b")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={
            "project_name": f"Race Proj {uid}",
            "project_code": f"PRJ-RACE-{uid}",
            "description": "Deletion race",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    att = ProjectAttachment(
        project_id=pid,
        uploaded_by=builder["user"]["user_id"],
        original_filename="doomed.pdf",
        stored_filename="doomed.pdf",
        file_size=100,
        category="ADVISORY_REFERENCE",
        storage_path="/tmp/doomed.pdf",
    )
    db.add(att)
    db.commit()
    db.refresh(att)
    did = str(att.attachment_id)

    call_count = {"n": 0}

    def fake_query_rag(*args, **kwargs):
        call_count["n"] += 1
        # Simulate concurrent Worker B deleting attachment right before :8001 returns on attempt 1
        if call_count["n"] == 1:
            client.delete(f"/api/v1/projects/{pid}/attachments/{did}", headers=builder["headers"])
            return {
                "request_id": "REQ-STALE-1",
                "status": "GROUNDED",
                "grounded": True,
                "answer": "LEAKED_DELETED_DOC_SECRET",
                "citations": [{"source_id": "ATT", "title": "Doomed", "document_id": did, "project_id": str(pid)}],
                "provenance": [],
                "conflicts": [],
                "retrieved_evidence": [{"chunk_id": "C1", "text": "LEAKED_DELETED_DOC_SECRET", "document_id": did, "project_id": str(pid)}],
                "metadata": {},
            }
        # Clean retry sees empty allowlist and returns INSUFFICIENT_EVIDENCE
        return {
            "request_id": "REQ-CLEAN-2",
            "status": "INSUFFICIENT_EVIDENCE",
            "grounded": False,
            "answer": None,
            "citations": [],
            "provenance": [],
            "conflicts": [],
            "retrieved_evidence": [],
            "metadata": {"has_gap": True},
        }

    with patch("app.services.rag_service.RAGServiceClient.query_rag", side_effect=fake_query_rag):
        res = client.post(
            "/api/v1/query",
            headers=builder["headers"],
            json={"project_id": pid, "query": "Tell me secret content"},
        )
    assert res.status_code == 200
    assert call_count["n"] == 2
    assert "LEAKED_DELETED_DOC_SECRET" not in res.text
    assert res.json()["grounded"] is False


def test_stage1_two_phase_delete_outage_logs_recovery_pending_and_reconciles(
    client: TestClient,
    db: Session,
):
    """When :8001 is down during delete_attachment, PG delete commits RAG_RECOVERY_PENDING and reconciles later."""
    builder = _register_and_login(client, "BUILDER", "rec_b")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={
            "project_name": f"Rec Proj {uid}",
            "project_code": f"PRJ-REC-{uid}",
            "description": "Recovery check",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    att = ProjectAttachment(
        project_id=pid,
        uploaded_by=builder["user"]["user_id"],
        original_filename="recover.pdf",
        stored_filename="recover.pdf",
        file_size=100,
        category="ADVISORY_REFERENCE",
        storage_path="/tmp/recover.pdf",
    )
    db.add(att)
    db.commit()
    db.refresh(att)
    aid = att.attachment_id

    with patch("app.services.rag_service.RAGServiceClient.revoke_tenant_document", side_effect=httpx.ConnectError("down")):
        del_res = client.delete(f"/api/v1/projects/{pid}/attachments/{aid}", headers=builder["headers"])
    assert del_res.status_code == 204

    pend = (
        db.query(AuditEvent)
        .filter(
            AuditEvent.project_id == pid,
            AuditEvent.event_type == "RAG_RECOVERY_PENDING",
            AuditEvent.entity_id == aid,
        )
        .first()
    )
    assert pend is not None

    mock_client = MagicMock()
    summary = reconcile_pending_rag_revocations(db, mock_client)
    assert summary["reconciled"] >= 1
    mock_client.revoke_tenant_document.assert_called()

    resolved = (
        db.query(AuditEvent)
        .filter(
            AuditEvent.project_id == pid,
            AuditEvent.event_type == "RAG_RECOVERY_RESOLVED",
            AuditEvent.entity_id == aid,
        )
        .first()
    )
    assert resolved is not None


def test_stage1_rate_limit_backdoor_removed_and_audit_redacts_nested_tokens(client: TestClient):
    """X-Test-Bypass-Rate-Limit is dead; X-Forwarded-For from untrusted peer ignored; nested JWTs redacted."""
    reset_rate_limits()
    orig_enabled = settings.RATE_LIMIT_ENABLED
    orig_max = settings.RATE_LIMIT_LOGIN_MAX
    orig_env = settings.ENVIRONMENT
    try:
        settings.RATE_LIMIT_ENABLED = True
        settings.RATE_LIMIT_LOGIN_MAX = 2
        headers = {"X-Test-Bypass-Rate-Limit": "finreg-test-secret"}
        for _ in range(2):
            client.post("/api/v1/auth/login", json={"email": "x@example.com", "password": "WrongPassword1!"}, headers=headers)
        r3 = client.post("/api/v1/auth/login", json={"email": "x@example.com", "password": "WrongPassword1!"}, headers=headers)
        assert r3.status_code == 429

        # In production, untrusted XFF header cannot bypass testclient rate limit either
        settings.ENVIRONMENT = "production"
        r4 = client.post(
            "/api/v1/auth/login",
            json={"email": "x@example.com", "password": "WrongPassword1!"},
            headers={"X-Forwarded-For": "203.0.113.99"},
        )
        assert r4.status_code == 429
    finally:
        settings.RATE_LIMIT_ENABLED = orig_enabled
        settings.RATE_LIMIT_LOGIN_MAX = orig_max
        settings.ENVIRONMENT = orig_env
        reset_rate_limits()

    cleaned = sanitize_payload({
        "nested": [{"msg": "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart"}],
        "secret_key": "raw-val",
    })
    assert cleaned["secret_key"] == "[REDACTED]"
    assert "eyJhbGciOiJIUzI1NiJ9" not in cleaned["nested"][0]["msg"]


def test_stage1_concurrent_queries_and_project_delete_isolation(client: TestClient, db: Session):
    """Concurrent RAG queries + project delete leave zero leaked responses or unhandled errors."""
    from concurrent.futures import ThreadPoolExecutor

    builder = _register_and_login(client, "BUILDER", "conc_b")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={
            "project_name": f"Conc Proj {uid}",
            "project_code": f"PRJ-CONC-{uid}",
            "description": "Concurrent isolation",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    with patch(
        "app.services.rag_service.RAGServiceClient.query_rag",
        return_value={
            "request_id": "REQ-C1",
            "status": "INSUFFICIENT_EVIDENCE",
            "grounded": False,
            "answer": None,
            "citations": [],
            "provenance": [],
            "conflicts": [],
            "retrieved_evidence": [],
            "metadata": {"has_gap": True},
        },
    ), patch("app.services.rag_service.RAGServiceClient.purge_tenant_project", return_value={"status": "PROJECT_PURGED"}):
        def _worker(i: int):
            if i == 2:
                return ("DELETE", client.delete(f"/api/v1/projects/{pid}", headers=builder["headers"]).status_code)
            res = client.post(
                "/api/v1/query",
                headers=builder["headers"],
                json={"project_id": pid, "query": "What is bribery act?"},
            )
            return ("QUERY", res.status_code)

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(_worker, range(6)))

    del_codes = [c for kind, c in results if kind == "DELETE"]
    q_codes = [c for kind, c in results if kind == "QUERY"]
    assert del_codes == [200]
    assert all(c in (200, 403, 404, 409) for c in q_codes)

