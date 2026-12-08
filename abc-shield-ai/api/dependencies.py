"""Dependency injection and shared RAG component wiring for FastAPI backend.

Guarantees that EmbeddingManager, ChromaVectorStore, RegulatoryRetriever, and
GroundedGenerator are initialized once and reused across HTTP requests rather than
recreated on each call.
"""

from pathlib import Path
from typing import Optional
import logging

from fastapi import HTTPException, Request, status

from rag.generation.grounded_generator import GroundedGenerator
from rag.retrieval.retriever import RegulatoryRetriever
from rag.retrieval.vector_store import ChromaVectorStore
from rag.retrieval.embeddings import EmbeddingManager
from rag.conflict.conflict_detector import ConflictDetector
from rag.pipeline.human_review_store import HumanReviewStore
from rag.security.internal_auth import (
    CORPUS_PROJECT_TENANT_ONLY,
    InternalAuthContext,
    InternalAuthError,
    compute_grant_sha256,
    verify_internal_signed_request,
)
from rag.security.purge_fence import PurgeFenceRegistry
from config.settings import settings

logger = logging.getLogger(__name__)

_grounded_generator_instance: Optional[GroundedGenerator] = None
_tenant_vector_store_instance: Optional[ChromaVectorStore] = None
_human_review_store_instance: Optional[HumanReviewStore] = None
_purge_fence_registry_instance: Optional[PurgeFenceRegistry] = None

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _resolve_db_path(raw_path: Path | str) -> Path:
    """Resolve database path deterministically without creating directories or silent fallbacks.

    Resolves relative paths against PROJECT_ROOT independently of current working directory.
    """
    p = Path(raw_path)
    if not p.is_absolute():
        p = PROJECT_ROOT / p
    return p


def get_configured_vector_store() -> ChromaVectorStore:
    """Retrieve or initialize the ChromaVectorStore configured for the application.

    Supports 'canonical' (default, pointing to staged 25-vector canonical store)
    and 'legacy' (pointing to original 15-vector production store).
    Fails closed if the configured canonical persist directory does not exist or
    is incorrectly seeded, preventing silent fallback to empty or legacy indices.
    """
    mode = getattr(settings, "rag_knowledge_base_mode", "canonical").strip().lower()

    if mode == "canonical":
        raw_path = getattr(settings, "canonical_chroma_persist_dir", "data/staging/madhesh_handover/step6/chroma_db")
        persist_dir = _resolve_db_path(raw_path)
        collection_name = getattr(settings, "canonical_chroma_collection_name", "canonical_regulatory_records")
        if not persist_dir.exists():
            raise FileNotFoundError(
                f"Canonical ChromaDB persist directory '{persist_dir}' does not exist. "
                "Failing closed to prevent silent fallback to legacy production store."
            )
        store = ChromaVectorStore(persist_dir=persist_dir, collection_name=collection_name)
        stats = store.get_collection_stats()
        if stats["total_vectors"] < 25:
            raise RuntimeError(
                f"Canonical ChromaDB collection '{collection_name}' has insufficient vectors: "
                f"expected at least 25 vectors, found {stats['total_vectors']}."
            )
        return store
    elif mode == "legacy":
        raw_path = getattr(settings, "legacy_chroma_persist_dir", "data/processed/chroma_db")
        persist_dir = _resolve_db_path(raw_path)
        collection_name = getattr(settings, "legacy_chroma_collection_name", "regulatory_records")
        if not persist_dir.exists():
            raise FileNotFoundError(
                f"Legacy ChromaDB persist directory '{persist_dir}' does not exist."
            )
        return ChromaVectorStore(persist_dir=persist_dir, collection_name=collection_name)
    else:
        raw_path = settings.chroma_persist_dir
        persist_dir = _resolve_db_path(raw_path)
        collection_name = settings.chroma_collection_name
        if not persist_dir.exists():
            raise FileNotFoundError(
                f"Configured ChromaDB persist directory '{persist_dir}' does not exist."
            )
        return ChromaVectorStore(persist_dir=persist_dir, collection_name=collection_name)


def get_tenant_vector_store() -> ChromaVectorStore:
    """Retrieve or initialize the dedicated persistent ChromaVectorStore for tenant documents."""
    global _tenant_vector_store_instance
    if _tenant_vector_store_instance is None:
        raw_path = getattr(settings, "tenant_chroma_persist_dir", "data/tenant_chroma_db")
        persist_dir = _resolve_db_path(raw_path)
        collection_name = getattr(settings, "tenant_chroma_collection_name", "tenant_project_documents")
        _tenant_vector_store_instance = ChromaVectorStore(
            persist_dir=persist_dir,
            collection_name=collection_name,
        )
    return _tenant_vector_store_instance


def get_human_review_store() -> HumanReviewStore:
    """Retrieve or initialize the persistent SQLite HumanReviewStore singleton."""
    global _human_review_store_instance
    if _human_review_store_instance is None:
        raw_path = getattr(settings, "human_review_db_path", "data/human_review_queue.sqlite3")
        db_path = _resolve_db_path(raw_path)
        _human_review_store_instance = HumanReviewStore(db_path=db_path)
    return _human_review_store_instance


def reset_human_review_store() -> None:
    """Reset cached HumanReviewStore singleton (used when reconfiguring paths in tests)."""
    global _human_review_store_instance
    _human_review_store_instance = None


def get_purge_fence_registry() -> PurgeFenceRegistry:
    """Retrieve or initialize the persistent SQLite PurgeFenceRegistry singleton."""
    global _purge_fence_registry_instance
    if _purge_fence_registry_instance is None:
        raw_path = getattr(settings, "purge_fence_db_path", "data/purge_fence.sqlite3")
        db_path = _resolve_db_path(raw_path)
        _purge_fence_registry_instance = PurgeFenceRegistry(db_path=db_path)
    return _purge_fence_registry_instance


