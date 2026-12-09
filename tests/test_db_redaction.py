"""Regression tests verifying database passwords are redacted across startup errors and health checks."""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.db.session import create_db_engine, redact_db_url, sanitize_db_error
from app.main import app


def test_redact_db_url_and_error_preserve_diagnostics_without_password():
    raw = "postgresql://finreg_app:SuperSecretPass99!@localhost:5432/FinRegTech%20ShipYard"
    redacted = redact_db_url(raw)
    assert "SuperSecretPass99!" not in redacted
    assert "localhost:5432" in redacted
    assert "FinRegTech ShipYard" in redacted
    assert "finreg_app:***@localhost:5432" in redacted

    err_msg = sanitize_db_error(
        f"connection to server failed for postgresql://finreg_app:SuperSecretPass99!@localhost:5432/finregtech_dev "
        f"(password=InlineSecret42)"
    )
    assert "SuperSecretPass99!" not in err_msg
    assert "InlineSecret42" not in err_msg
    assert "finreg_app:***@localhost:5432/finregtech_dev" in err_msg
    assert "password=***" in err_msg


def test_create_db_engine_startup_failure_never_leaks_password(monkeypatch):
    fake_secret = "SecretStartupPass#2026"
    fake_url = f"postgresql://finreg_app:{fake_secret}@127.0.0.1:59999/finregtech_dev"
    monkeypatch.setattr(settings, "DATABASE_URL", fake_url)
    monkeypatch.setenv("ALLOW_SQLITE_FALLBACK", "false")

    with patch(
        "app.db.session.create_engine",
        side_effect=RuntimeError(f"could not connect using {fake_url}"),
    ):
        with pytest.raises(RuntimeError) as exc_info:
            create_db_engine()

    err_text = str(exc_info.value)
    assert fake_secret not in err_text
    assert "finregtech_dev" in err_text
    assert "127.0.0.1:59999" in err_text


def test_health_endpoint_includes_database_name_and_masks_error_credentials(monkeypatch):
    fake_secret = "HealthLeakCheck#2026"
    fake_url = f"postgresql://finreg_app:{fake_secret}@127.0.0.1:59999/FinRegTech%20ShipYard"
    monkeypatch.setattr(settings, "DATABASE_URL", fake_url)

    client = TestClient(app)
    with patch("app.db.session.engine.connect", side_effect=RuntimeError(f"connect error {fake_url}")):
        res = client.get("/health")

    assert res.status_code == 200
    body = res.json()
    assert body["database"]["database_name"] == "FinRegTech ShipYard"
    assert "unreachable:" in body["database"]["status"]
    assert fake_secret not in body["database"]["status"]
