"""UAT Defect Investigation & Remediation Tests (02/03 Dec 2026).

Covers strictly AI/RAG-owned verification:
A. Regulatory records (25 canonical approved, 5 FCA FCG chunks, re-indexing preservation, legacy unapproved)
B. Human Review Queue persistence (candidate review routing, SQLite restart persistence, dedup, transitions, error safety)
C. Tenant-scoped retrieval (PRJ-FCFBA0 truthful empty state, project_id metadata preservation, isolation, public vs tenant separation)
D. Tenant purge route audit (404 reproduction, disposable project purge safety, canonical collection protection)
"""

from pathlib import Path
import json
from unittest.mock import MagicMock

import chromadb
from fastapi.testclient import TestClient
import pytest

from api.main import app
from api.dependencies import (
    get_grounded_generator,
    get_human_review_store,
    get_tenant_vector_store,
    reset_grounded_generator,
    reset_human_review_store,
)
from config.settings import settings
from rag.ingestion.normalizer import RegulatoryDataNormalizer
from rag.ingestion.schemas import SourceRegisterRecord
from rag.output.structured_response import ResponseStatus
from rag.pipeline.human_review_store import HumanReviewPersistenceError
from rag.pipeline.tenant_indexer import TenantDocumentIndexer
from rag.retrieval.embeddings import EmbeddingManager
from rag.retrieval.retriever import RegulatoryRetriever, RetrievalResult
from rag.retrieval.vector_store import ChromaVectorStore


FAST_TRACK_CHUNKS = Path("data/staging/fast_track/regulatory_chunks.json")
STAGED_CHROMA = Path("data/staging/madhesh_handover/step6/chroma_db")


def test_phase2_25_canonical_and_5_fca_chunks_approved_no_duplicates():
    """All 25 canonical records and all 5 UK-03 FCA FCG chunks remain Approved with zero duplicates."""
    chunks = json.loads(FAST_TRACK_CHUNKS.read_text(encoding="utf-8"))
    assert len(chunks) == 25
    assert len({c["chunk_id"] for c in chunks}) == 25
    assert len({c["record_id"] for c in chunks}) == 25

    fca_chunks = [c for c in chunks if c["source_id"] == "UK-03"]
    assert len(fca_chunks) == 5
    for fc in fca_chunks:
        assert fc["regulation"] == "FCA Financial Crime Guide - FCG 6"
        assert fc["validation_status"] == "Approved"
        assert fc["validation_date"] == "20 October 2026"
        assert fc["is_approved_for_rag"] is True

    client = chromadb.PersistentClient(path=str(STAGED_CHROMA))
    col = client.get_collection("canonical_regulatory_records")
    assert col.count() == 25
    got = col.get(include=["metadatas"])
    assert len(set(got["ids"])) == 25
    for meta in got["metadatas"]:
        assert meta["validation_status"] == "Approved"
        assert meta["is_approved_for_rag"] is True
        assert meta["validation_date"] == "20 October 2026"


def test_phase2_reindexing_preserves_approval_and_blocks_deferred():
    """Normalizer preserves confirmed approval on approved sources and keeps deferred sources unapproved."""
    approved_src = SourceRegisterRecord(
        source_id="UK-03",
        source_name="FCA Financial Crime Guide - FCG 6",
        issuing_authority="FCA",
        jurisdiction="UK",
        source_type="Guidance",
        authority_level="B",
        official_link="https://example.org/fcg6",
        status="Approved - SME Validation Confirmed (per programme confirmation)",
    )
    deferred_src = SourceRegisterRecord(
        source_id="UK-08",
        source_name="FCA SYSC",
        issuing_authority="FCA",
        jurisdiction="UK",
        source_type="Handbook",
        authority_level="B",
        official_link="https://example.org/sysc",
        status="Deferred",
    )
    normalizer = RegulatoryDataNormalizer(source_register=[approved_src, deferred_src])

    rec_ok = normalizer.normalize_record(
        {
            "Record_ID": "UK-03-R001",
            "Source_ID": "UK-03",
            "Exact_Source_Extract": "Verbatim",
            "Structured_Summary": "FCG 6.1.1 scope summary",
            "Validation_Status": "Approved",
            "Validation_Date": "20 October 2026",
            "Status": "Approved for RAG Integration",
        }
    )
    rec_def = normalizer.normalize_record(
        {
            "Record_ID": "UK-08-R001",
            "Source_ID": "UK-08",
            "Exact_Source_Extract": "Verbatim",
            "Structured_Summary": "Deferred summary",
            "Validation_Status": "Approved",
            "Status": "Approved for RAG Integration",
        }
    )
    assert rec_ok.validation_status == "Approved"
    assert rec_ok.is_approved_for_rag is True
    assert rec_def.is_approved_for_rag is False


