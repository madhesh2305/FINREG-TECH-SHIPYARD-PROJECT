import uuid
from datetime import datetime, timezone
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings, _DEV_ONLY_RAG_INTERNAL_SECRET
from app.core.security import compute_token_signature, decode_access_token, revoke_token
from app.models.identity import RevokedToken, User


def _register_and_headers(client: TestClient, full_name: str, role: str, org: str = "UAT Org"):
    email = f"uat_{role.lower()}_{uuid.uuid4().hex[:8]}@example.com"
    resp = client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "StrongUatPassword123!",
            "full_name": full_name,
            "role": role,
            "organization": org,
        },
    )
    assert resp.status_code in (200, 201), f"Register failed for {role}: {resp.text}"
    data = resp.json()
    return {
        "email": email,
        "user_id": data["user_id"],
        "token": data["access_token"],
        "headers": {"Authorization": f"Bearer {data['access_token']}"},
    }


def test_cors_staging_origin_and_config_fail_closed(client: TestClient):
    preflight = client.options(
        "/api/v1/projects",
        headers={
            "Origin": "https://shipyard.cyveraid.com",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization,Content-Type",
        },
    )
    assert preflight.status_code == 200, preflight.text
    assert preflight.headers.get("access-control-allow-origin") == "https://shipyard.cyveraid.com"

    try:
        Settings(
            ENVIRONMENT="staging",
            DATABASE_URL="postgresql://user:pass@localhost:5432/finregtech_staging",
            SECRET_KEY="a" * 40,
            RAG_INTERNAL_SERVICE_SECRET=_DEV_ONLY_RAG_INTERNAL_SECRET,
        )
        raise AssertionError("Expected Settings to reject dev HMAC secret in staging")
    except ValueError as exc:
        assert "RAG_INTERNAL_SERVICE_SECRET" in str(exc)

    parsed = Settings(
        ENVIRONMENT="staging",
        DATABASE_URL="postgresql://user:pass@localhost:5432/finregtech_staging",
        SECRET_KEY="x" * 40,
        RAG_INTERNAL_SERVICE_SECRET="y" * 40,
        CORS_ORIGINS="https://shipyard.cyveraid.com, http://localhost:5173",
    )
    assert parsed.CORS_ORIGINS == ["https://shipyard.cyveraid.com", "http://localhost:5173"]


def test_admin_roles_endpoint_and_legacy_route_status(
    client: TestClient, admin_auth_headers: dict, builder_auth_headers: dict
):
    admin_roles = client.get("/api/v1/admin/roles", headers=admin_auth_headers)
    assert admin_roles.status_code == 200, admin_roles.text
    role_names = {r["name"] for r in admin_roles.json()}
    assert {"ADMIN", "BUILDER", "ADVISOR"}.issubset(role_names)

    non_admin = client.get("/api/v1/admin/roles", headers=builder_auth_headers)
    assert non_admin.status_code == 403

    legacy_missing = client.get("/api/v1/admin/roles-permissions", headers=admin_auth_headers)
    assert legacy_missing.status_code == 404


def test_eu_jurisdiction_source_filtering(client: TestClient, builder_auth_headers: dict):
    eu_short = client.get("/api/v1/regulatory/sources?jurisdiction=EU", headers=builder_auth_headers)
    eu_full = client.get("/api/v1/regulatory/sources?jurisdiction=European%20Union", headers=builder_auth_headers)
    assert eu_short.status_code == 200
    assert eu_full.status_code == 200
    assert eu_short.json()["total"] > 0
    assert eu_short.json()["total"] == eu_full.json()["total"]


