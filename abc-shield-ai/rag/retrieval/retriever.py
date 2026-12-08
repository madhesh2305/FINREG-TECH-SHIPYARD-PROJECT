"""Retrieval interface for ABC Shield regulatory chunks.

Retrieves grounded evidence chunks with full provenance and metadata.
Does NOT generate final LLM answers — returns evidence only.
"""

from pathlib import Path
from typing import List, Dict, Any, Optional
import logging
import math
from pydantic import BaseModel, Field

from rag.ingestion.schemas import is_sme_approved
from rag.retrieval.embeddings import EmbeddingManager
from rag.retrieval.vector_store import ChromaVectorStore

logger = logging.getLogger(__name__)

# Project root calculation: rag/retrieval/retriever.py -> parents[2] is abc-shield-ai root
PROJECT_ROOT = Path(__file__).resolve().parents[2]


class RetrievalResult(BaseModel):
    """Structured evidence chunk retrieved from the vector store."""
    chunk_id: str = Field(..., description="Unique chunk ID")
    record_id: str = Field(..., description="Parent regulatory record ID")
    source_id: str = Field(..., description="Parent source ID")
    regulation: str = Field(..., description="Regulation name")
    regulator: str = Field(..., description="Issuing regulator/authority")
    jurisdiction: str = Field(..., description="Jurisdiction (e.g. UK, EU)")
    section_article: str = Field(..., description="Section or article reference")
    title: str = Field(..., description="Section / requirement title")
    text: str = Field(..., description="Evidence text content")
    text_type: str = Field(..., description="e.g. 'requirement_paraphrase'")
    topic: Optional[str] = Field(None, description="Topic taxonomy")
    official_source: Optional[str] = Field(None, description="Canonical official URL")
    version_date: Optional[str] = Field(None, description="Version or last updated timestamp")
    effective_date: Optional[str] = Field(None, description="Effective date")
    validation_status: str = Field(..., description="Validation status (e.g. Candidate - Awaiting Approval)")
    validation_date: Optional[str] = Field(None, description="Date of validation / review")
    is_approved_for_rag: bool = Field(False, description="Whether record is approved authoritative evidence")
    authority_level: Optional[str] = Field(None, description="Authority level (A, B, C, D)")
    source_type: Optional[str] = Field(None, description="Source classification")
    chunk_index: Optional[int] = Field(None, description="0-indexed position within parent record")
    total_chunks: Optional[int] = Field(None, description="Total chunks derived from parent record")
    similarity_score: float = Field(..., description="Cosine similarity score (0.0 to 1.0)")
    distance: float = Field(..., description="Cosine distance metric")
    project_id: Optional[str] = Field(None, description="Project or tenant identifier")
    tenant_id: Optional[str] = Field(None, description="Explicit tenant identifier when attached")
    corpus_source: str = Field("PUBLIC_SHARED", description="Corpus origin: 'PUBLIC_SHARED' or 'TENANT_PRIVATE'")