def test_phase3_unapproved_or_conflicted_fca_sysc_routes_to_human_review():
    """Ungrounded or conflicted FCA SYSC 6.1 queries with unapproved candidate FCG chunks must set requires_human_review=True."""
    from rag.generation.grounded_generator import GroundedGenerator

    candidate_chunk = RetrievalResult(
        chunk_id="UK-03-R001-C01",
        record_id="UK-03-R001",
        source_id="UK-03",
        regulation="FCA Financial Crime Guide - FCG 6",
        regulator="FCA",
        jurisdiction="UK",
        section_article="FCG 6.1.1",
        title="Scope",
        text="FCG 6 applies to firms subject to FCA financial-crime rules.",
        text_type="requirement_paraphrase",
        validation_status="Approved for RAG Integration - Pending SME Validation",
        is_approved_for_rag=False,
        similarity_score=0.72,
        distance=0.28,
    )
    mock_retriever = MagicMock()
    mock_retriever.retrieve.return_value = [candidate_chunk]
    gen = GroundedGenerator(retriever=mock_retriever)
    structured = gen.generate_structured_response(
        query="What does FCA SYSC 6.1 require?",
        filter_approved_only=False,
        request_id="REQ-CAND-TEST",
    )
    assert structured.grounded is False
    assert structured.metadata.has_candidate_evidence is True
    assert structured.metadata.approved_evidence_count == 0
    assert structured.metadata.requires_human_review is True


