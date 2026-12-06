"""Isolated regression tests for the UAT (6.12.26) end-to-end regulatory & advisor workflow."""

from __future__ import annotations

import logging
import os
import sys
from datetime import date, datetime, timezone
from typing import Any, Dict

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import app.models  # noqa: E402,F401
from app.core.config import settings  # noqa: E402
from app.core.security import create_access_token, get_password_hash  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.db.session import get_db  # noqa: E402
from app.main import app as fastapi_app  # noqa: E402
from app.models.advisor import AdvisorProfile  # noqa: E402
from app.models.audit import AuditEvent  # noqa: E402
from app.models.identity import Role, User  # noqa: E402
from app.models.regulatory import RegulatorySource  # noqa: E402
from app.services.regulatory_service import jurisdictions_match  # noqa: E402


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


def _seed_uat_world(db):
    now = datetime.now(timezone.utc)

    role_admin = Role(role_id=1, role_name="ADMIN", description="Admin", created_at=now)
    role_builder = Role(role_id=2, role_name="BUILDER", description="Builder", created_at=now)
    role_advisor = Role(role_id=3, role_name="ADVISOR", description="Advisor", created_at=now)
    db.add_all([role_admin, role_builder, role_advisor])
    db.flush()

    pwd_hash = get_password_hash("Password123!")
    admin = User(
        user_id=1,
        role_id=1,
        full_name="Platform Admin",
        email="admin@finregtech.io",
        password_hash=pwd_hash,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    builder = User(
        user_id=2,
        role_id=2,
        full_name="Amritha Builder",
        email="amritha@builder.example.com",
        password_hash=pwd_hash,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    advisor_uk = User(
        user_id=3,
        role_id=3,
        full_name="Robert Downey",
        email="robert@advisory.co.uk",
        password_hash=pwd_hash,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    advisor_eu = User(
        user_id=4,
        role_id=3,
        full_name="Marcus Reid",
        email="marcus@fcc.eu",
        password_hash=pwd_hash,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    advisor_general = User(
        user_id=5,
        role_id=3,
        full_name="Sofia Cross",
        email="sofia@global.example.com",
        password_hash=pwd_hash,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    db.add_all([admin, builder, advisor_uk, advisor_eu, advisor_general])
    db.flush()

    db.add_all(
        [
            AdvisorProfile(
                advisor_profile_id=1,
                user_id=advisor_uk.user_id,
                organization_name="London Compliance LLP",
                professional_title="UK AML Partner",
                specialization="UK / FCA & AML Governance",
                bio="FCA SYSC 6.1 and UK MLR 2017 advisory.",
                created_at=now,
                updated_at=now,
            ),
            AdvisorProfile(
                advisor_profile_id=2,
                user_id=advisor_eu.user_id,
                organization_name="Brussels FCC Partners",
                professional_title="EU AML Counsel",
                specialization="EU 4AMLD / Travel Rule / EBA Guidelines",
                bio="European Union crypto-asset and payment compliance.",
                created_at=now,
                updated_at=now,
            ),
            AdvisorProfile(
                advisor_profile_id=3,
                user_id=advisor_general.user_id,
                organization_name="Meridian Advisory",
                professional_title="Regulatory Strategist",
                specialization="Financial Crime Governance",
                bio="Cross-border regulatory assurance and board oversight.",
                created_at=now,
                updated_at=now,
            ),
        ]
    )

    # Seed UK, EU (including Travel Rule #14), and unvalidated PENDING EU source
    db.add_all(
        [
            RegulatorySource(
                source_id=1,
                source_title="UK Money Laundering Regulations 2017 (MLR 2017)",
                issuing_authority="HM Treasury",
                jurisdiction="UK",
                source_url="https://www.legislation.gov.uk/uksi/2017/692/contents/made",
                version_label="SI 2017/692",
                publication_date=date(2017, 6, 22),
                validation_status="VALIDATED",
                topic="AML / Customer Due Diligence (CDD)",
                relevance="Mandatory UK statutory AML systems and CDD baseline.",
                applicability_rationale="UK-regulated firms.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=2,
                source_title="FCA Handbook: SYSC 6.1 & 6.3 Financial Crime Systems and Controls",
                issuing_authority="FCA",
                jurisdiction="UK",
                source_url="https://www.handbook.fca.org.uk/handbook/SYSC/6/3.html",
                version_label="FCA 2024",
                publication_date=date(2024, 1, 1),
                validation_status="VALIDATED",
                topic="Systems & Controls / MLRO",
                relevance="SYSC 6.1 and SYSC 6.3 financial crime risk systems.",
                applicability_rationale="FCA authorised firms.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=3,
                source_title="JMLSG Guidance Part I: Core AML/CTF Guidance",
                issuing_authority="JMLSG",
                jurisdiction="UK",
                source_url="https://www.jmlsg.org.uk/guidance/part-i/",
                version_label="2023",
                publication_date=date(2023, 7, 1),
                validation_status="VALIDATED",
                topic="Customer Due Diligence / AML/CTF",
                relevance="UK AML/CTF industry guidance for CDD and verification.",
                applicability_rationale="UK financial sector.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=11,
                source_title="Directive (EU) 2015/849 (4AMLD)",
                issuing_authority="European Parliament",
                jurisdiction="EU",
                source_url="https://eur-lex.europa.eu/eli/dir/2015/849/oj",
                version_label="4AMLD",
                publication_date=date(2015, 5, 20),
                validation_status="VALIDATED",
                topic="EU AML Framework / Risk-Based Approach",
                relevance="Foundational EU AML directive.",
                applicability_rationale="EEA regulated firms.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=12,
                source_title="Directive (EU) 2018/843 (5AMLD)",
                issuing_authority="European Parliament",
                jurisdiction="EU",
                source_url="https://eur-lex.europa.eu/eli/dir/2018/843/oj",
                version_label="5AMLD",
                publication_date=date(2018, 5, 30),
                validation_status="VALIDATED",
                topic="Beneficial Ownership Transparency",
                relevance="Enhanced EU AML beneficial ownership controls.",
                applicability_rationale="EU cross-border operations.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=13,
                source_title="Directive (EU) 2018/1673 (6AMLD)",
                issuing_authority="European Parliament",
                jurisdiction="EU",
                source_url="https://eur-lex.europa.eu/eli/dir/2018/1673/oj",
                version_label="6AMLD",
                publication_date=date(2018, 10, 23),
                validation_status="VALIDATED",
                topic="Criminal Liability / Corporate Responsibility",
                relevance="EU predicate offenses and AML supervision.",
                applicability_rationale="EU member states.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=14,
                source_title="Regulation (EU) 2023/1113 on Information Accompanying Transfers of Funds (Travel Rule)",
                issuing_authority="European Parliament",
                jurisdiction="EU",
                source_url="https://eur-lex.europa.eu/eli/reg/2023/1113/oj",
                version_label="Regulation (EU) 2023/1113",
                publication_date=date(2023, 6, 9),
                validation_status="VALIDATED",
                topic="Wire Transfer Regulation / Crypto Travel Rule",
                relevance="Mandates payer and payee identity information accompany fund transfers and crypto-asset transfers.",
                applicability_rationale="EU PSPs and CASPs.",
                created_at=now,
                updated_at=now,
            ),
            RegulatorySource(
                source_id=99,
                source_title="Unvalidated Draft EU Crypto Circular",
                issuing_authority="Draft Body",
                jurisdiction="EU",
                source_url="https://example.org/draft",
                version_label="Draft",
                publication_date=date(2026, 1, 1),
                validation_status="PENDING",
                topic="Crypto Travel Rule",
                relevance="Should never be auto-mapped while PENDING.",
                applicability_rationale="Pending validation.",
                created_at=now,
                updated_at=now,
            ),
        ]
    )
    db.commit()
    return {
        "admin": admin,
        "builder": builder,
        "advisor_uk": advisor_uk,
        "advisor_eu": advisor_eu,
        "advisor_general": advisor_general,
    }


def _auth_header(user: User) -> Dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(subject=user.user_id)}"}


@pytest.fixture
def uat_env() -> Dict[str, Any]:
    orig_rate_limit = settings.RATE_LIMIT_ENABLED
    settings.RATE_LIMIT_ENABLED = False
    SessionLocalMem, engine = _build_isolated_session_factory()
    db = SessionLocalMem()
    seeded = _seed_uat_world(db)

    orig_overrides = dict(fastapi_app.dependency_overrides)

    def _override_get_db():
        s = SessionLocalMem()
        try:
            yield s
        finally:
            s.close()

    fastapi_app.dependency_overrides[get_db] = _override_get_db
    try:
        yield {"client": TestClient(fastapi_app), "db": db, "SessionLocal": SessionLocalMem, **seeded}
    finally:
        fastapi_app.dependency_overrides.clear()
        fastapi_app.dependency_overrides.update(orig_overrides)
        settings.RATE_LIMIT_ENABLED = orig_rate_limit
        db.close()
        engine.dispose()


def test_hyphenated_jurisdiction_matching():
    assert jurisdictions_match("United Kingdom - FCA", "UK") is True
    assert jurisdictions_match("United Kingdom - MoJ / SFO", "UK") is True
    assert jurisdictions_match("EU - MiFID II", "EU") is True
    assert jurisdictions_match("European Union", "EU") is True
    assert jurisdictions_match("European Union", "UK") is False
    assert jurisdictions_match("United Kingdom - FCA", "EU") is False


def test_eu_travel_rule_and_uk_project_creation_mapping(uat_env):
    client = uat_env["client"]
    builder_headers = _auth_header(uat_env["builder"])

    # EU AML/CTF project mentioning crypto-asset transfers and EU Travel Rule in description
    eu_resp = client.post(
        "/api/v1/projects",
        json={
            "project_name": "EU Crypto Travel Rule Test",
            "type": "AML/CTF",
            "jurisdiction": "European Union",
            "description": "Crypto-asset transfers - testing the EU Travel Rule",
        },
        headers=builder_headers,
    )
    assert eu_resp.status_code == 201, eu_resp.text
    eu_proj = eu_resp.json()
    assert eu_proj["organization"] == "FinRegTech ShipYard"
    assert eu_proj["company"] == "FinRegTech ShipYard"
    assert eu_proj["profile"]["jurisdiction"] == "European Union"

    eu_reqs = client.get(f"/api/v1/projects/{eu_proj['project_code']}/requirements", headers=builder_headers)
    assert eu_reqs.status_code == 200
    eu_items = eu_reqs.json()
    assert len(eu_items) == 3
    # All mapped requirements must be APPROVED EU sources (never UK, never PENDING #99)
    assert all(item["jurisdiction"] == "EU" for item in eu_items)
    assert all(item["source_id"] != 99 for item in eu_items)
    assert all(item["applicability_status"] == "UNDER_REVIEW" for item in eu_items)
    # Travel Rule (source_id=14) must be ranked #1 from description/phrase relevance
    assert eu_items[0]["source_id"] == 14
    assert "2023/1113" in eu_items[0]["source_title"]

    # UK project with hyphenated jurisdiction + framework alias maps ONLY UK sources
    uk_resp = client.post(
        "/api/v1/projects",
        json={
            "project_name": "UK FCA AML Cockpit",
            "type": "AML/CTF",
            "framework": "SYSC 6.1",
            "jurisdiction": "United Kingdom - FCA",
            "description": "Financial crime systems oversight",
        },
        headers=builder_headers,
    )
    assert uk_resp.status_code == 201, uk_resp.text
    uk_code = uk_resp.json()["project_code"]

    uk_reqs = client.get(f"/api/v1/projects/{uk_code}/requirements", headers=builder_headers)
    assert uk_reqs.status_code == 200
    uk_items = uk_reqs.json()
    assert len(uk_items) == 3
    assert all(item["jurisdiction"] == "UK" for item in uk_items)
    assert any(item["source_id"] == 2 for item in uk_items)


def test_advisor_eligibility_invitation_requirements_advice_decision_and_notifications(uat_env):
    client = uat_env["client"]
    builder_headers = _auth_header(uat_env["builder"])
    uk_adv_headers = _auth_header(uat_env["advisor_uk"])
    eu_adv_headers = _auth_header(uat_env["advisor_eu"])

    eu_proj = client.post(
        "/api/v1/projects",
        json={
            "project_name": "EU Payments Project",
            "type": "AML/CTF",
            "jurisdiction": "European Union",
            "description": "Crypto-asset transfers - testing the EU Travel Rule",
        },
        headers=builder_headers,
    ).json()
    eu_code = eu_proj["project_code"]
    eu_pid = eu_proj["project_id"]

    # Default eligible advisors returns jurisdictional alignment metadata without hiding cross-border advisors
    all_eligible = client.get(f"/api/v1/projects/{eu_code}/advisors/eligible", headers=builder_headers)
    assert all_eligible.status_code == 200
    by_email = {a["email"]: a for a in all_eligible.json()}
    assert by_email["robert@advisory.co.uk"]["jurisdiction"] == "UK"
    assert by_email["robert@advisory.co.uk"]["matches_project_jurisdiction"] is False
    assert by_email["marcus@fcc.eu"]["jurisdiction"] == "EU"
    assert by_email["marcus@fcc.eu"]["matches_project_jurisdiction"] is True
    assert by_email["sofia@global.example.com"]["jurisdiction"] == "Cross-Jurisdictional / General"
    assert by_email["sofia@global.example.com"]["matches_project_jurisdiction"] is True

    # Strict filter omits UK-only advisor for EU project
    strict_eligible = client.get(
        f"/api/v1/projects/{eu_code}/advisors/eligible",
        params={"strict_jurisdiction": "true"},
        headers=builder_headers,
    )
    assert strict_eligible.status_code == 200
    strict_emails = {a["email"] for a in strict_eligible.json()}
    assert "robert@advisory.co.uk" not in strict_emails
    assert {"marcus@fcc.eu", "sofia@global.example.com"}.issubset(strict_emails)

    # Invite EU advisor & cross-jurisdiction UK advisor; verify audit records cross_jurisdiction flag
    invite_eu = client.post(
        f"/api/v1/projects/{eu_code}/advisors/select",
        json={"advisor_id": 2, "access_level": "LEGAL"},
        headers=builder_headers,
    )
    assert invite_eu.status_code == 201
    inv_data = invite_eu.json()
    assert inv_data["project_code"] == eu_code
    assert inv_data["project_name"] == "EU Payments Project"
    assert inv_data["project_jurisdiction"] == "European Union"
    assert inv_data["builder_organization"] == "FinRegTech ShipYard"

    invite_uk = client.post(
        f"/api/v1/projects/{eu_code}/advisor-invitations",
        json={"advisor_email": "robert@advisory.co.uk", "access_level": "REGULATORY"},
        headers=builder_headers,
    )
    assert invite_uk.status_code == 201

    with uat_env["SessionLocal"]() as s:
        inv_events = (
            s.query(AuditEvent)
            .filter(AuditEvent.project_id == eu_pid, AuditEvent.event_type == "ADVISOR_INVITED")
            .order_by(AuditEvent.audit_event_id.asc())
            .all()
        )
        assert len(inv_events) == 2
        assert inv_events[0].new_values["cross_jurisdiction_assignment"] is False
        assert inv_events[1].new_values["cross_jurisdiction_assignment"] is True
        assert inv_events[1].new_values["advisor_jurisdiction"] == "UK"

    # Before acceptance: EU advisor cannot fetch project requirements (403) and inbox has project_code + org
    assert client.get(f"/api/v1/advisors/me/requirements?project_id={eu_code}", headers=eu_adv_headers).status_code == 403
    inbox = client.get("/api/v1/advisors/me/invitations", headers=eu_adv_headers).json()
    assert len(inbox) == 1
    assert inbox[0]["project_code"] == eu_code
    assert inbox[0]["builder_organization"] == "FinRegTech ShipYard"
    assert inbox[0]["project_jurisdiction"] == "European Union"

    # Accept invitation -> returns project_code and unlocks ONLY EU requirements (never UK)
    acc = client.post(f"/api/v1/advisors/me/invitations/{inv_data['invitation_id']}/accept", headers=eu_adv_headers)
    assert acc.status_code == 200
    assert acc.json()["invitation_status"] == "ACCEPTED"
    assert acc.json()["project_code"] == eu_code

    adv_reqs = client.get(f"/api/v1/advisors/me/requirements?project_id={eu_code}", headers=eu_adv_headers)
    assert adv_reqs.status_code == 200
    req_list = adv_reqs.json()
    assert len(req_list) == 3
    assert all(r["jurisdiction"] == "EU" for r in req_list)
    travel_req = req_list[0]

    # UK advisor (still PENDING) remains blocked
    assert client.get(f"/api/v1/advisors/me/requirements?project_id={eu_code}", headers=uk_adv_headers).status_code == 403

    # Advisor submits advice linked explicitly to Travel Rule requirement_id
    advice_resp = client.post(
        f"/api/v1/projects/{eu_code}/advice",
        json={
            "title": "EU Travel Rule Originator Controls",
            "advice_text": "Implement originator and beneficiary VASP data payload validation.",
            "recommendation": "Verify Regulation (EU) 2023/1113 Article 14 fields on all CASP transfers.",
            "requirement_id": travel_req["requirement_id"],
            "source_links": [{"source_id": 14, "reference_note": "Art 14 Crypto Travel Rule"}],
        },
        headers=eu_adv_headers,
    )
    assert advice_resp.status_code == 201, advice_resp.text
    advice_data = advice_resp.json()
    assert advice_data["requirement_id"] == travel_req["requirement_id"]
    assert advice_data["requirement_code"] == travel_req["requirement_code"]

    # Builder reviews advice and records ACCEPT decision
    assert (
        client.patch(
            f"/api/v1/projects/{eu_code}/advice/{advice_data['advice_id']}",
            json={"advice_status": "REVIEWED"},
            headers=builder_headers,
        ).status_code
        == 200
    )
    dec_resp = client.post(
        f"/api/v1/projects/{eu_code}/decisions",
        json={
            "decision_type": "ACCEPT",
            "decision_rationale": "Adopted Travel Rule VASP data fields into release checklist.",
            "follow_up_action": "Verify gateway schema",
        },
        headers=builder_headers,
    )
    assert dec_resp.status_code == 201

    # Notifications carry canonical project_code across invitation & audit notifications
    notifs = client.get("/api/v1/users/me/notifications", headers=eu_adv_headers)
    assert notifs.status_code == 200
    assert any(n.get("project_code") == eu_code for n in notifs.json())


def test_admin_auth_diagnostic_logging_without_enumeration(uat_env, caplog):
    client = uat_env["client"]

    with caplog.at_level(logging.WARNING, logger="app.services.auth_service"):
        bad_user = client.post(
            "/api/v1/auth/login",
            json={"email": "admin@gmail.com", "password": "Password123!"},
        )
        bad_pwd = client.post(
            "/api/v1/auth/login",
            json={"email": "admin@finregtech.io", "password": "WrongPassword999!"},
        )
        ok_admin = client.post(
            "/api/v1/auth/login",
            json={"email": "admin@finregtech.io", "password": "Password123!"},
        )

    assert bad_user.status_code == 401
    assert bad_user.json()["detail"] == "Invalid email or password"
    assert bad_pwd.status_code == 401
    assert bad_pwd.json()["detail"] == "Invalid email or password"
    assert ok_admin.status_code == 200
    assert ok_admin.json()["platform_role"] == "ADMIN"

    messages = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "no account found" in messages
    assert "password mismatch" in messages
    assert "WrongPassword999!" not in messages
