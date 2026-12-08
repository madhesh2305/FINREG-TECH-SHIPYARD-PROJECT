"""Persistent ChromaDB vector store manager for regulatory chunks.

Maintains strict provenance metadata and validation-status gating.
Uses local persistence under data/processed/chroma_db/.
"""

from pathlib import Path
from typing import List, Dict, Any, Optional
import logging
import math

from rag.ingestion.schemas import RegulatoryChunk

logger = logging.getLogger(__name__)


class ChromaVectorStore:
    """Manages persistent ChromaDB vector storage for ABC Shield regulatory chunks."""

    DEFAULT_PERSIST_DIR = Path("data/processed/chroma_db")
    DEFAULT_COLLECTION_NAME = "regulatory_records"
    PROTECTED_PUBLIC_COLLECTIONS = {"canonical_regulatory_records", "regulatory_records"}

    def __init__(
        self,
        persist_dir: Path = DEFAULT_PERSIST_DIR,
        collection_name: str = DEFAULT_COLLECTION_NAME,
    ):
        self.persist_dir = Path(persist_dir)
        self.collection_name = collection_name
        self.persist_dir.mkdir(parents=True, exist_ok=True)
        self._client = None
        self._collection = None

    def _get_client(self):
        """Lazy initialization of ChromaDB PersistentClient."""
        if self._client is None:
            try:
                import chromadb
                self._client = chromadb.PersistentClient(path=str(self.persist_dir))
            except ImportError as e:
                raise ImportError(
                    "chromadb is not installed. Please install with `pip install chromadb`."
                ) from e
        return self._client

    def _get_collection(self):
        """Retrieve or create the regulatory records collection with cosine distance."""
        if self._collection is None:
            client = self._get_client()
            # Use cosine distance for normalized embeddings
            self._collection = client.get_or_create_collection(
                name=self.collection_name,
                metadata={"hnsw:space": "cosine"}
            )
        return self._collection

    def reset_collection(self) -> None:
        """Safely delete and recreate the collection with cosine distance metadata."""
        client = self._get_client()
        try:
            client.delete_collection(name=self.collection_name)
            logger.info("Deleted existing collection '%s'", self.collection_name)
        except Exception as e:
            logger.info("Collection '%s' did not exist or could not be deleted: %s", self.collection_name, e)

        self._collection = client.create_collection(
            name=self.collection_name,
            metadata={"hnsw:space": "cosine"}
        )
        logger.info("Created clean collection '%s' with cosine distance", self.collection_name)

    @staticmethod
    def _sanitize_metadata(
        chunk: RegulatoryChunk,
        project_id: Optional[str] = None,
        tenant_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Convert chunk attributes into ChromaDB-compatible scalar metadata.

        ChromaDB supports str, int, float, bool. Nulls are converted to empty strings,
        except project_id and tenant_id which are emitted only when non-empty.
        Includes all Week 4 enriched regulatory fields.
        """
        meta: Dict[str, Any] = {
            "chunk_id": str(chunk.chunk_id),
            "record_id": str(chunk.record_id),
            "source_id": str(chunk.source_id),
            "regulation": str(chunk.regulation or ""),
            "regulator": str(chunk.regulator or ""),
            "jurisdiction": str(chunk.jurisdiction or ""),
            "section_article": str(chunk.section_article or ""),
            "title": str(chunk.title or ""),
            "topic": str(chunk.topic or ""),
            "official_source": str(chunk.official_source or ""),
            "version_date": str(chunk.version_date or ""),
            "effective_date": str(chunk.effective_date or ""),
            "validation_status": str(chunk.validation_status or ""),
            "validation_date": str(chunk.validation_date or ""),
            "is_approved_for_rag": bool(chunk.is_approved_for_rag),
            "text_type": str(chunk.text_type or "retrieval_text"),
            "authority_level": str(chunk.authority_level or ""),
            "source_type": str(chunk.source_type or ""),
            "chunk_index": int(chunk.chunk_index),
            "total_chunks": int(chunk.total_chunks),
            # Week 4 Enriched Metadata fields
            "content_type": str(chunk.content_type or ""),
            "retrieval_tags": "; ".join(chunk.retrieval_tags) if chunk.retrieval_tags else "",
            "citation_label": str(chunk.citation_label or ""),
            "retrieval_priority": str(chunk.retrieval_priority or ""),
            "authority_rule": str(chunk.authority_rule or ""),
            "rag_instruction": str(chunk.rag_instruction or ""),
            "official_source_check_note": str(chunk.official_source_check_note or ""),
        }
        raw_pid = project_id if project_id is not None else getattr(chunk, "project_id", None)
        if isinstance(raw_pid, str) and raw_pid.strip():
            meta["project_id"] = raw_pid.strip()
        raw_tid = tenant_id if tenant_id is not None else getattr(chunk, "tenant_id", None)
        if isinstance(raw_tid, str) and raw_tid.strip():
            meta["tenant_id"] = raw_tid.strip()
        return meta

    def store_chunks(
        self,
        chunks: List[RegulatoryChunk],
        embeddings: List[List[float]],
        project_id: Optional[str] = None,
        tenant_id: Optional[str] = None,
    ) -> int:
        """Store or update regulatory chunks and their embeddings in ChromaDB.

        Args:
            chunks: List of RegulatoryChunk models.
            embeddings: Corresponding embedding vectors.
            project_id: Optional tenant/project ID stamped on stored vector metadata.
            tenant_id: Optional tenant organization ID stamped on stored vector metadata.

        Returns:
            Number of documents stored.
        """
        if len(chunks) != len(embeddings):
            raise ValueError(
                f"Count mismatch: received {len(chunks)} chunks and {len(embeddings)} embeddings."
            )

        if not chunks:
            return 0

        collection = self._get_collection()

        ids = [c.chunk_id for c in chunks]
        documents = [c.text for c in chunks]
        metadatas = [
            self._sanitize_metadata(c, project_id=project_id, tenant_id=tenant_id)
            for c in chunks
        ]

        clean_pid = project_id.strip() if isinstance(project_id, str) and project_id.strip() else None
        if clean_pid and self.collection_name not in self.PROTECTED_PUBLIC_COLLECTIONS and hasattr(collection, "get"):
            try:
                existing = collection.get(ids=ids, include=["metadatas"])
                existing_ids = existing.get("ids") if isinstance(existing, dict) else None
                existing_metas = existing.get("metadatas") if isinstance(existing, dict) else None
                if isinstance(existing_ids, list) and isinstance(existing_metas, list):
                    for eid, emeta in zip(existing_ids, existing_metas):
                        if isinstance(emeta, dict):
                            ep_raw = emeta.get("project_id")
                            existing_pid = ep_raw.strip() if isinstance(ep_raw, str) and ep_raw.strip() else None
                            if existing_pid and existing_pid != clean_pid:
                                raise PermissionError(
                                    f"Refusing to overwrite chunk '{eid}' owned by project '{existing_pid}' "
                                    f"from project '{clean_pid}'."
                                )
            except PermissionError:
                raise
            except Exception as exc:
                logger.warning("Pre-upsert ownership check could not read existing ids cleanly: %s", exc)

        # Use upsert so repeated runs are idempotent
        collection.upsert(
            ids=ids,
            embeddings=embeddings,
            documents=documents,
            metadatas=metadatas,
        )

        logger.info(
            "Successfully stored %d chunks in ChromaDB collection '%s'",
            len(chunks),
            self.collection_name
        )
        return len(chunks)

    def get_collection_stats(self) -> Dict[str, Any]:
        """Return operational statistics for the vector collection."""
        collection = self._get_collection()
        return {
            "collection_name": self.collection_name,
            "persist_directory": str(self.persist_dir),
            "total_vectors": collection.count(),
        }

    def delete_by_project_id(self, project_id: str) -> int:
        """Delete only tenant chunks belonging to project_id from a tenant collection.

        Strictly refuses to delete from shared canonical or legacy public regulatory collections.
        """
        if self.collection_name in self.PROTECTED_PUBLIC_COLLECTIONS:
            raise PermissionError(
                f"Refusing tenant purge against protected shared regulatory collection '{self.collection_name}'."
            )
        clean_pid = project_id.strip() if isinstance(project_id, str) else ""
        if not clean_pid:
            raise ValueError("project_id must be a non-empty string for tenant vector deletion.")

        collection = self._get_collection()
        existing = collection.get(where={"project_id": clean_pid}, include=[])
        ids = existing.get("ids") or []
        if not ids:
            return 0
        collection.delete(ids=ids)
        logger.info(
            "Deleted %d tenant chunks for project_id='%s' in collection '%s'",
            len(ids),
            clean_pid,
            self.collection_name,
        )
        return len(ids)

    def query(
        self,
        query_embedding: List[float],
        top_k: int = 5,
        where: Optional[Dict[str, Any]] = None,
    ) -> List[Dict[str, Any]]:
        """Query the vector store with an embedding vector and optional metadata filters."""
        collection = self._get_collection()
        total_vectors = collection.count()
        if total_vectors <= 0:
            return []

        safe_n = max(1, min(int(top_k), total_vectors))
        query_kwargs = {
            "query_embeddings": [query_embedding],
            "n_results": safe_n,
            "include": ["documents", "metadatas", "distances"],
        }
        if where:
            query_kwargs["where"] = where

        try:
            results = collection.query(**query_kwargs)
        except Exception as exc:
            logger.exception(
                "ChromaDB query failed on collection '%s' (top_k=%d, has_where=%s): %s",
                self.collection_name,
                safe_n,
                bool(where),
                exc,
            )
            raise

        formatted_results = []
        if not isinstance(results, dict) or not results.get("ids") or not results["ids"][0]:
            return formatted_results

        ids = results["ids"][0]
        raw_docs = (results.get("documents") or [None])[0]
        raw_metas = (results.get("metadatas") or [None])[0]
        raw_distances = (results.get("distances") or [None])[0]

        for idx, chunk_id in enumerate(ids):
            if not isinstance(chunk_id, str) or not chunk_id.strip():
                continue
            doc = raw_docs[idx] if isinstance(raw_docs, list) and idx < len(raw_docs) and raw_docs[idx] is not None else ""
            meta_raw = raw_metas[idx] if isinstance(raw_metas, list) and idx < len(raw_metas) else None
            meta = meta_raw if isinstance(meta_raw, dict) else {}
            dist_raw = raw_distances[idx] if isinstance(raw_distances, list) and idx < len(raw_distances) else None

            safe_dist: Optional[float] = None
            if dist_raw is not None and not isinstance(dist_raw, bool):
                try:
                    parsed_dist = float(dist_raw)
                    if math.isfinite(parsed_dist):
                        safe_dist = parsed_dist
                except (TypeError, ValueError):
                    safe_dist = None

            # For cosine distance, distance = 1 - cosine_similarity (range 0 to 2)
            # Similarity score = 1 - distance (normalized 0 to 1 for positive similarities)
            similarity = max(0.0, 1.0 - safe_dist) if safe_dist is not None else 0.0
            formatted_results.append({
                "chunk_id": chunk_id,
                "text": str(doc),
                "metadata": meta,
                "distance": safe_dist if safe_dist is not None else 0.0,
                "similarity_score": round(similarity, 4),
            })

        return formatted_results