def reset_purge_fence_registry() -> None:
    """Reset cached PurgeFenceRegistry singleton (used when reconfiguring paths in tests)."""
    global _purge_fence_registry_instance
    _purge_fence_registry_instance = None


async def require_internal_signed_purge_auth(request: Request) -> InternalAuthContext:
    """FastAPI dependency enforcing backend HMAC-SHA256 signed-request authentication."""
    require_auth = bool(getattr(settings, "require_service_auth", True))
    env_name = str(getattr(settings, "environment", "development")).strip().lower()
    if not require_auth and env_name == "development":
        verified_pid = (request.headers.get("x-verified-project-id") or "").strip() or None
        verified_uid = (request.headers.get("x-verified-user-id") or "").strip() or "dev:bypass"
        return InternalAuthContext(
            service_id=(request.headers.get("x-internal-service-id") or "").strip() or "dev-bypass",
            key_id=(request.headers.get("x-internal-key-id") or "k1").strip(),
            timestamp=0,
            nonce="dev-bypass",
            verified_user_id=verified_uid,
            verified_project_id=verified_pid,
            corpus_scope=(request.headers.get("x-corpus-scope") or CORPUS_PROJECT_TENANT_ONLY).strip(),
            project_authz_epoch=0,
            authz_mode="SCOPED_EMPTY",
            authz_count=0,
            authz_grant_id="",
            authz_grant_sha256=compute_grant_sha256(()),
        )

    body_bytes = await request.body()
    registry = get_purge_fence_registry()
    try:
        return verify_internal_signed_request(
            method=request.method,
            path=request.url.path,
            query_string=request.url.query or "",
            headers=request.headers,
            body_bytes=body_bytes,
            fence_registry=registry,
            primary_secret=getattr(settings, "internal_service_secret", None),
            primary_key_id=getattr(settings, "internal_service_key_id", "k1"),
            previous_secrets_raw=getattr(settings, "internal_service_previous_secrets", None),
            allowed_service_ids_raw=getattr(settings, "internal_service_allowed_ids", "finreg-backend-gateway"),
            max_timestamp_skew_seconds=getattr(settings, "internal_timestamp_skew_seconds", 300),
        )
    except InternalAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


def get_grounded_generator() -> GroundedGenerator:
    """Retrieve or initialize the shared singleton GroundedGenerator instance.

    Reuses singletons for ChromaVectorStore (shared public + isolated tenant),
    EmbeddingManager, and ConflictDetector.
    """
    global _grounded_generator_instance
    if _grounded_generator_instance is None:
        logger.info("Initializing shared GroundedGenerator and RAG components...")
        embedding_mgr = EmbeddingManager(model_name=settings.embedding_model_name)
        vector_store = get_configured_vector_store()
        tenant_store = get_tenant_vector_store()
        retriever = RegulatoryRetriever(
            embedding_manager=embedding_mgr,
            vector_store=vector_store,
            tenant_vector_store=tenant_store,
        )
        conflict_detector = ConflictDetector()
        _grounded_generator_instance = GroundedGenerator(
            retriever=retriever,
            conflict_detector=conflict_detector,
        )
        logger.info(
            "Shared GroundedGenerator initialized successfully with public collection '%s', tenant collection '%s', llm_provider='%s', llm_model='%s'.",
            vector_store.collection_name,
            tenant_store.collection_name,
            type(_grounded_generator_instance.llm_provider).__name__,
            getattr(_grounded_generator_instance.llm_provider, "model_name", None) or "mock",
        )
    return _grounded_generator_instance


def reset_grounded_generator() -> None:
    """Reset shared singletons for cache busting or re-configuration."""
    global _grounded_generator_instance, _tenant_vector_store_instance, _human_review_store_instance, _purge_fence_registry_instance
    _grounded_generator_instance = None
    _tenant_vector_store_instance = None
    _human_review_store_instance = None
    _purge_fence_registry_instance = None


def check_chromadb_connectivity() -> bool:
    """Non-sensitive check verifying ChromaDB is responsive."""
    try:
        store = get_configured_vector_store()
        count = store._get_collection().count()
        return count >= 0
    except Exception as e:
        logger.error("ChromaDB connectivity check failed: %s", e)
        return False


def check_pipeline_readiness() -> bool:
    """Verifies that RAG pipeline components are fully initialized and operational.

    Validates:
    1. GroundedGenerator singleton is instantiated without error.
    2. EmbeddingManager and SentenceTransformer model are loaded.
    3. ChromaVectorStore has access to collection with at least 25 canonical records.
    4. ConflictDetector is present.
    """
    try:
        gen = get_grounded_generator()
        if gen is None or gen.retriever is None or gen.retriever.vector_store is None:
            return False
        if gen.retriever.embedding_manager is None or gen.conflict_detector is None:
            return False
        count = gen.retriever.vector_store._get_collection().count()
        return count >= 25
    except Exception as e:
        logger.error("RAG pipeline readiness check failed: %s", e)
        return False


def get_advice_adapter() -> "AdviceRAGAdapter":
    """Retrieve or initialize an AdviceRAGAdapter wired to the shared GroundedGenerator."""
    from rag.pipeline.advice_adapter import AdviceRAGAdapter
    return AdviceRAGAdapter(generator=get_grounded_generator())


def get_advice_comparator() -> "AdviceComparator":
    """Retrieve or initialize an AdviceComparator wired to the shared retriever and conflict detector."""
    from rag.pipeline.advice_comparator import AdviceComparator
    gen = get_grounded_generator()
    return AdviceComparator(retriever=gen.retriever, conflict_detector=gen.conflict_detector)