def test_duplicate_and_concurrent_logout_revocation_no_jti_collision(client: TestClient, db: Session):
    user_info = _register_and_headers(client, "Logout Test User", "BUILDER")
    token = user_info["token"]
    headers = user_info["headers"]

    # 1. First logout succeeds
    r1 = client.post("/api/v1/auth/logout", headers=headers)
    assert r1.status_code == 200, r1.text

    # 2. Repeated logout with same token is handled safely (either 200 idempotent or clean 401 token-revoked, never 500)
    r2 = client.post("/api/v1/auth/logout", headers=headers)
    assert r2.status_code in (200, 401), r2.text

    # 3. Direct concurrency race simulation: token has existing DB jti row while caller tries to revoke concurrently
    user_info_race = _register_and_headers(client, "Race Logout User", "BUILDER")
    race_token = user_info_race["token"]
    payload = decode_access_token(race_token)
    assert payload and payload.get("jti")
    sig = compute_token_signature(race_token)

    # Pre-insert matching jti under a DIFFERENT token_signature to mimic cross-worker/same-jti IntegrityError path
    user_row = db.query(User).filter(User.user_id == user_info_race["user_id"]).first()
    existing_row = db.query(RevokedToken).filter(RevokedToken.jti == payload["jti"]).first()
    if not existing_row:
        db.add(
            RevokedToken(
                jti=payload["jti"],
                token_signature=f"other-sig-{sig[:20]}",
                revoked_at=datetime.now(timezone.utc),
                expires_at=datetime.fromtimestamp(payload["exp"], timezone.utc),
            )
        )
        db.commit()

    # Must handle IntegrityError in nested savepoint cleanly without rolling back or raising
    revoke_token(race_token, db, user=user_row)

    # 4. Reusing revoked token rejects with 401
    me_resp = client.get("/api/v1/users/me", headers=user_info_race["headers"])
    assert me_resp.status_code == 401