class RegulatoryRetriever:
    """Retrieves relevant regulatory chunks based on query embeddings and metadata filters."""

    def __init__(
        self,
        embedding_manager: Optional[EmbeddingManager] = None,
        vector_store: Optional[ChromaVectorStore] = None,
        tenant_vector_store: Optional[ChromaVectorStore] = None,
    ):
        self.embedding_manager = embedding_manager or EmbeddingManager()
        self.vector_store = vector_store or ChromaVectorStore()
        self.tenant_vector_store = tenant_vector_store

    def _build_where_filter(
        self,
        filter_approved_only: bool = False,
        jurisdiction: Optional[str] = None,
        project_id: Optional[str] = None,
        tenant_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Build a ChromaDB metadata where filter from explicit filter arguments."""
        where_clauses = []
        if filter_approved_only:
            where_clauses.append({"is_approved_for_rag": True})
        if jurisdiction and jurisdiction.strip():
            jur_req = jurisdiction.strip()
            if jur_req.upper() in ("EU", "EU-LEVEL"):
                where_clauses.append({"jurisdiction": {"$in": ["EU", "EU-level"]}})
            elif jur_req.upper() in ("UK", "UNITED KINGDOM"):
                where_clauses.append({"jurisdiction": {"$in": ["UK", "United Kingdom"]}})
            else:
                where_clauses.append({"jurisdiction": jur_req})
        if project_id and project_id.strip():
            where_clauses.append({"project_id": project_id.strip()})
        if tenant_id and tenant_id.strip():
            where_clauses.append({"tenant_id": tenant_id.strip()})

        if len(where_clauses) == 1:
            return where_clauses[0]
        if len(where_clauses) > 1:
            return {"$and": where_clauses}
        return None

    @staticmethod
    def _safe_optional_str(value: Any) -> Optional[str]:
        if isinstance(value, str):
            cleaned = value.strip()
            return cleaned or None
        return None

    @staticmethod
    def _safe_str(value: Any, default: str = "") -> str:
        if isinstance(value, str):
            return value.strip()
        return default

    @staticmethod
    def _safe_optional_int(value: Any) -> Optional[int]:
        if value is None or isinstance(value, bool):
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _safe_float(value: Any, default: float = 0.0) -> float:
        if value is None or isinstance(value, bool):
            return default
        try:
            num = float(value)
            return num if math.isfinite(num) else default
        except (TypeError, ValueError):
            return default

    @staticmethod
    def _parse_approved_flag(meta: Dict[str, Any]) -> bool:
        """Fail closed unless is_approved_for_rag is strictly boolean True AND validation_status is SME-approved."""
        raw_approved = meta.get("is_approved_for_rag")
        if not isinstance(raw_approved, bool) or raw_approved is not True:
            return False
        return is_sme_approved(meta.get("validation_status"))

    @classmethod
    def _map_raw_results(cls, raw_results: List[Dict[str, Any]]) -> List[RetrievalResult]:
        """Map raw vector store hits to typed RetrievalResult objects."""
        results: List[RetrievalResult] = []
        for r in raw_results or []:
            if not isinstance(r, dict):
                logger.warning("Skipping malformed retrieval hit of type %s", type(r).__name__)
                continue
            chunk_id = cls._safe_str(r.get("chunk_id"))
            if not chunk_id:
                logger.warning("Skipping retrieval hit missing valid chunk_id")
                continue

            raw_meta = r.get("metadata")
            meta = raw_meta if isinstance(raw_meta, dict) else {}
            pid = cls._safe_optional_str(meta.get("project_id"))
            tid = cls._safe_optional_str(meta.get("tenant_id"))
            corpus_source = "TENANT_PRIVATE" if pid else "PUBLIC_SHARED"
            raw_text = r.get("text")
            safe_text = raw_text if isinstance(raw_text, str) else ("" if raw_text is None else str(raw_text))

            results.append(
                RetrievalResult(
                    chunk_id=chunk_id,
                    record_id=cls._safe_str(meta.get("record_id")),
                    source_id=cls._safe_str(meta.get("source_id")),
                    regulation=cls._safe_str(meta.get("regulation")),
                    regulator=cls._safe_str(meta.get("regulator")),
                    jurisdiction=cls._safe_str(meta.get("jurisdiction")),
                    section_article=cls._safe_str(meta.get("section_article")),
                    title=cls._safe_str(meta.get("title")),
                    text=safe_text,
                    text_type=cls._safe_str(meta.get("text_type"), "requirement_paraphrase") or "requirement_paraphrase",
                    topic=cls._safe_optional_str(meta.get("topic")),
                    official_source=cls._safe_optional_str(meta.get("official_source")),
                    version_date=cls._safe_optional_str(meta.get("version_date")),
                    effective_date=cls._safe_optional_str(meta.get("effective_date")),
                    validation_status=cls._safe_str(meta.get("validation_status")),
                    validation_date=cls._safe_optional_str(meta.get("validation_date")),
                    is_approved_for_rag=cls._parse_approved_flag(meta),
                    authority_level=cls._safe_optional_str(meta.get("authority_level")),
                    source_type=cls._safe_optional_str(meta.get("source_type")),
                    chunk_index=cls._safe_optional_int(meta.get("chunk_index")),
                    total_chunks=cls._safe_optional_int(meta.get("total_chunks")),
                    similarity_score=cls._safe_float(r.get("similarity_score"), 0.0),
                    distance=cls._safe_float(r.get("distance"), 0.0),
                    project_id=pid,
                    tenant_id=tid,
                    corpus_source=corpus_source,
                )
            )
        return results

    @staticmethod
    def _filter_jurisdiction_and_approval(
        results: List[RetrievalResult],
        filter_approved_only: bool = False,
        jurisdiction: Optional[str] = None,
    ) -> List[RetrievalResult]:
        """Apply defense-in-depth post-retrieval approval and jurisdiction checks."""
        if filter_approved_only:
            results = [
                r
                for r in results
                if (r.is_approved_for_rag is True) and is_sme_approved(r.validation_status)
            ]
        if jurisdiction and jurisdiction.strip():
            jur_req = jurisdiction.strip().upper()
            if jur_req in ("EU", "EU-LEVEL"):
                results = [r for r in results if r.jurisdiction.upper() in ("EU", "EU-LEVEL")]
            elif jur_req in ("UK", "UNITED KINGDOM"):
                results = [r for r in results if r.jurisdiction.upper() in ("UK", "UNITED KINGDOM")]
            else:
                results = [r for r in results if r.jurisdiction.lower() == jurisdiction.strip().lower()]
        return results

    def retrieve(
        self,
        query: str,
        top_k: int = 5,
        filter_approved_only: bool = False,
        jurisdiction: Optional[str] = None,
        project_id: Optional[str] = None,
        tenant_only: bool = False,
        tenant_id: Optional[str] = None,
    ) -> List[RetrievalResult]:
        """Retrieve the most relevant regulatory chunks for a query.

        Args:
            query: User or compliance query string.
            top_k: Maximum number of chunks to return (clamped between 1 and 20).
            filter_approved_only: If True, only returns chunks where is_approved_for_rag == True.
            jurisdiction: Optional jurisdiction filter (e.g. "UK" or "EU").
            project_id: Optional project or tenant filter for multi-tenant isolation.
            tenant_only: If True when project_id is provided, restrict retrieval strictly
                to project-owned documents and exclude the shared canonical corpus.

        Returns:
            List of RetrievalResult objects representing retrieved evidence.
        """
        if not isinstance(query, str) or not query.strip():
            return []

        clean_query = query.strip()
        # Bound maximum query length to prevent embedding memory exhaustion (RAG-09)
        if len(clean_query) > 5000:
            clean_query = clean_query[:5000]

        # Clamp top_k to safe bounds (1 to 20) to prevent context exhaustion and bulk extraction
        try:
            safe_top_k = max(1, min(int(top_k), 20))
        except (ValueError, TypeError):
            safe_top_k = 5

        clean_pid = project_id.strip() if isinstance(project_id, str) and project_id.strip() else None
        clean_tid = tenant_id.strip() if isinstance(tenant_id, str) and tenant_id.strip() else None

        # Fail closed when tenant-only scope is requested without a valid project_id
        if tenant_only and not clean_pid:
            logger.warning(
                "Fail-closed retrieval: tenant_only=True requested without valid project_id (tenant_id=%s).",
                clean_tid,
            )
            return []

        # 1. Generate query embedding
        try:
            query_embedding = self.embedding_manager.embed_text(clean_query)
        except Exception as exc:
            logger.exception(
                "Query embedding generation failed (query_len=%d, project_id=%s, filter_approved_only=%s): %s",
                len(clean_query),
                clean_pid,
                filter_approved_only,
                exc,
            )
            raise

        pool_k = max(safe_top_k * 4, 25)

        if clean_pid:
            # 2a. Retrieve project-owned tenant documents strictly matching clean_pid
            tenant_store = self.tenant_vector_store or self.vector_store
            tenant_where = self._build_where_filter(
                filter_approved_only=filter_approved_only,
                jurisdiction=jurisdiction,
                project_id=clean_pid,
                tenant_id=clean_tid,
            )
            try:
                tenant_raw = tenant_store.query(
                    query_embedding=query_embedding,
                    top_k=pool_k,
                    where=tenant_where,
                )
            except Exception as exc:
                logger.exception(
                    "Tenant vector store query failed (project_id=%s, tenant_id=%s, tenant_only=%s): %s",
                    clean_pid,
                    clean_tid,
                    tenant_only,
                    exc,
                )
                raise
            tenant_results = [
                r
                for r in self._filter_jurisdiction_and_approval(
                    self._map_raw_results(tenant_raw),
                    filter_approved_only=filter_approved_only,
                    jurisdiction=jurisdiction,
                )
                if r.project_id == clean_pid and (clean_tid is None or r.tenant_id == clean_tid)
            ]

            if tenant_only:
                return self._rerank_candidates(clean_query, tenant_results, top_k=safe_top_k)

            # 2b. Default project-scoped mode (AI-RAG-01): also include shared approved canonical
            # regulatory records (project_id is None and is_approved_for_rag is True).
            shared_where = self._build_where_filter(
                filter_approved_only=True,
                jurisdiction=jurisdiction,
                project_id=None,
            )
            try:
                shared_raw = self.vector_store.query(
                    query_embedding=query_embedding,
                    top_k=pool_k,
                    where=shared_where,
                )
            except Exception as exc:
                logger.exception(
                    "Shared vector store query failed (project_id=%s, jurisdiction=%s): %s",
                    clean_pid,
                    jurisdiction,
                    exc,
                )
                raise
            shared_results = [
                r
                for r in self._filter_jurisdiction_and_approval(
                    self._map_raw_results(shared_raw),
                    filter_approved_only=True,
                    jurisdiction=jurisdiction,
                )
                if (not r.project_id) and (r.is_approved_for_rag is True) and is_sme_approved(r.validation_status)
            ]

            by_chunk_id: Dict[str, RetrievalResult] = {r.chunk_id: r for r in shared_results}
            for tr in tenant_results:
                by_chunk_id[tr.chunk_id] = tr
            merged_results = sorted(by_chunk_id.values(), key=lambda r: r.similarity_score, reverse=True)
            return self._rerank_candidates(clean_query, merged_results, top_k=safe_top_k)

        # 3. Null/empty project_id: query public shared regulatory corpus only; never expose tenant-private records
        public_where = self._build_where_filter(
            filter_approved_only=filter_approved_only,
            jurisdiction=jurisdiction,
            project_id=None,
        )
        try:
            raw_results = self.vector_store.query(
                query_embedding=query_embedding,
                top_k=pool_k,
                where=public_where,
            )
        except Exception as exc:
            logger.exception(
                "Public vector store query failed (jurisdiction=%s, filter_approved_only=%s): %s",
                jurisdiction,
                filter_approved_only,
                exc,
            )
            raise
        results = [
            r
            for r in self._filter_jurisdiction_and_approval(
                self._map_raw_results(raw_results),
                filter_approved_only=filter_approved_only,
                jurisdiction=jurisdiction,
            )
            if not r.project_id
        ]

        return self._rerank_candidates(clean_query, results, top_k=safe_top_k)

    @staticmethod
    def _rerank_candidates(query: str, candidates: List[RetrievalResult], top_k: int = 5) -> List[RetrievalResult]:
        """Re-rank candidate evidence chunks based on exact regulatory provision matches and query intent.

        Preserves original similarity_score and distance on the returned RetrievalResult objects.
        """
        if not candidates:
            return []

        import re
        query_lower = query.lower()

        # 1. Detect explicit provision references
        sec_matches = set(re.findall(r"\bsection\s+(\d+|[a-zA-Z0-9]+)\b", query_lower))
        art_matches = set(re.findall(r"\barticle\s+(\d+|[a-zA-Z0-9]+)\b", query_lower))
        fcg_matches = set(re.findall(r"\b(fcg\s*\d+(?:\.\d+)*)\b", query_lower))

        # Linked topics
        if "associated person" in query_lower:
            sec_matches.add("8")
        if "failure to prevent" in query_lower or "corporate failure" in query_lower:
            sec_matches.add("7")
        if "bribing another person" in query_lower:
            sec_matches.add("1")
        if "being bribed" in query_lower:
            sec_matches.add("2")

        # Section 7 linkage to Section 8 definition
        if "7" in sec_matches:
            sec_matches.add("8")

        has_provision_query = bool(sec_matches or art_matches or fcg_matches)
        if not has_provision_query:
            return candidates[:top_k]

        scored = []
        for c in candidates:
            rank_score = c.similarity_score
            c_sec = (c.section_article or "").lower()
            c_title = (c.title or "").lower()

            # Section matching
            for s_num in sec_matches:
                if f"section {s_num}" in c_sec or f"section {s_num}" in c_title:
                    if "associated person" in query_lower and s_num == "8":
                        rank_score += 3.0
                    elif "section 7" in query_lower and s_num == "7":
                        rank_score += 3.0
                    elif "section 7" in query_lower and s_num == "8":
                        rank_score += 2.5
                    elif "section 2" in query_lower and s_num == "2":
                        rank_score += 3.0
                    else:
                        rank_score += 2.0

            # Article matching
            for a_num in art_matches:
                if f"article {a_num}" in c_sec or f"article {a_num}" in c_title:
                    rank_score += 2.5

            # FCG matching
            for fcg in fcg_matches:
                fcg_norm = re.sub(r"\s+", " ", fcg.strip())
                if fcg_norm in re.sub(r"\s+", " ", c_sec) or fcg_norm in re.sub(r"\s+", " ", c_title):
                    rank_score += 3.0
                elif "fcg 6.2.3" in fcg_norm and "fcg 6.2.4" in c_sec:
                    rank_score -= 2.0
                elif "fcg 6.2.4" in fcg_norm and "fcg 6.2.3" in c_sec:
                    rank_score -= 2.0

            scored.append((rank_score, c))

        scored.sort(key=lambda x: x[0], reverse=True)
        return [c for _, c in scored[:top_k]]


class StagedRegulatoryRetriever(RegulatoryRetriever):
    """Isolated retriever pointing strictly to the staged ChromaDB canonical 25-vector collection.

    Guarantees that staging queries target the staged database and fail closed
    if the staged store is missing, preventing silent fallback to the active production index.
    """

    DEFAULT_STAGING_PERSIST_DIR = Path("data/staging/madhesh_handover/step6/chroma_db")
    DEFAULT_STAGING_COLLECTION_NAME = "canonical_regulatory_records"

    def __init__(
        self,
        persist_dir: Path = DEFAULT_STAGING_PERSIST_DIR,
        collection_name: str = DEFAULT_STAGING_COLLECTION_NAME,
        embedding_manager: Optional[EmbeddingManager] = None,
    ):
        path = Path(persist_dir)
        if not path.is_absolute() and not path.exists():
            candidate = PROJECT_ROOT / path
            if candidate.exists():
                path = candidate
        if not path.exists():
            raise FileNotFoundError(
                f"Staging ChromaDB directory not found: {path}. "
                "Failing closed to prevent silent fallback to production ChromaDB."
            )
        staged_store = ChromaVectorStore(persist_dir=path, collection_name=collection_name)
        super().__init__(
            embedding_manager=embedding_manager,
            vector_store=staged_store,
        )

