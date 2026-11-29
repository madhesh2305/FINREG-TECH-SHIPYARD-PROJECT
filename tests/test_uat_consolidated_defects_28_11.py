"""Regression tests for FinRegTech ShipYard UAT Consolidated Findings (28.11.26)."""

import io
import uuid
from unittest.mock import MagicMock, patch

import httpx
import pypdf
from fastapi.testclient import TestClient

from tests.test_uat_backend_packages import _register_and_login


def _make_valid_pdf_bytes(title: str = "UAT Regulatory Source") -> bytes:
    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.add_metadata({"/Title": title})
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def test_reg01_regulatory_source_document_upload_download_and_reference_only(
    client: TestClient,
    admin_auth_headers: dict,
    builder_auth_headers: dict,
    monkeypatch,
    tmp_path,
):
    """
    REG-01:
    - Reference-only source exposes has_stored_document=False, document_storage_status='REFERENCE_ONLY', and GET /document returns 404.
    - Admin upload of a valid PDF stores the file, sets has_stored_document=True, logs SOURCE_DOCUMENT_UPLOADED,
      and allows authorized Download / Open via GET /regulatory/sources/{id}/document.
    - Spoofed non-PDF files are rejected cleanly with 422.
    """
    monkeypatch.setenv("REGULATORY_UPLOAD_DIR", str(tmp_path))
    uid = uuid.uuid4().hex[:6]

    create_resp = client.post(
        "/api/v1/regulatory/sources",
        headers=admin_auth_headers,
        json={
            "source_title": f"JMLSG CDD Guidance UAT-{uid}",
            "issuing_authority": "JMLSG",
            "jurisdiction": "UK",
            "source_url": "https://www.jmlsg.org.uk/guidance/current-guidance/",
            "document_name": "jmlsg-part-1-cdd.pdf",
            "version_label": "2026 Revision",
            "publication_date": "2026-11-01",
            "topic": "CDD & Risk Assessment",
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    src = create_resp.json()
    sid = src["source_id"]

    assert src["has_stored_document"] is False
    assert src["document_download_url"] is None
    assert src["document_storage_status"] == "REFERENCE_ONLY"

    # Reference-only source must fail honestly with 404 when attempting download
    missing_doc = client.get(f"/api/v1/regulatory/sources/{sid}/document", headers=admin_auth_headers)
    assert missing_doc.status_code == 404

    # Non-admin upload must be rejected (403)
    pdf_bytes = _make_valid_pdf_bytes(f"JMLSG-{uid}")
    forbid = client.post(
        f"/api/v1/regulatory/sources/{sid}/document",
        headers=builder_auth_headers,
        files={"file": ("jmlsg-part-1-cdd.pdf", pdf_bytes, "application/pdf")},
    )
    assert forbid.status_code == 403

    # Invalid / spoofed PDF payload rejected with 422
    spoof = client.post(
        f"/api/v1/admin/regulatory-sources/{sid}/document",
        headers=admin_auth_headers,
        files={"file": ("spoof.pdf", b"not-actually-a-pdf-payload", "application/pdf")},
    )
    assert spoof.status_code == 422

    # Valid ADMIN upload succeeds and sets storage metadata
    upload = client.post(
        f"/api/v1/admin/regulatory-sources/{sid}/document",
        headers=admin_auth_headers,
        files={"file": ("jmlsg-part-1-cdd.pdf", pdf_bytes, "application/pdf")},
    )
    assert upload.status_code == 200, upload.text
    uploaded = upload.json()
    assert uploaded["has_stored_document"] is True
    assert uploaded["document_storage_status"] == "STORED"
    assert uploaded["document_download_url"] == f"/api/v1/regulatory/sources/{sid}/document"
    assert uploaded["document_name"] == "jmlsg-part-1-cdd.pdf"

    # Authorized user can open inline or download as attachment
    dl = client.get(f"/api/v1/regulatory/sources/{sid}/document?download=true", headers=builder_auth_headers)
    assert dl.status_code == 200
    assert dl.headers["content-type"].startswith("application/pdf")
    assert "attachment" in dl.headers.get("content-disposition", "").lower()
    assert dl.content.startswith(b"%PDF")

    # Audit log captures SOURCE_DOCUMENT_UPLOADED
    aud = client.get("/api/v1/admin/audit-events?limit=200", headers=admin_auth_headers)
    assert aud.status_code == 200
    assert any(
        ev["event_type"] == "SOURCE_DOCUMENT_UPLOADED" and ev["entity_id"] == sid
        for ev in aud.json()
    )


def test_reg02_and_retest05_eu_filter_and_pending_source_validation_rules(
    client: TestClient,
    admin_auth_headers: dict,
    builder_auth_headers: dict,
):
    """
    REG-02 & RETEST-05:
    - GET /regulatory-requirements returns EU sources and matches both 'EU' and 'European Union' filters.
    - Pending sources reported via approved_only=false show validationStatus='Review due', never 'Validated'.
    - Admin validation updates the source to APPROVED/VALIDATED and emits SOURCE_APPROVED in Admin Audit Logs (REG-03).
    """
    uid = uuid.uuid4().hex[:6]

    eu_all = client.get("/api/v1/regulatory-requirements", headers=builder_auth_headers)
    assert eu_all.status_code == 200
    eu_rows = [r for r in eu_all.json() if str(r["jurisdiction"]).strip() in ("EU", "European Union")]
    assert len(eu_rows) >= 1

    eu_filter = client.get(
        "/api/v1/regulatory-requirements?jurisdiction=European%20Union",
        headers=builder_auth_headers,
    )
    assert eu_filter.status_code == 200
    assert len(eu_filter.json()) == len(eu_rows)

    eu_code_filter = client.get(
        "/api/v1/regulatory-requirements?jurisdiction=EU",
        headers=builder_auth_headers,
    )
    assert eu_code_filter.status_code == 200
    assert len(eu_code_filter.json()) == len(eu_rows)

    # Register a new Pending EU source (RETEST-05)
    pending_src = client.post(
        "/api/v1/regulatory/sources",
        headers=admin_auth_headers,
        json={
            "source_title": f"EU AMLR Pending UAT {uid}",
            "issuing_authority": "EBA",
            "jurisdiction": "European Union",
            "source_url": "https://eur-lex.europa.eu/eli/reg/2023/1113/oj",
            "version_label": "Draft 2026",
            "publication_date": "2026-11-15",
            "topic": "Travel Rule",
        },
    )
    assert pending_src.status_code == 201, pending_src.text
    sid = pending_src.json()["source_id"]

    # Must not appear in approved_only=true builder library while pending
    approved_lib = client.get("/api/v1/regulatory-requirements", headers=builder_auth_headers)
    assert all(r["source_id"] != sid for r in approved_lib.json())

    # When querying approved_only=false, pending source is labeled 'Review due', never 'Validated'
    full_lib = client.get("/api/v1/regulatory-requirements?approved_only=false", headers=builder_auth_headers)
    pending_item = next(r for r in full_lib.json() if r["source_id"] == sid)
    assert pending_item["validationStatus"] == "Review due"

    # Cannot link project requirement while source is pending
    req_attempt = client.post(
        "/api/v1/projects/1/requirements",
        headers=builder_auth_headers,
        json={
            "source_id": sid,
            "requirement_code": f"REQ-PEND-{uid.upper()}",
            "requirement_title": "Pending Source Requirement",
            "requirement_text": "Should fail while source is pending.",
        },
    )
    assert req_attempt.status_code == 422

    # Admin approves the source via admin validation endpoint (REG-03)
    val_resp = client.patch(
        f"/api/v1/admin/regulatory-sources/{sid}/validate",
        headers=admin_auth_headers,
        json={"decision": "APPROVED", "reason": "Verified official EUR-Lex text."},
    )
    assert val_resp.status_code == 200, val_resp.text
    assert val_resp.json()["validation_state"] == "APPROVED"

    # Confirm SOURCE_APPROVED appears in /admin/audit-events with rich metadata
    audit_resp = client.get("/api/v1/admin/audit-events?limit=200", headers=admin_auth_headers)
    assert audit_resp.status_code == 200
    ev = next(
        x for x in audit_resp.json()
        if x["event_type"] == "SOURCE_APPROVED" and x["entity_id"] == sid
    )
    assert ev["entity_type"] == "REGULATORY_SOURCE"
    assert ev["eventCategory"] == "Regulatory Governance"
    assert f"SRC-{sid:03d}" in ev["affectedResource"]
    assert ev["actor_email"] is not None


def test_retest01_to_04_summary_delete_advisor_cancel_and_counts(
    client: TestClient,
    admin_auth_headers: dict,
):
    """
    RETEST-01: /projects/summary active_projects agrees with GET /projects count.
    RETEST-02: Removing a disposable project removes it from list & summary and records PROJECT_DELETED in /admin/audit-events.
    RETEST-03 & RETEST-04: Advisor cancellation revokes access across refresh; /advisor-summary distinguishes counts cleanly.
    """
    builder = _register_and_login(client, "BUILDER", "retest_bld")
    advisor = _register_and_login(client, "ADVISOR", "retest_adv")
    uid = uuid.uuid4().hex[:6].upper()

    # Create a disposable project
    create_p = client.post(
        "/api/v1/projects",
        headers=builder["headers"],
        json={
            "project_name": f"UAT Retest Project {uid}",
            "project_code": f"PRJ-UAT-{uid}",
            "description": "Disposable verification project",
            "jurisdiction": "UK",
            "regulatory_scope": "MLR 2017",
        },
    )
    assert create_p.status_code == 201, create_p.text
    pid = create_p.json()["project_id"]

    # RETEST-01: Project list and summary must agree
    plist = client.get("/api/v1/projects", headers=builder["headers"]).json()
    psum = client.get("/api/v1/projects/summary", headers=builder["headers"]).json()
    active_list_count = sum(1 for p in plist if p["status"] == "ACTIVE")
    assert psum["active_projects"] == active_list_count
    assert psum["active_projects"] >= 1

    # Invite advisor -> Accept -> Inspect counts -> Cancel -> Verify revocation
    inv_resp = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations",
        headers=builder["headers"],
        json={"advisor_email": advisor["email"], "access_level": "REGULATORY"},
    )
    assert inv_resp.status_code == 201, inv_resp.text
    inv_id = inv_resp.json()["invitation_id"]

    # RETEST-04 before accept: 0 active, 1 pending, 1/2 occupied slots
    slot_sum1 = client.get(f"/api/v1/projects/{pid}/advisor-summary", headers=builder["headers"]).json()
    assert slot_sum1["active_advisors_count"] == 0
    assert slot_sum1["pending_invitations_count"] == 1
    assert slot_sum1["occupied_advisor_slots"] == 1
    assert slot_sum1["max_advisors"] == 2
    assert slot_sum1["directory_advisors_count"] >= 0

    acc = client.post(
        f"/api/v1/projects/{pid}/advisor-invitations/{inv_id}/accept",
        headers=advisor["headers"],
    )
    assert acc.status_code == 200
    assert any(p["project_id"] == pid for p in client.get("/api/v1/projects", headers=advisor["headers"]).json())

    # Cancel accepted invitation via DELETE (RETEST-03)
    canc = client.delete(
        f"/api/v1/projects/{pid}/advisor-invitations/{inv_id}",
        headers=builder["headers"],
    )
    assert canc.status_code == 200
    assert canc.json()["invitation_status"] == "REVOKED"

    # Advisor loses project access across refresh
    adv_projects_after = client.get("/api/v1/projects", headers=advisor["headers"]).json()
    assert all(p["project_id"] != pid for p in adv_projects_after)

    # Delete disposable project (RETEST-02)
    del_resp = client.delete(f"/api/v1/projects/{pid}", headers=builder["headers"])
    assert del_resp.status_code == 200

    plist_after = client.get("/api/v1/projects", headers=builder["headers"]).json()
    psum_after = client.get("/api/v1/projects/summary", headers=builder["headers"]).json()
    assert all(p["project_id"] != pid for p in plist_after)
    assert psum_after["active_projects"] == sum(1 for p in plist_after if p["status"] == "ACTIVE")

    aud_after = client.get("/api/v1/admin/audit-events?limit=200", headers=admin_auth_headers).json()
    del_evt = next(
        e for e in aud_after
        if e["event_type"] == "PROJECT_DELETED" and e["entity_id"] == pid
    )
    assert del_evt["eventCategory"] == "Project Lifecycle"
    assert f"PRJ-UAT-{uid}" in del_evt["affectedResource"]


def test_rag01_offline_fallback_marker_and_503(client: TestClient, builder_auth_headers: dict):
    """
    RAG-01:
    - When port 8001 is unreachable, /rag/health reports status='degraded',
      POST /rag/analyze fails with 503 Service Unavailable,
      and POST /compare marks any offline fallback explicitly with is_fallback=True.
    """
    with patch("app.services.rag_service.httpx.Client") as mock_client_cls:
        mock_instance = MagicMock()
        mock_instance.__enter__.return_value = mock_instance
        mock_instance.get.side_effect = httpx.ConnectError("Connection refused on http://127.0.0.1:8001")
        mock_instance.post.side_effect = httpx.ConnectError("Connection refused on http://127.0.0.1:8001")
        mock_client_cls.return_value = mock_instance

        health = client.get("/api/v1/rag/health")
        assert health.status_code == 200
        assert health.json()["status"] == "degraded"
        assert health.json()["rag_microservice"]["status"] == "unreachable"

        analyze = client.post(
            "/api/v1/rag/analyze",
            headers=builder_auth_headers,
            json={"query": "What are the customer due diligence verification timelines under MLR 2017?", "projectId": None},
        )
        assert analyze.status_code == 503

        comp = client.post(
            "/api/v1/compare",
            headers=builder_auth_headers,
            json={"project_id": "PRJ-ABC-001", "advisor_1_id": "ADV-101", "advisor_2_id": "ADV-102"},
        )
        assert comp.status_code == 200
        assert comp.json()["is_fallback"] is True
        assert comp.json()["source_mode"] == "OFFLINE_FALLBACK"
