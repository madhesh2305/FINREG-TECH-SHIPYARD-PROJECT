"""Isolated regression and integration tests for the Trusted Tools & Software module."""

from __future__ import annotations

import copy
import os
import sys
from datetime import datetime, timezone
from typing import Any, Dict

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import app.models  # noqa: E402,F401 - register all ORM tables on Base.metadata
from app.core.config import settings  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.db.session import get_db  # noqa: E402
from app.main import app as fastapi_app  # noqa: E402
from app.models.audit import AuditEvent  # noqa: E402
from app.models.identity import Role, User  # noqa: E402
from app.models.project import Project, ProjectMember  # noqa: E402
from app.services import tool_service  # noqa: E402


def _build_isolated_session_factory():
    schema_map = {t.schema: None for t in Base.metadata.tables.values() if t.schema}
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        execution_options={"schema_translate_map": schema_map},
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(autocommit=False, autoflush=False, bind=engine), engine


def _seed_tools_test_world(db):
    now = datetime.now(timezone.utc)

    role_builder = Role(role_id=1, role_name="BUILDER", description="Builder", created_at=now)
    role_advisor = Role(role_id=2, role_name="ADVISOR", description="Advisor", created_at=now)
    role_admin = Role(role_id=3, role_name="ADMIN", description="Admin", created_at=now)
    db.add_all([role_builder, role_advisor, role_admin])
    db.flush()

    builder = User(
        user_id=10,
        role_id=1,
        full_name="Amritha Builder",
        email="amritha@builder.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    advisor = User(
        user_id=20,
        role_id=2,
        full_name="Eleanor Advisor",
        email="eleanor@advisor.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    outsider = User(
        user_id=30,
        role_id=1,
        full_name="Outsider Builder",
        email="outsider@builder.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    admin = User(
        user_id=40,
        role_id=3,
        full_name="Platform Admin",
        email="admin@platform.local",
        password_hash="not-used",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    db.add_all([builder, advisor, outsider, admin])
    db.flush()

    project_a = Project(
        project_id=6,
        project_name="UAT E2E - UK AML/CTF",
        project_code="PRJ-965E96",
        status="ACTIVE",
        created_by=builder.user_id,
        created_at=now,
        updated_at=now,
    )
    project_b = Project(
        project_id=7,
        project_name="Secondary Compliance Project",
        project_code="PRJ-OTHER1",
        status="ACTIVE",
        created_by=outsider.user_id,
        created_at=now,
        updated_at=now,
    )
    project_disabled = Project(
        project_id=8,
        project_name="Disabled Governance Project",
        project_code="PRJ-DISABL",
        status="DISABLED",
        created_by=builder.user_id,
        created_at=now,
        updated_at=now,
    )
    db.add_all([project_a, project_b, project_disabled])
    db.flush()

    db.add_all(
        [
            ProjectMember(
                project_member_id=1,
                project_id=project_a.project_id,
                user_id=builder.user_id,
                service_role="OWNER",
                service_scope="PROJECT_CONTROL",
                member_status="ACTIVE",
                joined_at=now,
            ),
            ProjectMember(
                project_member_id=2,
                project_id=project_a.project_id,
                user_id=advisor.user_id,
                service_role="LEGAL",
                service_scope="REGULATORY_ADVICE_SUPPORT",
                member_status="ACTIVE",
                joined_at=now,
            ),
            ProjectMember(
                project_member_id=3,
                project_id=project_b.project_id,
                user_id=outsider.user_id,
                service_role="OWNER",
                service_scope="PROJECT_CONTROL",
                member_status="ACTIVE",
                joined_at=now,
            ),
            ProjectMember(
                project_member_id=4,
                project_id=project_disabled.project_id,
                user_id=builder.user_id,
                service_role="OWNER",
                service_scope="PROJECT_CONTROL",
                member_status="ACTIVE",
                joined_at=now,
            ),
        ]
    )
    db.commit()

    return {
        "builder": builder,
        "advisor": advisor,
        "outsider": outsider,
        "admin": admin,
        "project_a": project_a,
        "project_b": project_b,
        "project_disabled": project_disabled,
    }


def _auth_header(user: User) -> Dict[str, str]:
    token = create_access_token(subject=user.user_id)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def tools_env() -> Dict[str, Any]:
    orig_rate_limit = settings.RATE_LIMIT_ENABLED
    settings.RATE_LIMIT_ENABLED = False
    SessionLocalMem, engine = _build_isolated_session_factory()
    db = SessionLocalMem()
    seeded = _seed_tools_test_world(db)

    orig_overrides = dict(fastapi_app.dependency_overrides)

    def _override_get_db():
        s = SessionLocalMem()
        try:
            yield s
        finally:
            s.close()

    fastapi_app.dependency_overrides[get_db] = _override_get_db

    try:
        yield {
            "client": TestClient(fastapi_app),
            "db": db,
            "SessionLocal": SessionLocalMem,
            **seeded,
        }
    finally:
        fastapi_app.dependency_overrides.clear()
        fastapi_app.dependency_overrides.update(orig_overrides)
        settings.RATE_LIMIT_ENABLED = orig_rate_limit
        db.close()
        engine.dispose()


def test_directory_requires_auth_and_returns_curated_entries_with_filters(tools_env):
    client = tools_env["client"]

    unauth = client.get("/api/v1/tools")
    assert unauth.status_code == 401

    resp = client.get("/api/v1/tools", headers=_auth_header(tools_env["builder"]))
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 8
    assert all(item["connection_type"] == "directory_only" for item in items)
    assert all("Directory listing only" in item["disclaimer"] for item in items)

    filtered = client.get(
        "/api/v1/tools",
        params={"category": "KYC & Screening", "search": "sanctions"},
        headers=_auth_header(tools_env["advisor"]),
    )
    assert filtered.status_code == 200
    filtered_ids = {item["id"] for item in filtered.json()}
    assert filtered_ids == {"tool-complyadvantage"}

    pra_filtered = client.get(
        "/api/v1/tools",
        params={"jurisdiction": "PRA"},
        headers=_auth_header(tools_env["admin"]),
    )
    assert pra_filtered.status_code == 200
    assert {item["id"] for item in pra_filtered.json()} == {
        "tool-fenergo",
        "tool-napier",
        "tool-wolterskluwer",
    }

    detail = client.get("/api/v1/tools/tool-complyadvantage", headers=_auth_header(tools_env["builder"]))
    assert detail.status_code == 200
    assert detail.json()["name"] == "ComplyAdvantage"

    assert client.get("/api/v1/tools/tool-does-not-exist", headers=_auth_header(tools_env["builder"])).status_code == 404
    assert client.get("/api/v1/tools/bad tool!", headers=_auth_header(tools_env["builder"])).status_code == 422


def test_project_tool_crud_persistence_notes_update_and_readd(tools_env):
    client = tools_env["client"]
    headers = _auth_header(tools_env["builder"])

    # Empty initially (both project_code and integer project_id resolve identically)
    init_code = client.get("/api/v1/projects/PRJ-965E96/tools", headers=headers)
    assert init_code.status_code == 200
    assert init_code.json() == []

    init_id = client.get("/api/v1/projects/6/tools", headers=headers)
    assert init_id.status_code == 200
    assert init_id.json() == []

    # Add tool with note
    created = client.post(
        "/api/v1/projects/PRJ-965E96/tools",
        json={"tool_id": "tool-complyadvantage", "notes": "  PEP screening for UK tier-1 clients  "},
        headers=headers,
    )
    assert created.status_code == 201
    created_data = created.json()
    assert created_data["project_id"] == 6
    assert created_data["project_code"] == "PRJ-965E96"
    assert created_data["tool_id"] == "tool-complyadvantage"
    assert created_data["usage_status"] == "USED"
    assert created_data["notes"] == "PEP screening for UK tier-1 clients"
    assert created_data["added_by"] == tools_env["builder"].email

    # Persistence check across integer ID and project_code
    listed = client.get("/api/v1/projects/6/tools", headers=headers)
    assert listed.status_code == 200
    assert len(listed.json()) == 1
    assert listed.json()[0]["notes"] == "PEP screening for UK tier-1 clients"

    # Duplicate add -> 409 Conflict
    dup = client.post(
        "/api/v1/projects/PRJ-965E96/tools",
        json={"tool_id": "tool-complyadvantage"},
        headers=headers,
    )
    assert dup.status_code == 409

    # PATCH note + usage_status
    patched = client.patch(
        "/api/v1/projects/PRJ-965E96/tools/tool-complyadvantage",
        json={"usage_status": "CONSIDERED", "notes": "Under MLRO review"},
        headers=headers,
    )
    assert patched.status_code == 200
    patched_data = patched.json()
    assert patched_data["usage_status"] == "CONSIDERED"
    assert patched_data["notes"] == "Under MLRO review"

    # PATCH clearing note while keeping status
    cleared = client.patch(
        "/api/v1/projects/PRJ-965E96/tools/tool-complyadvantage",
        json={"notes": ""},
        headers=headers,
    )
    assert cleared.status_code == 200
    assert cleared.json()["notes"] is None
    assert cleared.json()["usage_status"] == "CONSIDERED"

    # DELETE removal and 404 on second delete
    deleted = client.delete("/api/v1/projects/PRJ-965E96/tools/tool-complyadvantage", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["success"] is True

    after_del = client.get("/api/v1/projects/PRJ-965E96/tools", headers=headers)
    assert after_del.status_code == 200
    assert after_del.json() == []

    second_del = client.delete("/api/v1/projects/PRJ-965E96/tools/tool-complyadvantage", headers=headers)
    assert second_del.status_code == 404

    # Re-add works cleanly after removal
    readded = client.post(
        "/api/v1/projects/PRJ-965E96/tools",
        json={"tool_id": "tool-complyadvantage", "usage_status": "USED"},
        headers=headers,
    )
    assert readded.status_code == 201


def test_project_isolation_permissions_disabled_project_and_validation(tools_env, monkeypatch):
    client = tools_env["client"]
    builder_headers = _auth_header(tools_env["builder"])
    advisor_headers = _auth_header(tools_env["advisor"])
    outsider_headers = _auth_header(tools_env["outsider"])
    admin_headers = _auth_header(tools_env["admin"])

    assert (
        client.post(
            "/api/v1/projects/PRJ-965E96/tools",
            json={"tool_id": "tool-fenergo", "notes": "Institutional onboarding"},
            headers=builder_headers,
        ).status_code
        == 201
    )

    # Project B (owned by outsider) must stay isolated from Project A
    proj_b_list = client.get("/api/v1/projects/PRJ-OTHER1/tools", headers=outsider_headers)
    assert proj_b_list.status_code == 200
    assert proj_b_list.json() == []

    # Same tool can be recorded independently in Project B
    assert (
        client.post(
            "/api/v1/projects/PRJ-OTHER1/tools",
            json={"tool_id": "tool-fenergo"},
            headers=outsider_headers,
        ).status_code
        == 201
    )

    # Advisor member on Project A: read allowed, mutations forbidden (403)
    adv_read = client.get("/api/v1/projects/PRJ-965E96/tools", headers=advisor_headers)
    assert adv_read.status_code == 200
    assert len(adv_read.json()) == 1

    assert (
        client.post(
            "/api/v1/projects/PRJ-965E96/tools",
            json={"tool_id": "tool-napier"},
            headers=advisor_headers,
        ).status_code
        == 403
    )
    assert (
        client.patch(
            "/api/v1/projects/PRJ-965E96/tools/tool-fenergo",
            json={"notes": "Advisor edit attempt"},
            headers=advisor_headers,
        ).status_code
        == 403
    )
    assert client.delete("/api/v1/projects/PRJ-965E96/tools/tool-fenergo", headers=advisor_headers).status_code == 403

    # Outsider & non-member platform Admin are blocked from Project A (403)
    for bad_headers in (outsider_headers, admin_headers):
        assert client.get("/api/v1/projects/PRJ-965E96/tools", headers=bad_headers).status_code == 403
        assert (
            client.post(
                "/api/v1/projects/PRJ-965E96/tools",
                json={"tool_id": "tool-napier"},
                headers=bad_headers,
            ).status_code
            == 403
        )

    # Unknown project returns 404
    assert client.get("/api/v1/projects/PRJ-MISSING/tools", headers=builder_headers).status_code == 404

    # Disabled project allows owner read (200) but rejects writes (403)
    assert client.get("/api/v1/projects/PRJ-DISABL/tools", headers=builder_headers).status_code == 200
    assert (
        client.post(
            "/api/v1/projects/PRJ-DISABL/tools",
            json={"tool_id": "tool-napier"},
            headers=builder_headers,
        ).status_code
        == 403
    )

    # Unknown / malformed / invalid inputs
    assert (
        client.post(
            "/api/v1/projects/PRJ-965E96/tools",
            json={"tool_id": "tool-nonexistent"},
            headers=builder_headers,
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/projects/PRJ-965E96/tools",
            json={"tool_id": "Bad Slug!"},
            headers=builder_headers,
        ).status_code
        == 422
    )
    assert (
        client.patch(
            "/api/v1/projects/PRJ-965E96/tools/tool-fenergo",
            json={},
            headers=builder_headers,
        ).status_code
        == 422
    )

    # Archived tool cannot be newly added (422)
    archived_map = copy.deepcopy(tool_service._CURATED_TOOLS_BY_ID)
    archived_map["tool-elliptic"]["review_status"] = "Archived"
    monkeypatch.setattr(tool_service, "_CURATED_TOOLS_BY_ID", archived_map)

    assert (
        client.post(
            "/api/v1/projects/PRJ-965E96/tools",
            json={"tool_id": "tool-elliptic"},
            headers=builder_headers,
        ).status_code
        == 422
    )


def test_audit_events_recorded_and_formatted_in_project_audit_trail(tools_env):
    client = tools_env["client"]
    headers = _auth_header(tools_env["builder"])

    assert (
        client.post(
            "/api/v1/projects/PRJ-965E96/tools",
            json={"tool_id": "tool-trulioo", "notes": "eIDV check"},
            headers=headers,
        ).status_code
        == 201
    )
    assert (
        client.patch(
            "/api/v1/projects/PRJ-965E96/tools/tool-trulioo",
            json={"notes": "KYB cross-check"},
            headers=headers,
        ).status_code
        == 200
    )
    assert (
        client.delete("/api/v1/projects/PRJ-965E96/tools/tool-trulioo", headers=headers).status_code == 200
    )

    with tools_env["SessionLocal"]() as s:
        events = (
            s.query(AuditEvent)
            .filter(
                AuditEvent.project_id == 6,
                AuditEvent.entity_type == "PROJECT_TOOL",
            )
            .order_by(AuditEvent.audit_event_id.asc())
            .all()
        )
        assert [ev.event_type for ev in events] == [
            "PROJECT_TOOL_ADDED",
            "PROJECT_TOOL_UPDATED",
            "PROJECT_TOOL_REMOVED",
        ]
        assert events[0].new_values["tool_id"] == "tool-trulioo"
        assert events[1].new_values["notes"] == "KYB cross-check"

    audit_resp = client.get("/api/v1/projects/PRJ-965E96/audit-events", headers=headers)
    assert audit_resp.status_code == 200
    tool_audit_items = [
        item for item in audit_resp.json() if item.get("entity_type") == "PROJECT_TOOL"
    ]
    assert len(tool_audit_items) == 3
    assert all(item["eventCategory"] == "Project Tooling" for item in tool_audit_items)
    assert all("PRJ-965E96" in item["affectedResource"] for item in tool_audit_items)
