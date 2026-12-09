import os
from typing import List, Union
from pydantic import AnyHttpUrl, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_backend_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_backend_env = os.path.join(_backend_dir, ".env")

_DEV_ONLY_RAG_INTERNAL_SECRET = "finreg-dev-only-internal-hmac-secret-change-in-production-32b"

class Settings(BaseSettings):
    PROJECT_NAME: str = "FinRegTech Shipyard - FCC Project Cockpit"
    API_V1_STR: str = "/api/v1"
    ENVIRONMENT: str = "development"
    PORT: int = 8000
    HOST: str = "127.0.0.1"

    DATABASE_URL: str
    TEST_DATABASE_URL: str | None = None
    SQLITE_FALLBACK_URL: str = "sqlite:///./finregtech_dev.db"

    SECRET_KEY: str
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 480

    CORS_ORIGINS: Union[List[str], str] = [
        "https://shipyard.cyveraid.com",
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:3000",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5174",
        "http://127.0.0.1:3000",
    ]

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: Union[List[str], str]) -> List[str]:
        if isinstance(v, str):
            raw = v.strip()
            if raw.startswith("["):
                import json
                parsed = json.loads(raw)
                return [str(item).strip() for item in parsed if str(item).strip()]
            return [item.strip() for item in raw.split(",") if item.strip()]
        if isinstance(v, list):
            return [str(item).strip() for item in v if str(item).strip()]
        return []

    # AI/RAG Microservice Integration & Internal Service Security
    RAG_SERVICE_URL: str = "http://127.0.0.1:8001"
    RAG_SERVICE_TIMEOUT_SECONDS: float = 120.0
    RAG_REQUIRE_SERVICE_AUTH: bool = True
    RAG_INTERNAL_SERVICE_ID: str = "finreg-backend-gateway"
    RAG_INTERNAL_KEY_ID: str = "k1"
    RAG_INTERNAL_SERVICE_SECRET: str = _DEV_ONLY_RAG_INTERNAL_SECRET
    RAG_MAX_INLINE_AUTHZ_DOCS: int = 2000
    RAG_MAX_PROJECT_AUTHZ_DOCS: int = 20000
    RAG_MAX_REQUEST_BODY_BYTES: int = 1_048_576
    RAG_GRANT_TTL_SECONDS: int = 15
    RAG_RECONCILER_ENABLED: bool = True
    RAG_RECONCILER_INTERVAL_SECONDS: int = 15
    RAG_RECONCILER_MAX_BACKOFF_SECONDS: int = 300

    # Security & Rate Limiting Configurations (Phase 1 Hardening)
    RATE_LIMIT_ENABLED: bool = True
    RATE_LIMIT_TRUST_PROXY_HEADERS: bool = False
    RATE_LIMIT_TRUSTED_PROXIES: List[str] = ["127.0.0.1", "::1", "testclient"]
    RATE_LIMIT_LOGIN_MAX: int = 10
    RATE_LIMIT_LOGIN_WINDOW_SECONDS: int = 60
    RATE_LIMIT_REGISTER_MAX: int = 10
    RATE_LIMIT_REGISTER_WINDOW_SECONDS: int = 60
    RATE_LIMIT_PASSWORD_RESET_MAX: int = 5
    RATE_LIMIT_PASSWORD_RESET_WINDOW_SECONDS: int = 60
    RATE_LIMIT_AI_QUERY_MAX: int = 30
    RATE_LIMIT_AI_QUERY_WINDOW_SECONDS: int = 60

    model_config = SettingsConfigDict(
        env_file=[_backend_env, ".env"],
        env_file_encoding="utf-8",
        extra="ignore"
    )

    @field_validator("RAG_INTERNAL_SERVICE_SECRET")
    @classmethod
    def validate_rag_internal_secret(cls, v: str, info) -> str:
        secret = (v or "").strip()
        if len(secret) < 32:
            raise ValueError("RAG_INTERNAL_SERVICE_SECRET must be at least 32 characters.")
        env = str(info.data.get("ENVIRONMENT", "development")).strip().lower()
        if env in ("production", "staging") and secret == _DEV_ONLY_RAG_INTERNAL_SECRET:
            raise ValueError(
                f"{env.capitalize()} requires explicit RAG_INTERNAL_SERVICE_SECRET (dev default rejected)."
            )
        return secret

    @field_validator("DATABASE_URL")
    @classmethod
    def validate_database_url(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("DATABASE_URL must be provided via environment or .env file.")
        return v.strip()

    @field_validator("SECRET_KEY")
    @classmethod
    def validate_secret_key(cls, v: str) -> str:
        if not v or len(v.strip()) < 32:
            raise ValueError("SECRET_KEY must be configured with at least 32 cryptographically secure characters.")
        insecure_fallbacks = [
            "finregtech-shipyard-secret-key-change-in-production-min-32-bytes",
            "secret",
            "changeme",
        ]
        if v.strip() in insecure_fallbacks:
            raise ValueError("Insecure default SECRET_KEY detected. A cryptographically secure secret must be configured.")
        return v.strip()

settings = Settings()