def test_phase3_human_review_persistence_dedup_restart_and_transitions(tmp_path):
    """Defect 1 (AI/RAG): Public & project review items persist across restarts, deduplicate cleanly, and enforce transitions."""
    orig_db = settings.human_review_db_path
    db_path = tmp_path / "hrq_test.sqlite3"
    settings.human_review_db_path = db_path
    reset_grounded_generator()

    try:
        with TestClient(app) as client:
            # 0. Empty queue only when there are genuinely no records
            assert client.get("/api/v1/projects/PRJ-EMPTY-HRQ/human-reviews").json() == []

            # 1. Public-corpus FCA SYSC 6.1 query -> routed to Human Review
            r1 = client.post("/api/v1/rag/analyze", json={"query": "FCA SYSC 6.1"})
            assert r1.status_code == 200
            d1 = r1.json()
            assert d1["metadata"]["approved_evidence_count"] == 5
            assert d1["metadata"]["has_candidate_evidence"] is False
            assert d1["metadata"]["requires_human_review"] is True
            assert all(ev["corpus_source"] == "PUBLIC_SHARED" for ev in d1["retrieved_evidence"])

            # 2. Repeat identical public query -> deduplicated in OPEN state (occurrence_count=2)
            r2 = client.post("/api/v1/query", json={"query": "  FCA   SYSC 6.1 "})
            assert r2.status_code == 200

            # 3. Project + tenant scoped query -> stored under PRJ-HRQ-001 / TNT-HRQ
            r3 = client.post(
                "/api/v1/rag/analyze",
                json={
                    "query": "FCA SYSC 6.1",
                    "project_id": "PRJ-HRQ-001",
                    "context": {"tenant_id": "TNT-HRQ"},
                },
            )
            assert r3.status_code == 200

            public_list = client.get("/api/v1/human-reviews?public_only=true").json()
            assert len(public_list) == 1
            pub_item = public_list[0]
            assert pub_item["scope_type"] == "PUBLIC"
            assert pub_item["project_id"] is None
            assert pub_item["status"] == "OPEN"
            assert pub_item["occurrence_count"] == 2
            assert pub_item["approved_evidence_count"] == 5
            assert pub_item["created_at"] and pub_item["updated_at"]
            pub_id = pub_item["review_id"]

            proj_list = client.get("/api/v1/projects/PRJ-HRQ-001/human-reviews").json()
            assert len(proj_list) == 1
            assert proj_list[0]["project_id"] == "PRJ-HRQ-001"
            assert proj_list[0]["tenant_id"] == "TNT-HRQ"
            assert proj_list[0]["scope_type"] == "TENANT"
            assert len(client.get("/api/v1/human-reviews?tenant_id=TNT-HRQ").json()) == 1

        # 4. Simulate full service/singleton restart against the same SQLite DB
        reset_human_review_store()
        with TestClient(app) as client_restarted:
            reloaded = client_restarted.get(f"/api/v1/human-reviews/{pub_id}")
            assert reloaded.status_code == 200
            assert reloaded.json()["occurrence_count"] == 2
            assert reloaded.json()["status"] == "OPEN"

            # 5. Valid transitions: OPEN -> UNDER_REVIEW -> RESOLVED
            u1 = client_restarted.patch(
                f"/api/v1/human-reviews/{pub_id}",
                json={"status": "UNDER_REVIEW", "reviewed_by": "sme@abc.org"},
            )
            assert u1.status_code == 200
            assert u1.json()["status"] == "UNDER_REVIEW"

            u2 = client_restarted.patch(
                f"/api/v1/human-reviews/{pub_id}",
                json={"status": "RESOLVED", "reviewer_notes": "Confirmed FCG guidance scope"},
            )
            assert u2.status_code == 200
            assert u2.json()["status"] == "RESOLVED"

            # 6. Invalid direct transition: RESOLVED -> UNDER_REVIEW rejected with 409
            bad_trans = client_restarted.patch(
                f"/api/v1/human-reviews/{pub_id}",
                json={"status": "UNDER_REVIEW"},
            )
            assert bad_trans.status_code == 409

            # 7. Non-existent ID returns 404
            missing = client_restarted.patch(
                "/api/v1/human-reviews/HRQ-DOESNOTEXIST",
                json={"status": "RESOLVED"},
            )
            assert missing.status_code == 404
    finally:
        settings.human_review_db_path = orig_db
        reset_grounded_generator()


def test_phase3_human_review_persistence_error_does_not_crash_query(monkeypatch):
    """Persistence failures are logged safely without breaking query execution."""
    reset_grounded_generator()
    store = get_human_review_store()
    monkeypatch.setattr(
        store,
        "enqueue_from_response",
        MagicMock(side_effect=HumanReviewPersistenceError("Simulated disk I/O error")),
    )
    with TestClient(app) as client:
        res = client.post("/api/v1/query", json={"query": "FCA SYSC 6.1"})
    assert res.status_code == 200
    assert res.json()["metadata"]["requires_human_review"] is True


