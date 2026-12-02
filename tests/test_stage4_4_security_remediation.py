"""Stage 4.4 isolated security remediation tests (Phase 1 S-F5, Phase 2 S-F2 & S-F7, Phase 3 S-F4 & S-F1, E2E)."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.advisor import AdvisorInvitation
from app.models.project import ProjectMember
from tests.test_uat_backend_packages import _register_and_login


def test_sf5_registration_with_pending_invite_does_not_auto_activate_membership(
    client: TestClient,
    db: Session,
):
    """Registering as ADVISOR with an existing PENDING invite must NOT grant ProjectMember before explicit accept."""
    builder = _register_and_login(client, "BUILDER", "sf5_bld")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={
            "project_name": f"SF5 Gate Proj {uid}",
            "project_code": f"PRJ-SF5-{uid}",
            "description": "Verify pending invite does not auto-grant membership on registration",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    pending_email = f"sf5_adv_{uuid.uuid4().hex[:8]}@advisory.example"
    inv_resp = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations",
        headers=builder["headers"],
        json={"advisor_email": pending_email, "access_level": "LEGAL", "expiry_days": 7},
    )
    assert inv_resp.status_code == 201, inv_resp.text
    inv_id = inv_resp.json()["invitation_id"]

    # Invited user registers BEFORE accepting invitation
    reg_resp = client.post(
        "/api/v1/auth/register",
        json={
            "email": pending_email,
            "password": "StrongPassword123!",
            "full_name": "Invited Advisor Pending",
            "role": "ADVISOR",
            "organization": "Pending Legal LLP",
        },
    )
    assert reg_resp.status_code == 201, reg_resp.text
    adv_uid = reg_resp.json()["user_id"]
    adv_headers = {"Authorization": f"Bearer {reg_resp.json()['access_token']}"}

    # Zero ProjectMember rows and 403 on project endpoints until explicit accept
    db.expire_all()
    assert (
        db.query(ProjectMember)
        .filter(ProjectMember.project_id == pid, ProjectMember.user_id == adv_uid)
        .count()
        == 0
    )
    assert client.get(f"/api/v1/projects/{pid}", headers=adv_headers).status_code == 403
    assert client.get("/api/v1/projects", headers=adv_headers).json() == []

    # Invitation appears in advisor inbox with PENDING status
    inbox = client.get("/api/v1/advisors/me/invitations", headers=adv_headers)
    assert inbox.status_code == 200
    assert any(i["invitation_id"] == inv_id and i["status"] == "PENDING" for i in inbox.json())

    # Unrelated user cannot accept someone else's invitation -> 403
    wrong_adv = _register_and_login(client, "ADVISOR", "sf5_wrong")
    assert (
        client.post(f"/api/v1/advisors/me/invitations/{inv_id}/accept", headers=wrong_adv["headers"]).status_code
        == 403
    )

    # Wrong project path cannot accept invitation -> 404
    other_proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={"project_name": f"SF5 Other {uid}", "project_code": f"PRJ-SF5O-{uid}", "description": "Other"},
    ).json()
    assert (
        client.post(
            f"/api/v1/projects/{other_proj['project_id']}/advisor-invitations/{inv_id}/accept",
            headers=adv_headers,
        ).status_code
        == 404
    )

    # Valid explicit acceptance grants exactly one ACTIVE ProjectMember with intended role LEGAL
    acc = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations/{inv_id}/accept",
        headers=adv_headers,
    )
    assert acc.status_code == 200, acc.text
    assert acc.json()["invitation_status"] == "ACCEPTED"

    # Repeat idempotent accept must not create duplicate active memberships
    acc_repeat = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations/{inv_id}/accept",
        headers=adv_headers,
    )
    assert acc_repeat.status_code == 200
    db.expire_all()
    mems = (
        db.query(ProjectMember)
        .filter(ProjectMember.project_id == pid, ProjectMember.user_id == adv_uid)
        .all()
    )
    assert len(mems) == 1
    assert mems[0].member_status == "ACTIVE"
    assert mems[0].service_role == "LEGAL"
    assert client.get(f"/api/v1/projects/{pid}", headers=adv_headers).status_code == 200


def test_sf5_expired_and_revoked_invitations_cannot_grant_membership(
    client: TestClient,
    db: Session,
):
    builder = _register_and_login(client, "BUILDER", "sf5_exp_bld")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={"project_name": f"SF5 Exp {uid}", "project_code": f"PRJ-SF5E-{uid}", "description": "Expiry test"},
    ).json()
    pid = proj["project_id"]

    exp_email = f"sf5_exp_{uuid.uuid4().hex[:8]}@advisory.example"
    inv_exp = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations",
        headers=builder["headers"],
        json={"advisor_email": exp_email, "access_level": "REGULATORY", "expiry_days": 7},
    ).json()
    inv_exp_id = inv_exp["invitation_id"]

    # Backdate expiry BEFORE registration
    rec = db.query(AdvisorInvitation).filter(AdvisorInvitation.invitation_id == inv_exp_id).first()
    rec.expires_at = datetime.now(timezone.utc) - timedelta(hours=2)
    db.commit()

    reg_exp = client.post(
        "/api/v1/auth/register",
        json={
            "email": exp_email,
            "password": "StrongPassword123!",
            "full_name": "Expired Invitee",
            "role": "ADVISOR",
        },
    )
    assert reg_exp.status_code == 201
    exp_uid = reg_exp.json()["user_id"]
    exp_headers = {"Authorization": f"Bearer {reg_exp.json()['access_token']}"}

    # Neither registration nor explicit accept grants membership for expired invite
    assert (
        db.query(ProjectMember)
        .filter(ProjectMember.project_id == pid, ProjectMember.user_id == exp_uid)
        .count()
        == 0
    )
    acc_exp = client.post(f"/api/v1/advisors/me/invitations/{inv_exp_id}/accept", headers=exp_headers)
    assert acc_exp.status_code == 409
    assert "expired" in acc_exp.json()["detail"].lower()
    db.expire_all()
    assert (
        db.query(ProjectMember)
        .filter(ProjectMember.project_id == pid, ProjectMember.user_id == exp_uid)
        .count()
        == 0
    )

    # Revoked invitation also rejects acceptance cleanly with zero membership creation
    rev_email = f"sf5_rev_{uuid.uuid4().hex[:8]}@advisory.example"
    inv_rev = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations",
        headers=builder["headers"],
        json={"advisor_email": rev_email, "access_level": "TECH", "expiry_days": 7},
    ).json()
    inv_rev_id = inv_rev["invitation_id"]
    assert (
        client.post(
            f"/api/v1/projects/{pid}/advisor-invitations/{inv_rev_id}/revoke",
            headers=builder["headers"],
        ).status_code
        == 200
    )

    reg_rev = client.post(
        "/api/v1/auth/register",
        json={
            "email": rev_email,
            "password": "StrongPassword123!",
            "full_name": "Revoked Invitee",
            "role": "ADVISOR",
        },
    )
    assert reg_rev.status_code == 201
    rev_uid = reg_rev.json()["user_id"]
    rev_headers = {"Authorization": f"Bearer {reg_rev.json()['access_token']}"}
    acc_rev = client.post(f"/api/v1/advisors/me/invitations/{inv_rev_id}/accept", headers=rev_headers)
    assert acc_rev.status_code == 409
    assert (
        db.query(ProjectMember)
        .filter(ProjectMember.project_id == pid, ProjectMember.user_id == rev_uid)
        .count()
        == 0
    )


# ==============================================================================
# Phase 2: S-F2 DEF-27 Governance, Tri-State Approval, Unique Dedup & Endpoint Alignment
# ==============================================================================

def test_sf2_unkeyed_and_mixed_evidence_governance_rules():
    """Verify non-collapsing unique evidence, tri-state preservation, and exact aggregate approval_state."""
    from app.services.rag_service import (
        AGGREGATE_MIXED,
        AGGREGATE_NO_EVIDENCE,
        APPROVAL_EXPLICIT_APPROVED,
        APPROVAL_EXPLICIT_UNAPPROVED,
        APPROVAL_METADATA_OMITTED,
        evaluate_def27_governance,
        format_rag_response_for_frontend,
    )

    # 1. No evidence -> NO_EVIDENCE, requires_human_review=True
    gov_empty = evaluate_def27_governance({"status": "GROUNDED", "grounded": True, "retrieved_evidence": []})
    assert gov_empty["approval_state"] == AGGREGATE_NO_EVIDENCE
    assert gov_empty["unique_evidence_count"] == 0
    assert gov_empty["requires_human_review"] is True

    # 2. Unkeyed evidence (missing all IDs) must NOT collapse into shared (None, None) key
    gov_unkeyed = evaluate_def27_governance({
        "status": "GROUNDED",
        "grounded": True,
        "retrieved_evidence": [
            {"text": "Excerpt Alpha", "is_approved_for_rag": True},
            {"text": "Excerpt Alpha", "is_approved_for_rag": False},
            {},
        ],
    })
    assert gov_unkeyed["unique_evidence_count"] == 3
    assert gov_unkeyed["approved_evidence_count"] == 1
    assert gov_unkeyed["unapproved_evidence_count"] == 1
    assert gov_unkeyed["omitted_approval_evidence_count"] == 1
    assert gov_unkeyed["approval_state"] == AGGREGATE_MIXED
    assert gov_unkeyed["requires_human_review"] is True

    # 3. Same chunk_id across retrieved_evidence, citations, and provenance deduplicates to 1 unit (NOT 3)
    gov_dedup = evaluate_def27_governance({
        "status": "GROUNDED",
        "grounded": True,
        "gap": None,
        "conflicts": [],
        "retrieved_evidence": [{"chunk_id": "CHK-1", "is_approved_for_rag": True}],
        "citations": [{"chunk_id": "CHK-1", "source_id": "S-1", "is_approved_for_rag": True}],
        "provenance": [{"chunk_id": "CHK-1", "record_id": "R-1", "validation_status": "APPROVED"}],
    })
    assert gov_dedup["unique_evidence_count"] == 1
    assert gov_dedup["approved_evidence_count"] == 1
    assert gov_dedup["approval_state"] == APPROVAL_EXPLICIT_APPROVED
    assert gov_dedup["requires_human_review"] is False

    # 4. Duplicate representation conflict uses conservative precedence: EXPLICIT_UNAPPROVED > METADATA_OMITTED > EXPLICIT_APPROVED
    gov_conflict_rep = evaluate_def27_governance({
        "status": "GROUNDED",
        "grounded": True,
        "retrieved_evidence": [{"chunk_id": "CHK-X", "is_approved_for_rag": True}],
        "citations": [{"chunk_id": "CHK-X", "source_id": "SX", "is_approved_for_rag": False}],
    })
    assert gov_conflict_rep["unique_evidence_count"] == 1
    assert gov_conflict_rep["unapproved_evidence_count"] == 1
    assert gov_conflict_rep["approval_state"] == APPROVAL_EXPLICIT_UNAPPROVED
    assert gov_conflict_rep["requires_human_review"] is True

    # 5. METADATA_OMITTED with grounded=True and has_gap=False MUST fail closed and never coerce missing flag to False
    omitted_payload = {
        "status": "GROUNDED",
        "grounded": True,
        "answer": "Grounded prose without approval flags.",
        "gap": None,
        "conflicts": [],
        "retrieved_evidence": [{"chunk_id": "CHK-OMIT", "text": "Text", "source_id": "UK-01", "section_article": "S.1"}],
        "citations": [{"chunk_id": "CHK-OMIT", "source_id": "UK-01", "title": "Bribery Act", "regulator": "UK Parliament", "section_article": "S.1"}],
        "provenance": [{"chunk_id": "CHK-OMIT", "record_id": "R-OMIT", "source_id": "UK-01", "section_article": "S.1"}],
    }
    formatted_omitted = format_rag_response_for_frontend(omitted_payload, query_text="test omitted")
    assert formatted_omitted["metadata"]["approval_state"] == APPROVAL_METADATA_OMITTED
    assert formatted_omitted["metadata"]["requires_human_review"] is True
    assert formatted_omitted["metadata"]["approved_evidence_count"] == 0
    assert formatted_omitted["metadata"]["has_candidate_evidence"] is False
    assert "is_approved_for_rag" not in formatted_omitted["citations"][0]
    assert formatted_omitted["citations"][0]["approval_state"] == APPROVAL_METADATA_OMITTED
    assert formatted_omitted["findings"][0]["humanReview"] == "Pending verification (approval metadata omitted)"
    assert "Verified" not in formatted_omitted["findings"][0]["humanReview"]

    # 6. Mixed combinations (A+U, A+O, U+O, A+U+O) preserve per-item state while exposing MIXED aggregate
    mixed_payload = {
        "status": "GROUNDED",
        "grounded": True,
        "retrieved_evidence": [
            {"chunk_id": "C-APP", "text": "Approved text", "is_approved_for_rag": True, "validation_status": "APPROVED"},
            {"chunk_id": "C-UNAPP", "text": "Candidate text", "is_approved_for_rag": False, "validation_status": "Candidate - Awaiting Approval"},
            {"chunk_id": "C-OMIT", "text": "Unknown text"},
        ],
        "citations": [
            {"chunk_id": "C-APP", "source_id": "S1", "title": "Approved Doc", "regulator": "FCA", "is_approved_for_rag": True},
            {"chunk_id": "C-UNAPP", "source_id": "S2", "title": "Candidate Doc", "regulator": "FCA", "is_approved_for_rag": False},
            {"chunk_id": "C-OMIT", "source_id": "S3", "title": "Unknown Doc", "regulator": "FCA"},
        ],
        "provenance": [],
    }
    fmt_mixed = format_rag_response_for_frontend(mixed_payload, query_text="mixed check")
    assert fmt_mixed["metadata"]["approval_state"] == AGGREGATE_MIXED
    assert fmt_mixed["metadata"]["unique_evidence_count"] == 3
    assert fmt_mixed["metadata"]["approved_evidence_count"] == 1
    assert fmt_mixed["metadata"]["unapproved_evidence_count"] == 1
    assert fmt_mixed["metadata"]["omitted_approval_evidence_count"] == 1
    assert fmt_mixed["metadata"]["requires_human_review"] is True
    assert fmt_mixed["retrieved_evidence"][0]["is_approved_for_rag"] is True
    assert fmt_mixed["retrieved_evidence"][1]["is_approved_for_rag"] is False
    assert "is_approved_for_rag" not in fmt_mixed["retrieved_evidence"][2]
    assert fmt_mixed["findings"][0]["humanReview"] == "Needs human review"
    assert fmt_mixed["findings"][2]["humanReview"] == "Pending verification (approval metadata omitted)"


def test_sf2_endpoint_alignment_compare_retrieve_and_dedup(
    client: TestClient,
    db: Session,
):
    """Verify DEF-27 alignment across /query, /rag/analyze, /rag/compare, /compare, and /ai/retrieve."""
    from concurrent.futures import ThreadPoolExecutor
    from unittest.mock import patch
    from app.models.ai import AIAnalysis, ConflictGap
    from app.models.project import Project

    builder = _register_and_login(client, "BUILDER", "sf2_bld")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={
            "project_name": f"SF2 Gov {uid}",
            "project_code": f"PRJ-SF2-{uid}",
            "description": "DEF-27 verification",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    omitted_rag = {
        "request_id": "req-sf2-omit",
        "status": "GROUNDED",
        "grounded": True,
        "answer": "Raw grounded answer without explicit approval flag.",
        "gap": None,
        "citations": [{"chunk_id": "C-OMIT-1", "source_id": "S-1", "title": "MLR 2017", "regulator": "FCA", "section_article": "Reg 28"}],
        "provenance": [{"chunk_id": "C-OMIT-1", "record_id": "R-1", "source_id": "S-1", "section_article": "Reg 28"}],
        "conflicts": [],
        "retrieved_evidence": [{"chunk_id": "C-OMIT-1", "text": "CDD procedures", "section_article": "Reg 28"}],
        "metadata": {},
    }

    before_ai = db.query(AIAnalysis).filter(AIAnalysis.project_id == pid).count()
    before_gap = db.query(ConflictGap).filter(ConflictGap.project_id == pid).count()

    # 1. /rag/analyze enforces DEF-27 fail-closed governance without creating AIAnalysis/ConflictGap rows
    with patch("app.services.rag_service.RAGServiceClient.query_rag", return_value=omitted_rag):
        r_ana = client.post(
            "/api/v1/rag/analyze",
            headers=builder["headers"],
            json={"projectId": pid, "query": "Check CDD omitted metadata governance"},
        )
    assert r_ana.status_code == 200, r_ana.text
    ana_data = r_ana.json()
    assert ana_data["metadata"]["requires_human_review"] is True
    assert ana_data["metadata"]["approval_state"] == "METADATA_OMITTED"
    assert ana_data["human_verification_required"] is True
    assert ana_data["findings"][0]["humanReview"] == "Pending verification (approval metadata omitted)"
    assert db.query(AIAnalysis).filter(AIAnalysis.project_id == pid).count() == before_ai
    assert db.query(ConflictGap).filter(ConflictGap.project_id == pid).count() == before_gap

    # 2. /rag/compare forces decision=None, human_review_required=True, and writes zero DB tasks
    fake_comp = {
        "comparison_id": "CMP-SF2",
        "status": "GROUNDED",
        "grounded": True,
        "advisor_1": {"advice_id": "A1", "advisor_name": "Adv One", "advice_text": "Pos 1"},
        "advisor_2": {"advice_id": "A2", "advisor_name": "Adv Two", "advice_text": "Pos 2"},
        "differences": [{"difference_type": "TIMING", "advisor_1_position": "Pre", "advisor_2_position": "During", "is_contradiction": False, "summary": "Diff"}],
        "relationships": [],
        "supporting_evidence": [],
        "citations": [],
        "provenance": [],
        "evidence_gaps": [],
        "human_review_required": False,
        "decision": "SHOULD_BE_STRIPPED",
        "disclaimer": "Non-adjudicative comparison.",
        "metadata": {"requires_human_review": False},
    }
    with patch("app.services.rag_service.RAGServiceClient.compare_advice", return_value=fake_comp):
        r_cmp = client.post(
            "/api/v1/rag/compare",
            headers=builder["headers"],
            json={
                "project_id": pid,
                "advisor_1": {"advice_id": "A1", "advisor_name": "Adv One", "advice_text": "Pos 1"},
                "advisor_2": {"advice_id": "A2", "advisor_name": "Adv Two", "advice_text": "Pos 2"},
            },
        )
    assert r_cmp.status_code == 200, r_cmp.text
    cmp_data = r_cmp.json()
    assert cmp_data["decision"] is None
    assert cmp_data["human_review_required"] is True
    assert cmp_data["metadata"]["requires_human_review"] is True
    assert db.query(AIAnalysis).filter(AIAnalysis.project_id == pid).count() == before_ai

    # 2b. /compare sets human_verification_required=True alongside decision=None; /rag/analyze blocks revoked advisor advice
    from datetime import timedelta
    from app.models.advice import Advice
    from app.models.advisor import AdvisorProfile
    from app.models.identity import User, Role
    from app.models.project import ProjectMember
    from app.core.security import get_password_hash

    adv_role = db.query(Role).filter(Role.role_name == "ADVISOR").first()
    rev_email = f"rev_ana_{uuid.uuid4().hex[:6]}@example.com"
    rev_user = User(
        role_id=adv_role.role_id,
        full_name="Revoked Analyze Advisor",
        email=rev_email,
        password_hash=get_password_hash("Password123!"),
        is_active=True,
    )
    ok_email = f"ok_ana_{uuid.uuid4().hex[:6]}@example.com"
    ok_user = User(
        role_id=adv_role.role_id,
        full_name="Active Analyze Advisor",
        email=ok_email,
        password_hash=get_password_hash("Password123!"),
        is_active=True,
    )
    db.add_all([rev_user, ok_user])
    db.flush()
    rev_prof = AdvisorProfile(user_id=rev_user.user_id, organization_name="Rev Org", professional_title="Adv", specialization="AML", bio="Rev")
    ok_prof = AdvisorProfile(user_id=ok_user.user_id, organization_name="OK Org", professional_title="Adv", specialization="AML", bio="OK")
    db.add_all([rev_prof, ok_prof])
    db.flush()
    db.add_all([
        ProjectMember(project_id=pid, user_id=rev_user.user_id, service_role="LEGAL", service_scope="ADVICE", member_status="REVOKED"),
        ProjectMember(project_id=pid, user_id=ok_user.user_id, service_role="LEGAL", service_scope="ADVICE", member_status="ACTIVE"),
    ])
    adv_rev = Advice(
        project_id=pid,
        advisor_profile_id=rev_prof.advisor_profile_id,
        title="Revoked Adv",
        advice_text="Legacy advice",
        recommendation="Do not rely",
        assumptions="Test",
        advice_status="SUBMITTED",
    )
    adv_ok = Advice(
        project_id=pid,
        advisor_profile_id=ok_prof.advisor_profile_id,
        title="OK Adv",
        advice_text="Active advice",
        recommendation="Comply with AML",
        assumptions="Test",
        advice_status="SUBMITTED",
    )
    db.add_all([adv_rev, adv_ok])
    db.commit()

    r_ana_rev = client.post(
        "/api/v1/rag/analyze",
        headers=builder["headers"],
        json={
            "projectId": pid,
            "query": "Compare advisor positions",
            "advisor_advice_ids": [f"ADV-{adv_ok.advice_id}", f"ADV-{adv_rev.advice_id}"],
        },
    )
    assert r_ana_rev.status_code == 403

    with patch("app.services.rag_service.RAGServiceClient.compare_advice", return_value=fake_comp):
        r_cmp2 = client.post(
            "/api/v1/compare",
            headers=builder["headers"],
            json={
                "project_id": pid,
                "advisor_1": {"advice_id": "A1", "advisor_name": "Adv One", "advice_text": "Pos 1"},
                "advisor_2": {"advice_id": "A2", "advisor_name": "Adv Two", "advice_text": "Pos 2"},
            },
        )
    assert r_cmp2.status_code == 200
    assert r_cmp2.json()["decision"] is None
    assert r_cmp2.json()["human_review_required"] is True
    assert r_cmp2.json()["human_verification_required"] is True

    # 3. /query deduplicates identical long queries and does NOT collide on shared 40-char prefix
    prefix40 = "Shared compliance query prefix over 40 chars "
    q1 = f"{prefix40}topic alpha obligation"
    q2 = f"{prefix40}topic beta exemption"

    with patch("app.services.rag_service.RAGServiceClient.query_rag", return_value=omitted_rag):
        def _hit_q1(_i):
            return client.post("/api/v1/query", headers=builder["headers"], json={"project_id": pid, "query": q1}).status_code

        with ThreadPoolExecutor(max_workers=4) as pool:
            statuses = list(pool.map(_hit_q1, range(4)))
        assert all(s == 200 for s in statuses)

        r_q2 = client.post("/api/v1/query", headers=builder["headers"], json={"project_id": pid, "query": q2})
        assert r_q2.status_code == 200

    db.expire_all()
    assert db.query(ConflictGap).filter(ConflictGap.project_id == pid).count() == before_gap + 2
    assert db.query(AIAnalysis).filter(AIAnalysis.project_id == pid).count() == before_ai + 2

    # 4. /projects/{id}/ai/retrieve works when active, and rejects DISABLED/ARCHIVED with 403
    r_ret_ok = client.post(
        f"/api/v1/projects/{pid}/ai/retrieve",
        headers=builder["headers"],
        json={"query": "Customer due diligence procedures MLR 2017", "top_k": 3},
    )
    assert r_ret_ok.status_code == 200
    assert r_ret_ok.json()["status"] == "GROUNDED_EVIDENCE_FOUND"

    proj_row = db.query(Project).filter(Project.project_id == pid).first()
    proj_row.status = "DISABLED"
    db.commit()
    r_ret_dis = client.post(
        f"/api/v1/projects/{pid}/ai/retrieve",
        headers=builder["headers"],
        json={"query": "Customer due diligence procedures MLR 2017", "top_k": 3},
    )
    assert r_ret_dis.status_code == 403

    proj_row.status = "ARCHIVED"
    db.commit()
    r_ret_arc = client.post(
        f"/api/v1/projects/{pid}/ai/retrieve",
        headers=builder["headers"],
        json={"query": "Customer due diligence procedures MLR 2017", "top_k": 3},
    )
    assert r_ret_arc.status_code == 403


# ==============================================================================
# Phase 3: S-F4 Lifecycle Locking & Concurrency Races + S-F1 Safe Reconciliation
# ==============================================================================

def test_sf4_pg_session_lock_lifetime_reentrancy_and_pool_safety():
    """Verify PG session-scoped lock pins AUTOCOMMIT conn across commits and invalidates on unlock error."""
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    import pytest
    from app.security.rag_lock_manager import project_coordination_lock

    executed = []
    mock_conn = MagicMock()
    mock_conn.execution_options.return_value = mock_conn

    def _exec(stmt, params=None):
        sql_txt = str(stmt)
        executed.append((sql_txt, params))
        res = MagicMock()
        res.scalar.return_value = True
        return res

    mock_conn.execute.side_effect = _exec
    mock_bind = MagicMock()
    mock_bind.dialect = SimpleNamespace(name="postgresql")
    mock_bind.connect.return_value = mock_conn

    mock_db = MagicMock()
    mock_db.get_bind.return_value = mock_bind

    # 1. Outer session lock holds across simulated intermediate commits and inner re-entry
    with project_coordination_lock(mock_db, 42, session_scoped=True):
        mock_db.commit()  # Simulated Phase 1 commit
        assert len([s for s, _ in executed if "pg_advisory_lock" in s]) == 1
        assert len([s for s, _ in executed if "pg_advisory_unlock" in s]) == 0
        with project_coordination_lock(mock_db, 42, session_scoped=True):
            mock_db.commit()
        # Inner exit must NOT unlock early
        assert len([s for s, _ in executed if "pg_advisory_unlock" in s]) == 0
    assert len([s for s, _ in executed if "pg_advisory_unlock" in s]) == 1
    mock_conn.close.assert_called_once()
    mock_conn.invalidate.assert_not_called()

    # 2. Failed pg_advisory_unlock invalidates connection instead of returning locked conn to pool
    bad_conn = MagicMock()
    bad_conn.execution_options.return_value = bad_conn

    def _exec_fail_unlock(stmt, params=None):
        if "pg_advisory_unlock" in str(stmt):
            raise RuntimeError("socket dropped during unlock")
        return MagicMock()

    bad_conn.execute.side_effect = _exec_fail_unlock
    mock_bind.connect.return_value = bad_conn

    with pytest.raises(RuntimeError, match="body boom"):
        with project_coordination_lock(mock_db, 43, session_scoped=True):
            raise RuntimeError("body boom")
    bad_conn.invalidate.assert_called_once()
    bad_conn.close.assert_called_once()

    # 3. Transaction-scoped default issues pg_advisory_xact_lock
    mock_db.execute.reset_mock()
    with project_coordination_lock(mock_db, 44, session_scoped=False):
        pass
    assert "pg_advisory_xact_lock" in str(mock_db.execute.call_args[0][0])


def test_sf4_concurrent_upload_reindex_delete_and_project_delete_races(
    client: TestClient,
    db: Session,
    tmp_path,
    monkeypatch,
):
    """Exercise S-F4 race scenarios with deterministic barrier synchronization."""
    from concurrent.futures import ThreadPoolExecutor
    import threading
    from unittest.mock import patch
    from app.models.attachment import ProjectAttachment
    from app.models.audit import AuditEvent
    from app.models.identity import User
    from app.models.project import Project
    from app.services.tenant_ingestion_service import ingest_project_attachment
    from tests.test_stage4_rag_ingestion_pipeline import _InMemoryAiGateway, _build_pdf_bytes

    upload_dir = tmp_path / "sf4_uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("FINREG_UPLOAD_DIR", str(upload_dir))

    gw = _InMemoryAiGateway()

    def _bind_gw():
        return (
            patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=lambda *a, **kw: gw.stage(**kw)),
            patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)),
            patch("app.services.rag_service.RAGServiceClient.deactivate_tenant_document", side_effect=lambda *a, **kw: gw.deactivate(**kw)),
            patch("app.services.rag_service.RAGServiceClient.revoke_tenant_document", side_effect=lambda *a, **kw: gw.revoke(**kw)),
            patch("app.services.rag_service.RAGServiceClient.purge_tenant_project", side_effect=lambda *a, **kw: {"status": "PROJECT_PURGED"}),
        )

    owner = _register_and_login(client, "BUILDER", "sf4_own")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=owner["headers"],
        json={
            "project_name": f"SF4 Race {uid}",
            "project_code": f"PRJ-SF4-{uid}",
            "description": "Concurrency races",
            "jurisdiction": "UK",
            "regulatory_scope": "AML",
        },
    ).json()
    pid = proj["project_id"]

    with patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=lambda *a, **kw: gw.stage(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.deactivate_tenant_document", side_effect=lambda *a, **kw: gw.deactivate(**kw)):

        # Scenario A: Upload PDF cleanly -> duplicate concurrent reindex requests -> single clean chunk set
        pdf_a = _build_pdf_bytes(["SF4 Clause Alpha for concurrent reindex check."])
        up = client.post(
            f"/api/v1/projects/{pid}/attachments",
            headers=owner["headers"],
            files={"file": ("alpha.pdf", pdf_a, "application/pdf")},
        )
        assert up.status_code == 201, up.text
        aid = up.json()["attachment_id"]
        assert up.json()["activation_state"] == "ACTIVE"

        with ThreadPoolExecutor(max_workers=2) as pool:
            r_codes = list(
                pool.map(
                    lambda _: client.post(f"/api/v1/projects/{pid}/attachments/{aid}/reindex", headers=owner["headers"]).status_code,
                    range(2),
                )
            )
        assert r_codes == [200, 200]
        assert len(gw.vectors[(str(pid), str(aid))]) == 1

    # Scenario B: Reindex vs Attachment Deletion (delete enters lock first, commits Phase 1 tombstone, pauses)
    in_delete = threading.Event()
    release_delete = threading.Event()
    orig_revoke = gw.revoke

    def _blocking_revoke(**kwargs):
        in_delete.set()
        release_delete.wait(timeout=5)
        return orig_revoke(**kwargs)

    with patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=lambda *a, **kw: gw.stage(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.revoke_tenant_document", side_effect=_blocking_revoke):
        stage_count_before = len(gw.stage_calls)
        with ThreadPoolExecutor(max_workers=2) as pool:
            fut_del = pool.submit(client.delete, f"/api/v1/projects/{pid}/attachments/{aid}", headers=owner["headers"])
            assert in_delete.wait(timeout=5)
            fut_reidx = pool.submit(client.post, f"/api/v1/projects/{pid}/attachments/{aid}/reindex", headers=owner["headers"])
            # Release delete after brief delay so reindex queues on project lock
            release_delete.set()
            del_res = fut_del.result(timeout=10)
            reidx_res = fut_reidx.result(timeout=10)

    assert del_res.status_code == 204
    assert reidx_res.status_code == 404
    assert len(gw.stage_calls) == stage_count_before
    assert (str(pid), str(aid)) not in gw.vectors
    events = [
        e.event_type
        for e in db.query(AuditEvent)
        .filter(AuditEvent.project_id == pid, AuditEvent.entity_id == aid)
        .order_by(AuditEvent.audit_event_id.asc())
        .all()
    ]
    assert events[-1] == "PROJECT_ATTACHMENT_REMOVED"

    # Scenario C: Project deactivation before locked ingestion fails 403 and logs ZERO RAG_DOC_STAGING
    pdf_b = _build_pdf_bytes(["SF4 Deactivation check."])
    with patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=lambda *a, **kw: gw.stage(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)):
        up2 = client.post(
            f"/api/v1/projects/{pid}/attachments",
            headers=owner["headers"],
            files={"file": ("beta.pdf", pdf_b, "application/pdf")},
        )
        assert up2.status_code == 201
        aid2 = up2.json()["attachment_id"]

    # Pause stage during ingestion while delete_attachment tries to run concurrently
    in_stage = threading.Event()
    release_stage = threading.Event()
    orig_stage = gw.stage

    def _blocking_stage(**kwargs):
        in_stage.set()
        release_stage.wait(timeout=5)
        return orig_stage(**kwargs)

    with patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=_blocking_stage), \
         patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.revoke_tenant_document", side_effect=lambda *a, **kw: gw.revoke(**kw)):
        with ThreadPoolExecutor(max_workers=2) as pool:
            fut_reidx2 = pool.submit(client.post, f"/api/v1/projects/{pid}/attachments/{aid2}/reindex", headers=owner["headers"])
            assert in_stage.wait(timeout=5)
            fut_del2 = pool.submit(client.delete, f"/api/v1/projects/{pid}/attachments/{aid2}", headers=owner["headers"])
            release_stage.set()
            r2_res = fut_reidx2.result(timeout=10)
            d2_res = fut_del2.result(timeout=10)

    assert r2_res.status_code == 200
    assert d2_res.status_code == 204
    assert (str(pid), str(aid2)) not in gw.vectors

    # Direct ingest_project_attachment call after project DISABLED must raise 403 before staging
    with patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=lambda *a, **kw: gw.stage(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)):
        up3 = client.post(
            f"/api/v1/projects/{pid}/attachments",
            headers=owner["headers"],
            files={"file": ("gamma.pdf", _build_pdf_bytes(["SF4 Project delete check."]), "application/pdf")},
        )
        assert up3.status_code == 201
        aid3 = up3.json()["attachment_id"]
        att3 = db.query(ProjectAttachment).filter(ProjectAttachment.attachment_id == aid3).first()
        proj_row = db.query(Project).filter(Project.project_id == pid).first()
        proj_row.status = "DISABLED"
        db.commit()
        from app.core.exceptions import ForbiddenError, NotFoundError
        import pytest
        with pytest.raises(ForbiddenError):
            ingest_project_attachment(db, attachment=att3, actor_user_id=owner["user"]["user_id"])
        proj_row.status = "ACTIVE"
        db.commit()

    # Scenario D: Reindex vs Project Deletion + Upload vs Project Deletion
    in_proj_del = threading.Event()
    release_proj_del = threading.Event()

    def _blocking_purge(**kwargs):
        in_proj_del.set()
        release_proj_del.wait(timeout=5)
        return {"status": "PROJECT_PURGED"}

    with patch("app.services.rag_service.RAGServiceClient.purge_tenant_project", side_effect=_blocking_purge):
        with ThreadPoolExecutor(max_workers=3) as pool:
            fut_pdel = pool.submit(client.delete, f"/api/v1/projects/{pid}", headers=owner["headers"])
            assert in_proj_del.wait(timeout=5)
            fut_reidx3 = pool.submit(client.post, f"/api/v1/projects/{pid}/attachments/{aid3}/reindex", headers=owner["headers"])
            fut_up4 = pool.submit(
                client.post,
                f"/api/v1/projects/{pid}/attachments",
                headers=owner["headers"],
                files={"file": ("post_del.pdf", _build_pdf_bytes(["Should not upload."]), "application/pdf")},
            )
            release_proj_del.set()
            pdel_res = fut_pdel.result(timeout=10)
            reidx3_res = fut_reidx3.result(timeout=10)
            up4_res = fut_up4.result(timeout=10)

    assert pdel_res.status_code == 200
    assert reidx3_res.status_code in (403, 404)
    assert up4_res.status_code in (403, 404)
    assert db.query(ProjectAttachment).filter(ProjectAttachment.project_id == pid).count() == 0


def test_sf1_safe_reconciliation_idempotency_reactivation_id_reuse_and_lifespan(
    client: TestClient,
    db: Session,
    tmp_path,
    monkeypatch,
):
    """Verify S-F1 idempotent recovery, reactivation protection, ID-reuse blocking, backoff & lifespan wiring."""
    from unittest.mock import MagicMock, patch
    import httpx
    from app.core.config import settings
    from app.main import run_pending_rag_reconciliation_cycle
    from app.models.attachment import ProjectAttachment
    from app.models.audit import AuditEvent
    from app.security.rag_gateway_guard import (
        reconcile_pending_rag_revocations,
        record_recovery_pending,
    )
    from app.services.audit_service import log_audit_event
    from tests.test_stage4_rag_ingestion_pipeline import _InMemoryAiGateway, _build_pdf_bytes

    upload_dir = tmp_path / "sf1_uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("FINREG_UPLOAD_DIR", str(upload_dir))

    gw = _InMemoryAiGateway()
    owner = _register_and_login(client, "BUILDER", "sf1_own")
    uid = uuid.uuid4().hex[:6].upper()
    proj = client.post(
        "/api/v1/projects",
        headers=owner["headers"],
        json={
            "project_name": f"SF1 Reconcile {uid}",
            "project_code": f"PRJ-SF1-{uid}",
            "description": "Reconciler verification",
        },
    ).json()
    pid = proj["project_id"]

    # 1. DEACTIVATE_DOC_VECTORS superseded by later RAG_DOC_ACTIVATED -> active chunks MUST stay untouched!
    with patch("app.services.rag_service.RAGServiceClient.stage_tenant_document", side_effect=lambda *a, **kw: gw.stage(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.activate_tenant_document", side_effect=lambda *a, **kw: gw.activate(**kw)), \
         patch("app.services.rag_service.RAGServiceClient.deactivate_tenant_document", side_effect=lambda *a, **kw: gw.deactivate(**kw)):
        gw.fail_activate_once = True
        gw.fail_deactivate_once = True
        up = client.post(
            f"/api/v1/projects/{pid}/attachments",
            headers=owner["headers"],
            files={"file": ("reactivate.pdf", _build_pdf_bytes(["Reactivated doc must survive old failure."]), "application/pdf")},
        )
        assert up.status_code == 201
        aid = up.json()["attachment_id"]
        assert up.json()["activation_state"] == "RECOVERY_PENDING"

        # Now user manually reindexes BEFORE reconciler runs -> succeeds ACTIVE!
        reidx = client.post(f"/api/v1/projects/{pid}/attachments/{aid}/reindex", headers=owner["headers"])
        assert reidx.status_code == 200
        assert reidx.json()["activation_state"] == "ACTIVE"

    mock_client = MagicMock()
    s_sup = reconcile_pending_rag_revocations(db, mock_client)
    assert s_sup["superseded"] >= 1
    assert s_sup["reconciled"] == 0
    mock_client.deactivate_tenant_document.assert_not_called()
    assert gw.vectors[(str(pid), str(aid))][0]["activation_state"] == "ACTIVE"

    # Second run must be completely idempotent (0 calls, 0 extra resolved rows)
    resolved_count = db.query(AuditEvent).filter(AuditEvent.event_type == "RAG_RECOVERY_RESOLVED").count()
    s_idem = reconcile_pending_rag_revocations(db, mock_client)
    assert s_idem == {"reconciled": 0, "failed": 0, "superseded": 0, "blocked_mismatch": 0}
    assert db.query(AuditEvent).filter(AuditEvent.event_type == "RAG_RECOVERY_RESOLVED").count() == resolved_count

    # 2. Live attachment / ID-reuse protection blocks destructive DELETE_DOC_VECTORS and DELETE_PROJECT_VECTORS
    stale_doc_pending_id = record_recovery_pending(
        db,
        project_id_for_audit=pid,
        entity_type="ATTACHMENT",
        entity_id=aid,
        actor_user_id=owner["user"]["user_id"],
        action="DELETE_DOC_VECTORS",
        project_id_ref=pid,
        fence_epoch=999999,
        error_reason="Simulated stale or ID-reused deletion event",
    )
    stale_proj_pending_id = record_recovery_pending(
        db,
        project_id_for_audit=pid,
        entity_type="PROJECT",
        entity_id=pid,
        actor_user_id=owner["user"]["user_id"],
        action="DELETE_PROJECT_VECTORS",
        project_id_ref=pid,
        fence_epoch=999999,
        error_reason="Simulated stale project purge event against live project",
    )
    db.commit()

    guard_client = MagicMock()
    s_block = reconcile_pending_rag_revocations(db, guard_client)
    assert s_block["blocked_mismatch"] == 2
    guard_client.revoke_tenant_document.assert_not_called()
    guard_client.purge_tenant_project.assert_not_called()
    doc_res_ev = (
        db.query(AuditEvent)
        .filter(AuditEvent.event_type == "RAG_RECOVERY_RESOLVED")
        .order_by(AuditEvent.audit_event_id.desc())
        .all()
    )
    res_map = {e.new_values.get("pending_audit_event_id"): e.new_values for e in doc_res_ev if isinstance(e.new_values, dict)}
    assert res_map[stale_doc_pending_id]["resolution_status"] == "BLOCKED_LIVE_ENTITY_MISMATCH"
    assert res_map[stale_proj_pending_id]["resolution_status"] == "BLOCKED_LIVE_ENTITY_MISMATCH"

    # 3. Genuine project delete during :8001 outage -> outage retry -> dynamic SessionLocal lifespan cycle reconciles!
    with patch("app.services.rag_service.RAGServiceClient.purge_tenant_project", side_effect=httpx.ConnectError("down")):
        pdel = client.delete(f"/api/v1/projects/{pid}", headers=owner["headers"])
    assert pdel.status_code == 200

    # First reconciler attempt hits :8001 outage -> failed == 1, leaves pending intact
    with patch("app.services.rag_service.RAGServiceClient.purge_tenant_project", side_effect=httpx.ConnectError("still down")):
        s_fail = run_pending_rag_reconciliation_cycle()
    assert s_fail["failed"] >= 1
    assert s_fail["reconciled"] == 0

    # Once :8001 recovers, dynamic SessionLocal cycle completes purge and skips on repeat
    purged_pids = []
    with patch(
        "app.services.rag_service.RAGServiceClient.purge_tenant_project",
        side_effect=lambda **kw: purged_pids.append(kw["project_id"]) or {"status": "PROJECT_PURGED"},
    ):
        s_ok = run_pending_rag_reconciliation_cycle()
        s_again = run_pending_rag_reconciliation_cycle()
    assert pid in purged_pids
    assert s_ok["reconciled"] >= 1 and s_ok["failed"] == 0
    assert s_again == {"reconciled": 0, "failed": 0, "superseded": 0, "blocked_mismatch": 0}
    assert settings.ENVIRONMENT.lower() == "test"


# ==============================================================================
# S-F7: Legacy Project Alias Compatibility Verification (No Alias Deprecation Changes)
# ==============================================================================

def test_sf7_legacy_alias_compatibility_and_strict_rag_boundary(
    client: TestClient,
    db: Session,
    builder_auth_headers: dict,
    outsider_auth_headers: dict,
):
    """Verify seeded PRJ-001/PRJ-1 project resolution compatibility while strict RAG stays non-aliasing."""
    from app.models.project import Project
    from app.security.rag_gateway_guard import _resolve_project_strict

    # Seeded Project 1 (PRJ-ABC-001): builder (jun@finregtech.io) is active member
    r_exact = client.get("/api/v1/projects/PRJ-ABC-001", headers=builder_auth_headers)
    assert r_exact.status_code == 200
    assert r_exact.json()["project_id"] == 1

    # Preserved legacy alias lookup for authorized Project 1 member (PRJ-1 / unpersisted PRJ-001)
    has_literal_prj001 = db.query(Project).filter(Project.project_code == "PRJ-001").first() is not None
    r_alias_1 = client.get("/api/v1/projects/PRJ-1", headers=builder_auth_headers)
    assert r_alias_1.status_code == 200
    assert r_alias_1.json()["project_id"] == 1
    if not has_literal_prj001:
        r_alias_001 = client.get("/api/v1/projects/PRJ-001", headers=builder_auth_headers)
        assert r_alias_001.status_code == 200
        assert r_alias_001.json()["project_id"] == 1

    # Outsider non-member must still be blocked 403 on legacy aliases
    assert client.get("/api/v1/projects/PRJ-1", headers=outsider_auth_headers).status_code == 403
    assert client.get("/api/v1/projects/PRJ-001", headers=outsider_auth_headers).status_code == 403

    # Strict RAG resolution must NOT alias PRJ-1 or unpersisted PRJ-001 -> Project 1
    assert _resolve_project_strict(db, "PRJ-ABC-001").project_id == 1
    assert _resolve_project_strict(db, "PRJ-1") is None
    if not has_literal_prj001:
        assert _resolve_project_strict(db, "PRJ-001") is None
