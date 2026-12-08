"""Configuration settings management for ABC Shield AI/RAG module.

Loads environment variables via pydantic-settings with safe defaults.
Resolves database and data paths deterministically relative to the package root.
"""

from pathlib import Path
from typing import Optional
from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Deterministic package root independent of working directory
ROOT_DIR = Path(__file__).resolve().parent.parent


class AppSettings(BaseSettings):
    """Application-wide configuration settings."""

    # Environment
    environment: str = "development"
    log_level: str = "INFO"

    # Paths (deterministically resolved relative to project root)
    project_root: Path = ROOT_DIR
    data_raw_dir: Path = ROOT_DIR / "data" / "raw"
    data_processed_dir: Path = ROOT_DIR / "data" / "processed"

    # Knowledge Base / Staging vs Production
    # "canonical" points to the prepared 25-record corpus in staging (default for Fast-Track handover)
    # "legacy" points to the original 15-record corpus in data/processed
    rag_knowledge_base_mode: str = "canonical"
    rag_corpus_mode: Optional[str] = None
    canonical_chroma_persist_dir: Path = (
        ROOT_DIR / "data" / "staging" / "madhesh_handover" / "step6" / "chroma_db"
    )
    canonical_chroma_collection_name: str = "canonical_regulatory_records"
    legacy_chroma_persist_dir: Path = ROOT_DIR / "data" / "processed" / "chroma_db"
    legacy_chroma_collection_name: str = "regulatory_records"

    # Active ChromaDB configuration (defaults to canonical for Fast-Track handover)
    chroma_persist_dir: Path = (
        ROOT_DIR / "data" / "staging" / "madhesh_handover" / "step6" / "chroma_db"
    )
    chroma_collection_name: str = "canonical_regulatory_records"

    # Separate persistent store for tenant/project-specific documents
    tenant_chroma_persist_dir: Path = ROOT_DIR / "data" / "tenant_chroma_db"
    tenant_chroma_collection_name: str = "tenant_project_documents"

    # Persistent SQLite store for AI/RAG Human Review Queue records
    human_review_db_path: Path = ROOT_DIR / "data" / "human_review_queue.sqlite3"

    # Persistent SQLite store for project purge fences and internal nonce replay protection
    purge_fence_db_path: Path = ROOT_DIR / "data" / "purge_fence.sqlite3"

    # Internal signed-request authentication configuration (matches Main Backend gateway)
    require_service_auth: bool = True
    internal_service_secret: Optional[str] = None
    internal_service_key_id: str = "k1"
    internal_service_previous_secrets: Optional[str] = None
    internal_service_allowed_ids: str = "finreg-backend-gateway"
    internal_timestamp_skew_seconds: int = 300

    # Embedding
    embedding_model_name: str = "all-MiniLM-L6-v2"

    # LLM Settings
    # Default becomes "openai" automatically when OPENAI_API_KEY / LLM_API_KEY is supplied,
    # or in staging/production (fail-closed if key is absent); offline development defaults to "mock".
    llm_provider: Optional[str] = None  # "openai", "azure", "ollama", "mock"
    openai_api_key: Optional[str] = Field(None, repr=False)
    llm_api_key: Optional[str] = Field(None, repr=False)
    llm_model_name: str = "gpt-4o-mini"
    llm_base_url: Optional[str] = None
    llm_temperature: float = 0.0
    llm_timeout_seconds: float = 30.0
    llm_max_retries: int = 2
    llm_retry_backoff_seconds: float = 0.5

    # Retrieval
    retrieval_top_k: int = 5
    min_similarity_score: float = 0.35

    # API Settings (Default port 8001 for AI/RAG microservice)
    api_host: str = "127.0.0.1"
    api_port: int = 8001
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ]
    query_max_length: int = 2000

    @field_validator(
        "canonical_chroma_persist_dir",
        "legacy_chroma_persist_dir",
        "chroma_persist_dir",
        "tenant_chroma_persist_dir",
        "human_review_db_path",
        "purge_fence_db_path",
        "data_raw_dir",
        "data_processed_dir",
        mode="after",
    )
    @classmethod
    def _resolve_paths(cls, v: Path) -> Path:
        """Resolve path relative to package root if given as a relative path."""
        if not v.is_absolute():
            return (ROOT_DIR / v).resolve()
        return v.resolve()

    @property
    def resolved_llm_api_key(self) -> Optional[str]:
        """Return configured OpenAI/LLM API key without exposing it in repr."""
        for candidate in (self.openai_api_key, self.llm_api_key):
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()
        return None

    @model_validator(mode="after")
    def _resolve_default_llm_provider(self) -> "AppSettings":
        """Select OpenAI when a key is supplied or in non-dev environments; mock only for offline dev."""
        explicit = self.llm_provider.strip().lower() if isinstance(self.llm_provider, str) and self.llm_provider.strip() else None
        if explicit is not None:
            self.llm_provider = explicit
            return self

        env = (self.environment or "development").strip().lower()
        if self.resolved_llm_api_key or env in ("production", "staging"):
            self.llm_provider = "openai"
        else:
            self.llm_provider = "mock"
        return self

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )


settings = AppSettings()