def test_phase4_tenant_retrieval_separation_and_prj_fcfba0_empty(tmp_path):
    """Defect 2: project_id metadata is preserved; PRJ-FCFBA0 empty fails closed; strict cross-tenant isolation."""
    orig_tenant = settings.tenant_chroma_persist_dir
    orig_db = settings.human_review_db_path
    tenant_dir = tmp_path / "tenant_chroma"
    settings.tenant_chroma_persist_dir = tenant_dir
    settings.human_review_db_path = tmp_path / "hrq.sqlite3"
    reset_grounded_generator()

    try:
        embedder = EmbeddingManager()
        public_store = ChromaVectorStore(
            persist_dir=STAGED_CHROMA,
            collection_name="canonical_regulatory_records",
        )
        tenant_store = get_tenant_vector_store()
        indexer = TenantDocumentIndexer(vector_store=tenant_store, embedding_manager=embedder)

        # 1. Confirm PRJ-FCFBA0 has zero tenant documents -> tenant_only query returns truthful empty gap
        assert indexer.count_project_chunks("PRJ-FCFBA0") == 0
        with TestClient(app) as client:
            res_empty = client.post(
                "/api/v1/rag/analyze",
                json={
                    "query": "FCA SYSC 6.1",
                    "project_id": "PRJ-FCFBA0",
                    "context": {"scope": "tenant_only"},
                },
            )
            assert res_empty.status_code == 200
            d_empty = res_empty.json()
            assert d_empty["status"] == ResponseStatus.INSUFFICIENT_EVIDENCE.value
            assert d_empty["retrieved_evidence"] == []
            assert d_empty["gap"]["gap_type"] == "NO_RETRIEVED_EVIDENCE"
            assert "PRJ-FCFBA0" in d_empty["answer"]
            assert "no indexed tenant-specific documents" in d_empty["answer"].lower()

        # 2. Index private docs for Tenant A & Tenant B (isolated from canonical 25-vector collection)
        indexer.index_documents(
            project_id="PRJ-TENANT-A",
            tenant_id="TNT-A",
            documents=[
                {
                    "chunk_id": "TA-DOC-01",
                    "record_id": "TA-R01",
                    "title": "Tenant A SYSC Financial Crime Control Standard",
                    "text": "Tenant A requires annual senior management attestation under FCA SYSC 6.1 internal policy.",
                    "section_article": "Policy 6.1-A",
                    "jurisdiction": "UK",
                    "validation_status": "Approved",
                    "is_approved_for_rag": True,
                }
            ],
        )
        indexer.index_documents(
            project_id="PRJ-TENANT-B",
            tenant_id="TNT-B",
            documents=[
                {
                    "chunk_id": "TB-DOC-01",
                    "record_id": "TB-R01",
                    "title": "Tenant B Confidential Escalation Policy",
                    "text": "Tenant B private SYSC escalation matrix confidential.",
                    "section_article": "Policy 9.9-B",
                    "jurisdiction": "UK",
                    "validation_status": "Approved",
                    "is_approved_for_rag": True,
                }
            ],
        )

        # Canonical collection count MUST remain strictly 25
        assert public_store.get_collection_stats()["total_vectors"] == 25

        retriever = RegulatoryRetriever(
            embedding_manager=embedder,
            vector_store=public_store,
            tenant_vector_store=tenant_store,
        )

        # 3. Tenant A strict tenant_only -> ONLY TA-DOC-01 with TENANT_PRIVATE source & tenant_id
        ta_only = retriever.retrieve(
            "FCA SYSC 6.1 financial crime control policy",
            top_k=5,
            project_id="PRJ-TENANT-A",
            tenant_only=True,
            tenant_id="TNT-A",
        )
        assert [r.chunk_id for r in ta_only] == ["TA-DOC-01"]
        assert ta_only[0].project_id == "PRJ-TENANT-A"
        assert ta_only[0].tenant_id == "TNT-A"
        assert ta_only[0].corpus_source == "TENANT_PRIVATE"

        # 3b. Wrong tenant_id or wrong project_id returns 0 chunks (strict isolation)
        assert retriever.retrieve("FCA SYSC 6.1", top_k=5, project_id="PRJ-TENANT-A", tenant_only=True, tenant_id="TNT-B") == []
        assert retriever.retrieve("FCA SYSC 6.1", top_k=5, project_id="PRJ-WRONG-999", tenant_only=True) == []

        # 3c. HTTP response preserves corpus_source / project_id / tenant_id on retrieved_evidence
        reset_grounded_generator()
        with TestClient(app) as client:
            http_tenant = client.post(
                "/api/v1/rag/analyze",
                json={
                    "query": "What does Tenant A internal policy require for SYSC 6.1?",
                    "project_id": "PRJ-TENANT-A",
                    "context": {"scope": "tenant_only", "tenant_id": "TNT-A"},
                },
            )
            assert http_tenant.status_code == 200
            ev_list = http_tenant.json()["retrieved_evidence"]
            assert len(ev_list) == 1
            assert ev_list[0]["corpus_source"] == "TENANT_PRIVATE"
            assert ev_list[0]["project_id"] == "PRJ-TENANT-A"
            assert ev_list[0]["tenant_id"] == "TNT-A"

        # 4. Tenant A default (shared approved + own tenant) -> distinguishes TENANT_PRIVATE vs PUBLIC_SHARED, never TB-DOC-01
        ta_mixed = retriever.retrieve(
            "FCA SYSC 6.1 financial crime",
            top_k=10,
            project_id="PRJ-TENANT-A",
            tenant_only=False,
        )
        ta_mixed_ids = {r.chunk_id for r in ta_mixed}
        assert "TA-DOC-01" in ta_mixed_ids
        assert "TB-DOC-01" not in ta_mixed_ids
        assert any(r.corpus_source == "PUBLIC_SHARED" and r.project_id is None and r.is_approved_for_rag for r in ta_mixed)
        assert any(r.corpus_source == "TENANT_PRIVATE" and r.project_id == "PRJ-TENANT-A" for r in ta_mixed)

        # 5. Public query (project_id=None) -> NEVER sees Tenant A or Tenant B docs
        pub_only = retriever.retrieve(
            "Tenant A annual senior management attestation confidential",
            top_k=10,
            project_id=None,
        )
        assert all(r.project_id is None for r in pub_only)
        assert "TA-DOC-01" not in {r.chunk_id for r in pub_only}
        assert "TB-DOC-01" not in {r.chunk_id for r in pub_only}
    finally:
        settings.tenant_chroma_persist_dir = orig_tenant
        settings.human_review_db_path = orig_db
        reset_grounded_generator()


