from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app


def _ensure_advisor_member(client: TestClient, builder_auth_headers: dict):
    resp = client.post(
        "/api/v1/projects/1/members",
        json={"user_id": 2, "service_role": "LEGAL", "service_scope": "LEGAL_ADVICE_SUPPORT"},
        headers=builder_auth_headers,
    )
    assert resp.status_code in (201, 409)


def test_unhandled_500_includes_cors_headers_for_allowed_origin(
    monkeypatch,
    builder_auth_headers: dict,
):
    """Unhandled exceptions inside route handlers must still include CORS headers so browsers read 500 instead of Failed to fetch."""
    allowed_origin = settings.CORS_ORIGINS[0] if settings.CORS_ORIGINS else "http://localhost:5173"

    def _boom(*args, **kwargs):
        raise RuntimeError("Simulated unhandled database failure")

    monkeypatch.setattr("app.api.v1.advice.list_project_advice", _boom)

    no_raise_client = TestClient(app, raise_server_exceptions=False)
    resp = no_raise_client.get(
        "/api/v1/projects/1/advice",
        headers={**builder_auth_headers, "Origin": allowed_origin},
    )
    assert resp.status_code == 500
    assert resp.headers.get("access-control-allow-origin") == allowed_origin
    assert resp.headers.get("access-control-allow-credentials") == "true"


def test_advice_clarification_request_list_and_reply_flow(
    client: TestClient,
    builder_auth_headers: dict,
    advisor_auth_headers: dict,
    outsider_auth_headers: dict,
):
    _ensure_advisor_member(client, builder_auth_headers)

    advice_resp = client.post(
        "/api/v1/projects/1/advice",
        json={
            "title": "Sanctions Screening Governance",
            "advice_text": "Clarify threshold tuning governance before go-live.",
            "recommendation": "Establish quarterly back-testing.",
            "advice_status": "SUBMITTED",
            "source_links": [],
        },
        headers=advisor_auth_headers,
    )
    assert advice_resp.status_code == 201
    advice_id = advice_resp.json()["advice_id"]

    # Reject short clarification requests with 422
    bad_req = client.post(
        f"/api/v1/projects/1/advice/{advice_id}/clarifications",
        json={"message": "hi"},
        headers=builder_auth_headers,
    )
    assert bad_req.status_code == 422

    # Builder submits clarification request
    create_resp = client.post(
        f"/api/v1/projects/1/advice/{advice_id}/clarifications",
        json={"message": "Which fuzzy-matching score threshold aligns with FCA expectations?"},
        headers=builder_auth_headers,
    )
    assert create_resp.status_code == 201
    clarif = create_resp.json()
    cid = clarif["clarification_id"]
    assert clarif["status"] == "OPEN"
    assert "fuzzy-matching" in clarif["message"]

    # Outsider cannot read clarifications
    outsider_resp = client.get(
        f"/api/v1/projects/1/advice/{advice_id}/clarifications",
        headers=outsider_auth_headers,
    )
    assert outsider_resp.status_code == 403

    # Advisor replies to clarification request
    reply_resp = client.post(
        f"/api/v1/projects/1/advice/{advice_id}/clarifications/{cid}/reply",
        json={"reply": "Calibrate threshold around 85% with monthly precision/recall sign-off."},
        headers=advisor_auth_headers,
    )
    assert reply_resp.status_code == 200
    replied = reply_resp.json()
    assert replied["status"] == "REPLIED"
    assert "85%" in replied["reply"]

    # GET clarifications reflects persisted reply
    list_resp = client.get(
        f"/api/v1/projects/1/advice/{advice_id}/clarifications",
        headers=builder_auth_headers,
    )
    assert list_resp.status_code == 200
    items = list_resp.json()
    match = next((item for item in items if item["clarification_id"] == cid), None)
    assert match is not None
    assert match["status"] == "REPLIED"
    assert "85%" in match["response"]


def test_user_notifications_preferences_and_read_endpoints(
    client: TestClient,
    builder_auth_headers: dict,
):
    pref_resp = client.put(
        "/api/v1/users/me/notifications",
        json={"advice_alerts": True, "weekly_digest": False},
        headers=builder_auth_headers,
    )
    assert pref_resp.status_code == 200
    assert pref_resp.json()["success"] is True

    list_resp = client.get("/api/v1/users/me/notifications", headers=builder_auth_headers)
    assert list_resp.status_code == 200
    items = list_resp.json()
    assert isinstance(items, list)

    if items:
        first_id = items[0]["id"]
        mark_one = client.patch(
            f"/api/v1/users/me/notifications/{first_id}/read",
            headers=builder_auth_headers,
        )
        assert mark_one.status_code == 200
        assert mark_one.json()["is_read"] is True

        refreshed = client.get("/api/v1/users/me/notifications", headers=builder_auth_headers).json()
        matched = next((n for n in refreshed if n["id"] == first_id), None)
        assert matched is not None
        assert matched["is_read"] is True

    mark_all = client.post("/api/v1/users/me/notifications/read-all", headers=builder_auth_headers)
    assert mark_all.status_code == 200
    assert mark_all.json()["is_read"] is True
