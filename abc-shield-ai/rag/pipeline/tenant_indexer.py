"""Tenant-scoped document indexing and safe lifecycle helpers for ABC Shield.

Stores project-specific documents in the dedicated tenant ChromaDB collection
strictly isolated from the shared 25-vector canonical regulatory store.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from rag.ingestion.schemas import RegulatoryChunk, is_sme_approved
from rag.retrieval.embeddings import EmbeddingManager
from rag.retrieval.vector_store import ChromaVectorStore

logger = logging.getLogger(__name__)


class TenantDocumentIndexer:
    """Indexes and manages project-scoped tenant documents using consistent 384-dim embeddings."""

    def __init__(
        self,
        vector_store: ChromaVectorStore,
        embedding_manager: Optional[EmbeddingManager] = None,
    ):
        if vector_store.collection_name in ChromaVectorStore.PROTECTED_PUBLIC_COLLECTIONS:
            raise ValueError(
                f"TenantDocumentIndexer cannot target protected public collection '{vector_store.collection_name}'."
            )
        self.vector_store = vector_store
        self.embedding_manager = embedding_manager or EmbeddingManager()

    def index_documents(
        self,
        project_id: str,
        documents: List[Dict[str, Any]],
        tenant_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Chunk, embed, and index tenant documents tagged strictly with project_id (and optional tenant_id)."""
        clean_pid = project_id.strip() if isinstance(project_id, str) else ""
        clean_tid = tenant_id.strip() if isinstance(tenant_id, str) and tenant_id.strip() else None
        if not clean_pid:
            raise ValueError("project_id must be a non-empty string for tenant document indexing.")
        if not documents:
            return {
                "status": "NO_OP",
                "project_id": clean_pid,
                "tenant_id": clean_tid,
                "chunks_indexed": 0,
                "collection_name": self.vector_store.collection_name,
            }

        chunks: List[RegulatoryChunk] = []
        for doc_idx, doc in enumerate(documents, start=1):
            text = str(doc.get("text") or "").strip()
            if not text:
                raise ValueError(f"Tenant document at index {doc_idx - 1} has empty text.")

            record_id = str(doc.get("record_id") or f"{clean_pid}-DOC-{doc_idx:03d}").strip()
            chunk_id = str(doc.get("chunk_id") or f"{record_id}-C01").strip()
            source_id = str(doc.get("source_id") or f"TENANT-{clean_pid}").strip()
            title = str(doc.get("title") or "Project Internal Compliance Document").strip()
            regulation = str(doc.get("regulation") or "Internal Project Policy").strip()
            regulator = str(doc.get("regulator") or f"Project {clean_pid}").strip()
            jurisdiction = str(doc.get("jurisdiction") or "UK").strip()
            section_article = str(doc.get("section_article") or f"Section {doc_idx}").strip()
            raw_status = doc.get("validation_status")
            validation_status = (
                raw_status.strip()
                if isinstance(raw_status, str) and raw_status.strip()
                else "Candidate - Awaiting Approval"
            )
            raw_approved = doc.get("is_approved_for_rag")
            strict_approved = (
                isinstance(raw_approved, bool)
                and raw_approved is True
                and is_sme_approved(validation_status)
            )
            if raw_approved is True and not strict_approved:
                logger.warning(
                    "Fail-closed approval override in TenantDocumentIndexer for chunk '%s': "
                    "validation_status=%r is not SME-approved.",
                    chunk_id,
                    validation_status,
                )
            elif raw_approved is not None and not isinstance(raw_approved, bool):
                logger.warning(
                    "Fail-closed approval override in TenantDocumentIndexer for chunk '%s': "
                    "invalid non-boolean is_approved_for_rag type=%s.",
                    chunk_id,
                    type(raw_approved).__name__,
                )
            raw_chunk_idx = doc.get("chunk_index", 0)
            raw_total_chunks = doc.get("total_chunks", 1)

            chunk = RegulatoryChunk(
                chunk_id=chunk_id,
                record_id=record_id,
                source_id=source_id,
                regulation=regulation,
                regulator=regulator,
                jurisdiction=jurisdiction,
                section_article=section_article,
                title=title,
                text=text,
                text_type=str(doc.get("text_type") or "tenant_document").strip(),
                requirement=str(doc.get("requirement") or text).strip(),
                topic=doc.get("topic") or "Tenant Compliance Policy",
                official_source=doc.get("official_source"),
                version_date=doc.get("version_date"),
                effective_date=doc.get("effective_date"),
                validation_status=validation_status,
                validation_date=doc.get("validation_date"),
                authority_level=doc.get("authority_level"),
                source_type=doc.get("source_type"),
                is_approved_for_rag=strict_approved,
                chunk_index=int(raw_chunk_idx) if isinstance(raw_chunk_idx, int) and not isinstance(raw_chunk_idx, bool) else 0,
                total_chunks=int(raw_total_chunks) if isinstance(raw_total_chunks, int) and not isinstance(raw_total_chunks, bool) else 1,
            )
            # Enforce dual-condition approval strictly after model validation
            chunk.is_approved_for_rag = strict_approved
            chunks.append(chunk)

        embeddings = self.embedding_manager.embed_texts([c.text for c in chunks])
        stored = self.vector_store.store_chunks(
            chunks=chunks,
            embeddings=embeddings,
            project_id=clean_pid,
            tenant_id=clean_tid,
        )

        return {
            "status": "INDEXED",
            "project_id": clean_pid,
            "tenant_id": clean_tid,
            "chunks_indexed": stored,
            "embedding_dimension": self.embedding_manager.embedding_dimension,
            "collection_name": self.vector_store.collection_name,
        }

    def count_project_chunks(self, project_id: str) -> int:
        """Return exact number of indexed chunks owned by project_id."""
        clean_pid = project_id.strip() if isinstance(project_id, str) else ""
        if not clean_pid:
            return 0
        col = self.vector_store._get_collection()
        res = col.get(where={"project_id": clean_pid}, include=[])
        return len(res.get("ids") or [])

    def purge_project(self, project_id: str) -> int:
        """Delete all tenant chunks belonging strictly to project_id."""
        return self.vector_store.delete_by_project_id(project_id)
