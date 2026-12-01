"""Stage 3.4 isolated unit/route tests for persisted advisor comparison remediation.

Uses an in-memory SQLite database with SQLAlchemy schema translation so it NEVER
connects to or mutates persistent PostgreSQL (`FinRegTech ShipYard` / `finregtech_test`)
or persistent ChromaDB stores.
"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone
from typing import Dict
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.rate_limit import reset_rate_limits
from app.db.base import Base
from app.db.session import get_db
from app.main import app as fastapi_app
import app.models  # noqa: F401 - register all ORM tables
from app.models.advice import Advice
from app.models.advisor import AdvisorInvitation, AdvisorProfile
from app.models.identity import Role, User
from app.models.project import Project, ProjectMember
from app.security.authentication import get_current_user


def _build_in_memory_session_factory():
    schemas = {t.schema: None for t in Base.metadata.tables.values() if t.schema}
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        execution_options={"schema_translate_map": schemas},
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(autocommit=False, autoflush=False, bind=engine), engine


def _seed_isolated_compare_world(db: Session) -> Dict[str, object]:
    now = datetime.now(timezone.utc)
    r_builder = Role(role_id=1, role_name="BUILDER", description="Builder", created_at=now)
    r_advisor = Role(role_id=2, role_name="ADVISOR", description="Advisor", created_at=now)
    db.add_all([r_builder, r_advisor])
    db.flush()

    builder_1 = User(
        user_id=10,
        role_id=1,
        full_name="Zendaya Builder",
        email="zendaya@test.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    adv_user_a = User(
        user_id=20,
        role_id=2,
        full_name="Advisor Alpha Real",
        email="alpha@advisory.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    adv_user_b = User(
        user_id=21,
        role_id=2,
        full_name="Advisor Beta Real",
        email="beta@advisory.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    adv_user_revoked_mem = User(
        user_id=22,
        role_id=2,
        full_name="Revoked Member Advisor",
        email="revoked_mem@advisory.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    adv_user_revoked_inv = User(
        user_id=23,
        role_id=2,
        full_name="Revoked Invite Advisor",
        email="revoked_inv@advisory.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    adv_user_unassigned = User(
        user_id=24,
        role_id=2,
        full_name="Unassigned Advisor",
        email="unassigned@advisory.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    adv_user_inactive = User(
        user_id=25,
        role_id=2,
        full_name="Deactivated Advisor",
        email="inactive@advisory.local",
        password_hash="not-used",
        is_active=False,
        created_at=now,
        updated_at=now,
    )
    outsider = User(
        user_id=26,
        role_id=1,
        full_name="Outsider User",
        email="outsider@test.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    db.add_all([
        builder_1,
        adv_user_a,
        adv_user_b,
        adv_user_revoked_mem,
        adv_user_revoked_inv,
        adv_user_unassigned,
        adv_user_inactive,
        outsider,
    ])
    db.flush()

    prof_a = AdvisorProfile(
        advisor_profile_id=30,
        user_id=20,
        organization_name="Alpha Chambers",
        professional_title="Principal Counsel",
        specialization="UK Bribery Act",
        bio="Alpha",
        created_at=now,
        updated_at=now,
    )
    prof_b = AdvisorProfile(
        advisor_profile_id=31,
        user_id=21,
        organization_name="Beta Advisory",
        professional_title="Regulatory Director",
        specialization="AML Systems & Controls",
        bio="Beta",
        created_at=now,
        updated_at=now,
    )
    prof_rev_mem = AdvisorProfile(
        advisor_profile_id=32,
        user_id=22,
        organization_name="Revoked Mem Firm",
        professional_title="Advisor",
        specialization="AML",
        bio="Revoked Member",
        created_at=now,
        updated_at=now,
    )
    prof_rev_inv = AdvisorProfile(
        advisor_profile_id=33,
        user_id=23,
        organization_name="Revoked Inv Firm",
        professional_title="Advisor",
        specialization="AML",
        bio="Revoked Invite",
        created_at=now,
        updated_at=now,
    )
    prof_unassigned = AdvisorProfile(
        advisor_profile_id=34,
        user_id=24,
        organization_name="Unassigned Firm",
        professional_title="Advisor",
        specialization="AML",
        bio="Unassigned",
        created_at=now,
        updated_at=now,
    )
    prof_inactive = AdvisorProfile(
        advisor_profile_id=35,
        user_id=25,
        organization_name="Inactive Firm",
        professional_title="Advisor",
        specialization="AML",
        bio="Inactive",
        created_at=now,
        updated_at=now,
    )
    db.add_all([prof_a, prof_b, prof_rev_mem, prof_rev_inv, prof_unassigned, prof_inactive])
    db.flush()

    p1 = Project(
        project_id=100,
        project_name="Primary Project",
        project_code="PRJ-S34-A",
        status="ACTIVE",
        created_by=10,
        created_at=now,
        updated_at=now,
    )
    p2 = Project(
        project_id=200,
        project_name="Foreign Project",
        project_code="PRJ-S34-B",
        status="ACTIVE",
        created_by=26,
        created_at=now,
        updated_at=now,
    )
    db.add_all([p1, p2])
    db.flush()

    db.add_all([
        ProjectMember(
            project_member_id=1,
            project_id=100,
            user_id=10,
            service_role="OWNER",
            service_scope="PROJECT_CONTROL",
            member_status="ACTIVE",
            joined_at=now,
        ),
        ProjectMember(
            project_member_id=2,
            project_id=100,
            user_id=20,
            service_role="LEGAL",
            service_scope="ADVICE",
            member_status="ACTIVE",
            joined_at=now,
        ),
        ProjectMember(
            project_member_id=3,
            project_id=100,
            user_id=21,
            service_role="REGULATORY",
            service_scope="ADVICE",
            member_status="ACTIVE",
            joined_at=now,
        ),
        ProjectMember(
            project_member_id=4,
            project_id=100,
            user_id=22,
            service_role="LEGAL",
            service_scope="ADVICE",
            member_status="REVOKED",
            joined_at=now,
        ),
        # Edge case: invitation revoked even if ProjectMember row still reads ACTIVE
        ProjectMember(
            project_member_id=5,
            project_id=100,
            user_id=23,
            service_role="REGULATORY",
            service_scope="ADVICE",
            member_status="ACTIVE",
            joined_at=now,
        ),
        # Inactive user still has an ACTIVE ProjectMember row -> must be blocked by User.is_active check
        ProjectMember(
            project_member_id=6,
            project_id=100,
            user_id=25,
            service_role="LEGAL",
            service_scope="ADVICE",
            member_status="ACTIVE",
            joined_at=now,
        ),
        # Project 2 membership for foreign project tests
        ProjectMember(
            project_member_id=7,
            project_id=200,
            user_id=26,
            service_role="OWNER",
            service_scope="PROJECT_CONTROL",
            member_status="ACTIVE",
            joined_at=now,
        ),
        ProjectMember(
            project_member_id=8,
            project_id=200,
            user_id=20,
            service_role="LEGAL",
            service_scope="ADVICE",
            member_status="ACTIVE",
            joined_at=now,
        ),
    ])

    db.add_all([
        AdvisorInvitation(
            invitation_id=1,
            project_id=100,
            invited_by=10,
            advisor_email="alpha@advisory.local",
            access_level="LEGAL",
            invitation_status="ACCEPTED",
            invitation_token="tok-alpha",
            expires_at=now + timedelta(days=7),
            accepted_at=now,
            created_at=now,
        ),
        AdvisorInvitation(
            invitation_id=2,
            project_id=100,
            invited_by=10,
            advisor_email="beta@advisory.local",
            access_level="REGULATORY",
            invitation_status="ACCEPTED",
            invitation_token="tok-beta",
            expires_at=now + timedelta(days=7),
            accepted_at=now,
            created_at=now,
        ),
        AdvisorInvitation(
            invitation_id=3,
            project_id=100,
            invited_by=10,
            advisor_email="revoked_inv@advisory.local",
            access_level="REGULATORY",
            invitation_status="REVOKED",
            invitation_token="tok-revinv",
            expires_at=now + timedelta(days=7),
            revoked_at=now,
            created_at=now,
        ),
    ])

    db.add_all([
        Advice(
            advice_id=501,
            project_id=100,
            advisor_profile_id=30,
            title="Bribery Act Principle 1 Control",
            advice_text="Apply written anti-bribery proportionate procedures approved at board level.",
            recommendation="Approve written policy before go-live.",
            assumptions="UK commercial operations",
            advice_status="SUBMITTED",
            submitted_at=now,
            updated_at=now,
        ),
        Advice(
            advice_id=502,
            project_id=100,
            advisor_profile_id=31,
            title="SYSC 6 Escalation Matrix",
            advice_text="Document MLRO sign-off and enhanced due diligence triggers prior to onboarding.",
            recommendation="Mandate MLRO sign-off for high-risk onboarding.",
            assumptions="UK regulated entity",
            advice_status="REVIEWED",
            submitted_at=now,
            updated_at=now,
        ),
        Advice(
            advice_id=503,
            project_id=100,
            advisor_profile_id=32,
            title="Advice by Revoked Member",
            advice_text="Legacy advice written before membership revocation.",
            recommendation="Do not rely on revoked member advice.",
            assumptions="Legacy",
            advice_status="SUBMITTED",
            submitted_at=now,
            updated_at=now,
        ),
        Advice(
            advice_id=504,
            project_id=100,
            advisor_profile_id=33,
            title="Advice by Revoked Invitation",
            advice_text="Advice tied to a revoked advisor invitation.",
            recommendation="None",
            assumptions="Legacy",
            advice_status="SUBMITTED",
            submitted_at=now,
            updated_at=now,
        ),
        Advice(
            advice_id=505,
            project_id=100,
            advisor_profile_id=34,
            title="Advice by Unassigned Advisor",
            advice_text="Advice record whose author has no ProjectMember row on Project 100.",
            recommendation="None",
            assumptions="None",
            advice_status="SUBMITTED",
            submitted_at=now,
            updated_at=now,
        ),
        Advice(
            advice_id=506,
            project_id=100,
            advisor_profile_id=35,
            title="Advice by Inactive User",
            advice_text="Advice authored by deactivated account.",
            recommendation="None",
            assumptions="None",
            advice_status="SUBMITTED",
            submitted_at=now,
            updated_at=now,
        ),
        Advice(
            advice_id=601,
            project_id=200,
            advisor_profile_id=30,
            title="Foreign Project Secret Advice",
            advice_text="Confidential Project 200 advice that must never leak to Project 100.",
            recommendation="Strict P200 only.",
            assumptions="P200",
            advice_status="SUBMITTED",
            submitted_at=now,
            updated_at=now,
        ),
    ])
    db.commit()
    return {
        "builder": builder_1,
        "outsider": outsider,
        "project_1": p1,
        "project_2": p2,
    }


@pytest.fixture
def isolated_env():
    reset_rate_limits()
    orig_rate_limit = settings.RATE_LIMIT_ENABLED
    settings.RATE_LIMIT_ENABLED = False
    SessionLocalMem, engine = _build_in_memory_session_factory()
    db = SessionLocalMem()
    seeded = _seed_isolated_compare_world(db)
    active_user_holder = {"user": seeded["builder"]}

    orig_overrides = dict(fastapi_app.dependency_overrides)

    def _override_get_db():
        s = SessionLocalMem()
        try:
            yield s
        finally:
            s.close()

    def _override_get_current_user():
        return active_user_holder["user"]

    fastapi_app.dependency_overrides[get_db] = _override_get_db
    fastapi_app.dependency_overrides[get_current_user] = _override_get_current_user

    try:
        yield {
            "client": TestClient(fastapi_app),
            "db": db,
            "active_user_holder": active_user_holder,
            "seeded": seeded,
        }
    finally:
        fastapi_app.dependency_overrides.clear()
        fastapi_app.dependency_overrides.update(orig_overrides)
        settings.RATE_LIMIT_ENABLED = orig_rate_limit
        reset_rate_limits()
        db.close()
        engine.dispose()


def _fake_compare_service_factory(captured_calls: list):
    class _FakeRAGClient:
        def compare_advice(self, **kwargs):
            captured_calls.append(kwargs)
            return {
                "comparison_id": kwargs.get("comparison_id") or "CMP-TEST34",
                "decision": None,
                "human_review_required": True,
                "advisor_1": kwargs["advisor_1"],
                "advisor_2": kwargs["advisor_2"],
                "differences": [
                    {
                        "difference_type": "SCOPE_DIFFERENCE",
                        "summary": "Persisted positions compared cleanly.",
                        "advisor_1_position": kwargs["advisor_1"]["advice_text"],
                        "advisor_2_position": kwargs["advisor_2"]["advice_text"],
                        "is_contradiction": False,
                    }
                ],
                "relationships": [],
                "supporting_evidence": [],
                "citations": [],
                "provenance": [],
                "evidence_gaps": [],
                "disclaimer": "Non-adjudicative guidance only.",
            }

    return _FakeRAGClient()


def test_compare_valid_persisted_advisors_uses_real_records_never_defaults(isolated_env):
    client = isolated_env["client"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post(
            "/api/v1/compare",
            json={
                "project_id": "PRJ-S34-A",
                "advisor_1_id": "ADV-501",
                "advisor_2_id": "502",
                "topic": "Bribery & MLRO Onboarding Controls",
            },
        )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["decision"] is None
    assert data["human_review_required"] is True
    assert data["traceability"]["advisor_ids"] == ["ADV-501", "ADV-502"]
    assert data["traceability"]["project_id"] == "PRJ-S34-A"
    assert len(captured) == 1

    adv1 = captured[0]["advisor_1"]
    adv2 = captured[0]["advisor_2"]
    assert adv1["advice_id"] == "ADV-501"
    assert adv1["advisor_name"] == "Advisor Alpha Real"
    assert adv1["firm"] == "Alpha Chambers"
    assert adv1["domain"] == "UK Bribery Act"
    assert "proportionate procedures" in adv1["advice_text"]
    assert "Eleanor Vance" not in str(adv1)
    assert "MLR 2017 Regulation 28(3)" not in str(adv1)

    assert adv2["advice_id"] == "ADV-502"
    assert adv2["advisor_name"] == "Advisor Beta Real"
    assert adv2["firm"] == "Beta Advisory"
    assert adv2["domain"] == "AML Systems & Controls"
    assert "MLRO sign-off" in adv2["advice_text"]
    assert "Marcus Reid" not in str(adv2)
    assert "MLR 2017 Regulation 30(2)" not in str(adv2)


def test_compare_preserves_inline_handover_contract(isolated_env):
    client = isolated_env["client"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post(
            "/api/v1/compare",
            json={
                "project_id": "PRJ-S34-A",
                "advisor_1": {
                    "advice_id": "ADV-INLINE-1",
                    "advisor_name": "Counsel One",
                    "advice_text": "Apply enhanced due diligence for high-risk jurisdictions.",
                    "source_reference": "MLR 2017 Reg 33",
                },
                "advisor_2": {
                    "advice_id": "ADV-INLINE-2",
                    "advisor_name": "Counsel Two",
                    "advice_text": "Verify beneficial ownership before transaction execution.",
                    "source_reference": "MLR 2017 Reg 28",
                },
            },
        )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["decision"] is None
    assert data["human_review_required"] is True
    assert data["advisor_1"]["advice_id"] == "ADV-INLINE-1"
    assert data["advisor_2"]["advice_id"] == "ADV-INLINE-2"


@pytest.mark.parametrize(
    "payload,expected_status",
    [
        ({"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-101", "advisor_2_id": "ADV-102"}, 404),
        ({"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-101", "advisor_2_id": "ADV-502"}, 404),
        ({"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-501", "advisor_2_id": "ADV-102"}, 404),
        ({"project_id": None, "advisor_1_id": "ADV-101", "advisor_2_id": "ADV-102"}, 422),
        ({"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-99999", "advisor_2_id": "ADV-502"}, 404),
        ({"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-501", "advisor_2_id": "ADV-NOTEXIST"}, 404),
        ({"project_id": "PRJ-S34-A", "advisor_1_id": "", "advisor_2_id": "ADV-502"}, 422),
        ({"project_id": "PRJ-S34-A", "advisor_1_id": None, "advisor_2_id": None}, 422),
    ],
)
def test_compare_rejects_missing_adv101_adv102_and_arbitrary_ids(isolated_env, payload, expected_status):
    client = isolated_env["client"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post("/api/v1/compare", json=payload)
    assert resp.status_code == expected_status, resp.text
    assert captured == []


def test_compare_rejects_foreign_project_advice_ids(isolated_env):
    client = isolated_env["client"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post(
            "/api/v1/compare",
            json={
                "project_id": "PRJ-S34-A",
                "advisor_1_id": "ADV-601",  # belongs to PRJ-S34-B
                "advisor_2_id": "ADV-502",
            },
        )
    assert resp.status_code == 404, resp.text
    assert captured == []


@pytest.mark.parametrize(
    "bad_advisor_id,reason",
    [
        ("ADV-503", "revoked ProjectMember"),
        ("ADV-504", "revoked AdvisorInvitation"),
        ("ADV-505", "advisor without ProjectMember"),
        ("ADV-506", "deactivated advisor User"),
    ],
)
def test_compare_rejects_revoked_and_unauthorized_advisors(isolated_env, bad_advisor_id, reason):
    client = isolated_env["client"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post(
            "/api/v1/compare",
            json={
                "project_id": "PRJ-S34-A",
                "advisor_1_id": "ADV-501",
                "advisor_2_id": bad_advisor_id,
            },
        )
    assert resp.status_code == 403, f"Expected 403 for {reason}, got {resp.status_code}: {resp.text}"
    assert captured == []


def test_compare_rejects_unauthorized_caller_for_project(isolated_env):
    client = isolated_env["client"]
    isolated_env["active_user_holder"]["user"] = isolated_env["seeded"]["outsider"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post(
            "/api/v1/compare",
            json={
                "project_id": "PRJ-S34-A",
                "advisor_1_id": "ADV-501",
                "advisor_2_id": "ADV-502",
            },
        )
    assert resp.status_code == 403, resp.text
    assert captured == []


@pytest.mark.parametrize(
    "payload",
    [
        {"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-501", "advisor_2_id": "ADV-501"},
        {"project_id": "PRJ-S34-A", "advisor_1_id": "ADV-501", "advisor_2_id": "501"},
        {
            "project_id": "PRJ-S34-A",
            "advisor_1": {"advice_id": "ADV-SAME", "advice_text": "Position A"},
            "advisor_2": {"advice_id": "ADV-SAME", "advice_text": "Position B"},
        },
    ],
)
def test_compare_rejects_duplicate_advisor_selection(isolated_env, payload):
    client = isolated_env["client"]
    captured = []
    with patch("app.api.v1.ai.get_rag_service_client", return_value=_fake_compare_service_factory(captured)):
        resp = client.post("/api/v1/compare", json=payload)
    assert resp.status_code == 422, resp.text
    assert captured == []