def test_uat_alphanumeric_project_invitation_advice_acceptance_and_audit_flow(
    client: TestClient, admin_auth_headers: dict
):
    zendaya = _register_and_headers(client, "Zendaya UAT", "BUILDER", "ShipYard Test")
    robert = _register_and_headers(client, "Robert UAT", "ADVISOR", "Downey Partners")

    uid = uuid.uuid4().hex[:6].upper()
    pcode = f"PRJ-4F{uid[:4]}"

    create_proj = client.post(
        "/api/v1/projects",
        headers=zendaya["headers"],
        json={
            "project_name": f"UAT Staging Project {uid}",
            "project_code": pcode,
            "description": "Verification project for alphanumeric code mapping and advisor flow.",
            "jurisdiction": "United Kingdom",
            "regulatory_scope": "UK AML / FCA Systems & Controls",
            "objectives": "Verify invitation, advice, acceptance, progress, and audit trail.",
        },
    )
    assert create_proj.status_code == 201, create_proj.text
    proj_data = create_proj.json()
    assert proj_data["project_code"] == pcode

    try:
        # Check project resolution by alphanumeric code
        get_proj = client.get(f"/api/v1/projects/{pcode}", headers=zendaya["headers"])
        assert get_proj.status_code == 200
        assert get_proj.json()["project_id"] == proj_data["project_id"]

        # Uninvited Advisor gets 403 on advice submission and 403 on invitation listing
        pre_advice = client.post(
            f"/api/v1/projects/{pcode}/advice",
            headers=robert["headers"],
            json={
                "title": "Premature Advice",
                "advice_text": "Should be rejected before acceptance.",
                "recommendation": "Reject cleanly with 403.",
            },
        )
        assert pre_advice.status_code == 403

        pre_inv_list = client.get(f"/api/v1/projects/{pcode}/advisor-invitations", headers=robert["headers"])
        assert pre_inv_list.status_code == 403

        # Zendaya invites Robert
        inv_resp = client.post(
            f"/api/v1/projects/{pcode}/advisor-invitations",
            headers=zendaya["headers"],
            json={"advisor_email": robert["email"], "access_level": "REGULATORY", "expiry_days": 7},
        )
        assert inv_resp.status_code == 201, inv_resp.text
        inv_id = inv_resp.json()["invitation_id"]

        # Zendaya lists invitations and sees PENDING
        builder_invs = client.get(f"/api/v1/projects/{pcode}/advisor-invitations", headers=zendaya["headers"])
        assert builder_invs.status_code == 200
        assert any(i["invitation_id"] == inv_id and i["invitation_status"] == "PENDING" for i in builder_invs.json())

        # Robert sees invitation in his inbox and accepts it
        inbox = client.get("/api/v1/advisors/me/invitations", headers=robert["headers"])
        assert inbox.status_code == 200
        assert any(i["invitation_id"] == inv_id for i in inbox.json())

        acc = client.post(f"/api/v1/advisors/me/invitations/{inv_id}/accept", headers=robert["headers"])
        assert acc.status_code == 200, acc.text
        assert acc.json()["invitation_status"] == "ACCEPTED"

        # Zendaya refreshes invitations and sees ACCEPTED
        builder_invs_after = client.get(f"/api/v1/projects/{pcode}/advisor-invitations", headers=zendaya["headers"])
        assert builder_invs_after.status_code == 200
        assert any(
            i["invitation_id"] == inv_id and i["invitation_status"] == "ACCEPTED"
            for i in builder_invs_after.json()
        )

        # Even AFTER acceptance, Robert (ADVISOR) is still denied Builder-only invitation management (403)
        post_accept_inv_list = client.get(
            f"/api/v1/projects/{pcode}/advisor-invitations",
            headers=robert["headers"],
        )
        assert post_accept_inv_list.status_code == 403

        # Robert submits advice using PRJ-4F... project_code -> succeeds with backend integer ID
        adv_resp = client.post(
            f"/api/v1/projects/{pcode}/advice",
            headers=robert["headers"],
            json={
                "title": f"REQ-001 Test Advice {uid}",
                "advice_text": "Verify audit logging controls under SYSC 6.1.1R.",
                "recommendation": "Enable immutable transaction & access log monitoring.",
                "assumptions": "Staging UAT verification scope.",
                "advice_status": "SUBMITTED",
            },
        )
        assert adv_resp.status_code == 201, adv_resp.text
        advice_id = adv_resp.json()["advice_id"]
        assert isinstance(advice_id, int) and advice_id > 0

        proj_after_submit = client.get(f"/api/v1/projects/{pcode}", headers=zendaya["headers"]).json()
        assert proj_after_submit["progress"] > 0

        # Non-existent JS timestamp advice ID returns 404 cleanly
        fake_patch = client.patch(
            f"/api/v1/projects/{pcode}/advice/1796039046065",
            headers=zendaya["headers"],
            json={"advice_status": "ACCEPTED"},
        )
        assert fake_patch.status_code == 404

        # Zendaya accepts persisted advice -> REVIEWED / Accepted + progress increases
        acc_advice = client.patch(
            f"/api/v1/projects/{pcode}/advice/{advice_id}",
            headers=zendaya["headers"],
            json={"advice_status": "ACCEPTED"},
        )
        assert acc_advice.status_code == 200, acc_advice.text
        assert acc_advice.json()["advice_status"] == "REVIEWED"
        assert acc_advice.json()["display_status"] == "Accepted"

        proj_after_accept = client.get(f"/api/v1/projects/{pcode}", headers=zendaya["headers"]).json()
        assert proj_after_accept["progress"] > proj_after_submit["progress"]

        # Verify audit events persisted on project trail & admin audit log
        proj_audit = client.get(f"/api/v1/projects/{pcode}/audit-events", headers=zendaya["headers"])
        assert proj_audit.status_code == 200
        ev_types = {e["event_type"] for e in proj_audit.json()}
        assert {"PROJECT_CREATED", "ADVISOR_INVITED", "ADVISOR_ACCEPTED", "ADVICE_SUBMITTED", "ADVICE_ACCEPTED"}.issubset(
            ev_types
        )

        admin_audit = client.get("/api/v1/admin/audit-events", headers=admin_auth_headers)
        assert admin_audit.status_code == 200
        assert any(
            e.get("event_type") == "ADVICE_ACCEPTED" and e.get("entity_id") == advice_id
            for e in admin_audit.json()
        )
    finally:
        client.delete(f"/api/v1/projects/{pcode}", headers=zendaya["headers"])