def test_phase5_purge_route_requires_signed_auth_and_safe_disposable_tenant_purge(tmp_path):
    """Defect 3: Confirm /internal/v1/tenant/projects/purge enforces signed auth (401 unauthenticated) while safe tenant purge protects canonical stores."""
    reset_grounded_generator()
    with TestClient(app) as client:
        res = client.post("/internal/v1/tenant/projects/purge", json={"project_id": "PRJ-DISPOSABLE-TEST", "fence_epoch": 1})
        assert res.status_code == 401

    # Verify underlying tenant purge helper works ONLY on disposable tenant store and protects canonical store
    tenant_store = ChromaVectorStore(
        persist_dir=tmp_path / "purge_tenant_db",
        collection_name="tenant_project_documents",
    )
    indexer = TenantDocumentIndexer(vector_store=tenant_store, embedding_manager=EmbeddingManager())
    indexer.index_documents(
        project_id="PRJ-DISPOSABLE-TEST",
        documents=[{"chunk_id": "DISP-1", "record_id": "D1", "text": "Disposable test doc"}],
    )
    indexer.index_documents(
        project_id="PRJ-KEEP-ME",
        documents=[{"chunk_id": "KEEP-1", "record_id": "K1", "text": "Project to keep"}],
    )

    deleted = tenant_store.delete_by_project_id("PRJ-DISPOSABLE-TEST")
    assert deleted == 1
    assert indexer.count_project_chunks("PRJ-DISPOSABLE-TEST") == 0
    assert indexer.count_project_chunks("PRJ-KEEP-ME") == 1

    with pytest.raises(ValueError):
        tenant_store.delete_by_project_id("   ")

    # Canonical & legacy shared collections must reject any tenant purge attempt
    canonical_store = ChromaVectorStore(
        persist_dir=STAGED_CHROMA,
        collection_name="canonical_regulatory_records",
    )
    with pytest.raises(PermissionError):
        canonical_store.delete_by_project_id("PRJ-DISPOSABLE-TEST")
    assert canonical_store.get_collection_stats()["total_vectors"] == 25
