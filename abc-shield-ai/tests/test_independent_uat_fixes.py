"""Regression and verification tests for ABC Shield AI/RAG independent UAT fixes.

Covers:
A. Retrieval approval enforcement (approved, unapproved, missing, invalid/tampered metadata, pre-supplied chunks)
B. Evidence and provenance preservation (all 19 metadata fields + scores, no fabrication on missing fields)
C. Query response reliability (empty queries, empty retrieval, malformed Chroma/LLM outputs, controlled errors, CWD gap lookup)
D. Tenant isolation safeguards (fail-closed tenant_only without project_id, cross-project chunk overwrite guard, comparator scoping)
E. Human Review Queue safety (malformed SQLite JSON recovery, blank project_id fail-closed, audit-note preservation)
F. Logging and diagnostics (request_id / project_id correlation without sensitive leakage)
"""

import logging
import sqlite3
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.dependencies import get_grounded_generator, get_human_review_store, reset_grounded_generator
from config.settings import settings
from rag.generation.citations import Citation, CitationBuilder, ProvenanceRecord
from rag.generation.gap_handler import GapHandler, GapType
from rag.generation.grounded_generator import GroundedGenerator
from rag.generation.llm_interface import MockLLMProvider
from rag.output.structured_response import ResponseStatus, RetrievedEvidenceItem, StructuredAIResponse
from rag.pipeline.advice_adapter import AdviceRAGAdapter, AdviceWorkflowStatus
from rag.pipeline.advice_comparator import AdviceComparator, AdvisorAdviceItem
from rag.pipeline.human_review_store import HumanReviewStore
from rag.pipeline.tenant_indexer import TenantDocumentIndexer
from rag.retrieval.embeddings import EmbeddingManager
from rag.retrieval.retriever import RegulatoryRetriever, RetrievalResult
from rag.retrieval.vector_store import ChromaVectorStore


def _make_mock_embedding(vector=None):
    emb = MagicMock(spec=EmbeddingManager)
    emb.embed_text.return_value = vector or [0.1] * 384
    emb.embed_texts.return_value = [vector or [0.1] * 384]
    emb.embedding_dimension = 384
    return emb


# ==============================================================================
# A. Retrieval Approval Enforcement
# ==============================================================================


class TestRetrievalApprovalEnforcement:
    """Verify strict fail-closed approval enforcement across retrieval and generation."""

    @pytest.mark.parametrize(
        "raw_approved,raw_status",
        [
            (False, "Approved"),
            ("false", "Approved"),
            ("0", "Approved"),
            ("true", "Approved"),
            (1, "Approved"),
            (None, "Approved"),
            (True, "Candidate - Awaiting Approval"),
            (True, "Pending"),
            (True, "Deferred"),
            (True, ""),
            (True, None),
        ],
    )
    def test_invalid_or_unapproved_metadata_fails_closed(self, raw_approved, raw_status):
        """Non-boolean, false, missing, or non-SME validation_status always fail closed."""
        mock_store = MagicMock(spec=ChromaVectorStore)
        mock_store.query.return_value = [
            {
                "chunk_id": "BAD-APPR-01",
                "text": "THIS RECORD IS SME APPROVED in text body only.",
                "similarity_score": 0.91,
                "distance": 0.09,
                "metadata": {
                    "record_id": "REC-01",
                    "source_id": "UK-01",
                    "regulation": "Bribery Act 2010",
                    "jurisdiction": "UK",
                    "section_article": "Section 1",
                    "title": "Offence",
                    "validation_status": raw_status,
                    "is_approved_for_rag": raw_approved,
                },
            }
        ]
        retriever = RegulatoryRetriever(
            embedding_manager=_make_mock_embedding(),
            vector_store=mock_store,
        )

        # Even without filter_approved_only, the mapped flag must fail closed to False
        unfiltered = retriever.retrieve("Section 1 bribery", filter_approved_only=False)
        assert len(unfiltered) == 1
        assert unfiltered[0].is_approved_for_rag is False

        # Under filter_approved_only=True, it must be completely excluded
        approved_only = retriever.retrieve("Section 1 bribery", filter_approved_only=True)
        assert approved_only == []

    def test_valid_sme_approved_record_passes_when_approved_only(self):
        """Genuine boolean True with canonical SME Approved status is allowed under filter_approved_only=True."""
        mock_store = MagicMock(spec=ChromaVectorStore)
        mock_store.query.return_value = [
            {
                "chunk_id": "GOOD-APPR-01",
                "text": "Commercial organisations offence under Section 7.",
                "similarity_score": 0.92,
                "distance": 0.08,
                "metadata": {
                    "record_id": "UK-01-R004",
                    "source_id": "UK-01",
                    "regulation": "Bribery Act 2010",
                    "jurisdiction": "UK",
                    "section_article": "Section 7",
                    "title": "Failure to prevent bribery",
                    "validation_status": "SME Approved",
                    "is_approved_for_rag": True,
                },
            }
        ]
        retriever = RegulatoryRetriever(
            embedding_manager=_make_mock_embedding(),
            vector_store=mock_store,
        )
        results = retriever.retrieve("Section 7 bribery", filter_approved_only=True)
        assert len(results) == 1
        assert results[0].is_approved_for_rag is True

    def test_presupplied_unapproved_chunks_blocked_by_filter_approved_only(self):
        """GroundedGenerator must exclude pre-supplied unapproved chunks when filter_approved_only=True."""
        unapproved = RetrievalResult(
            chunk_id="UNAPPR-C01",
            record_id="REC-UNAPPR",
            source_id="UK-08",
            regulation="Deferred Guidance",
            regulator="FCA",
            jurisdiction="UK",
            section_article="SYSC 1.1",
            title="Deferred",
            text="Deferred requirement text.",
            text_type="requirement_paraphrase",
            validation_status="Candidate - Awaiting Approval",
            is_approved_for_rag=False,
            similarity_score=0.90,
            distance=0.10,
        )
        llm = MockLLMProvider()
        gen = GroundedGenerator(retriever=MagicMock(), llm_provider=llm)

        structured = gen.generate_structured_response(
            query="What does SYSC 1.1 require?",
            filter_approved_only=True,
            evidence_chunks=[unapproved],
        )
        assert llm.call_count == 0
        assert structured.status == ResponseStatus.UNAPPROVED_EVIDENCE
        assert structured.grounded is False
        assert structured.retrieved_evidence == []

    @pytest.mark.parametrize(
        "doc_payload,expected_approved",
        [
            (
                {
                    "chunk_id": "IDX-CASE-APPROVED-TRUE",
                    "text": "Approved tenant doc with explicit True flag.",
                    "validation_status": "Approved",
                    "is_approved_for_rag": True,
                },
                True,
            ),
            (
                {
                    "chunk_id": "IDX-CASE-APPROVED-MISSING",
                    "text": "Approved tenant doc missing is_approved_for_rag.",
                    "validation_status": "Approved",
                },
                False,
            ),
            (
                {
                    "chunk_id": "IDX-CASE-APPROVED-FALSE",
                    "text": "Approved tenant doc with explicit False flag.",
                    "validation_status": "Approved",
                    "is_approved_for_rag": False,
                },
                False,
            ),
            (
                {
                    "chunk_id": "IDX-CASE-APPROVED-STR-TRUE",
                    "text": "Approved tenant doc with string true flag.",
                    "validation_status": "Approved",
                    "is_approved_for_rag": "true",
                },
                False,
            ),
            (
                {
                    "chunk_id": "IDX-CASE-APPROVED-INT-1",
                    "text": "Approved tenant doc with integer 1 flag.",
                    "validation_status": "Approved",
                    "is_approved_for_rag": 1,
                },
                False,
            ),
            (
                {
                    "chunk_id": "IDX-CASE-CANDIDATE-TRUE",
                    "text": "Candidate tenant doc with explicit True flag.",
                    "validation_status": "Candidate - Awaiting Approval",
                    "is_approved_for_rag": True,
                },
                False,
            ),
        ],
    )
    def test_tenant_indexer_dual_approval_enforcement(self, tmp_path, doc_payload, expected_approved):
        """TenantDocumentIndexer approves ONLY when is_approved_for_rag is strict bool True AND status is SME-approved."""
        store = ChromaVectorStore(
            persist_dir=tmp_path / "tenant_dual_gate",
            collection_name="tenant_project_documents",
        )
        indexer = TenantDocumentIndexer(vector_store=store, embedding_manager=_make_mock_embedding())
        indexer.index_documents(project_id="PRJ-DUAL-GATE", documents=[doc_payload])

        retriever = RegulatoryRetriever(
            embedding_manager=_make_mock_embedding(),
            vector_store=MagicMock(spec=ChromaVectorStore),
            tenant_vector_store=store,
        )
        unrestricted = retriever.retrieve(
            "tenant doc",
            project_id="PRJ-DUAL-GATE",
            tenant_only=True,
            filter_approved_only=False,
        )
        assert len(unrestricted) == 1
        assert unrestricted[0].is_approved_for_rag is expected_approved

        approved_only = retriever.retrieve(
            "tenant doc",
            project_id="PRJ-DUAL-GATE",
            tenant_only=True,
            filter_approved_only=True,
        )
        if expected_approved:
            assert [r.chunk_id for r in approved_only] == [doc_payload["chunk_id"]]
        else:
            assert approved_only == []

    def test_tenant_indexer_fails_closed_when_approval_metadata_omitted(self, tmp_path):
        """TenantDocumentIndexer must default missing validation_status to unapproved Candidate status."""
        store = ChromaVectorStore(
            persist_dir=tmp_path / "tenant_chroma",
            collection_name="tenant_project_documents",
        )
        indexer = TenantDocumentIndexer(vector_store=store, embedding_manager=_make_mock_embedding())
        indexer.index_documents(
            project_id="PRJ-FAIL-CLOSED",
            documents=[{"chunk_id": "PRJ-FAIL-CLOSED-C01", "text": "Tenant doc without approval fields"}],
        )
        retriever = RegulatoryRetriever(
            embedding_manager=_make_mock_embedding(),
            vector_store=MagicMock(spec=ChromaVectorStore),
            tenant_vector_store=store,
        )
        # Cannot enter approved-only results
        assert retriever.retrieve("Tenant doc", project_id="PRJ-FAIL-CLOSED", tenant_only=True, filter_approved_only=True) == []
        # Unrestricted tenant query returns it clearly marked unapproved
        unrestricted = retriever.retrieve("Tenant doc", project_id="PRJ-FAIL-CLOSED", tenant_only=True, filter_approved_only=False)
        assert len(unrestricted) == 1
        assert unrestricted[0].is_approved_for_rag is False
        assert unrestricted[0].validation_status == "Candidate - Awaiting Approval"


# ==============================================================================
# B. Evidence and Provenance Preservation
# ==============================================================================


class TestProvenancePreservation:
    """Verify all 19 metadata fields + scores survive retrieval, ranking, response, and JSON serialization."""

    def test_all_19_metadata_fields_and_scores_survive_pipeline(self):
        mock_store = MagicMock(spec=ChromaVectorStore)
        mock_store.query.return_value = [
            {
                "chunk_id": "UK-01-R004-C01",
                "text": "Section 7 commercial organisation prevention procedures requirement.",
                "similarity_score": 0.9123,
                "distance": 0.0877,
                "metadata": {
                    "record_id": "UK-01-R004",
                    "source_id": "UK-01",
                    "regulation": "Bribery Act 2010",
                    "regulator": "UK Parliament",
                    "jurisdiction": "UK",
                    "section_article": "Section 7",
                    "title": "Failure of commercial organisations to prevent bribery",
                    "topic": "Corporate Liability",
                    "official_source": "https://www.legislation.gov.uk/ukpga/2010/23/section/7",
                    "version_date": "2010-04-08",
                    "effective_date": "2011-07-01",
                    "validation_status": "Approved",
                    "validation_date": "20 October 2026",
                    "is_approved_for_rag": True,
                    "text_type": "retrieval_text",
                    "authority_level": "A",
                    "source_type": "Primary Legislation",
                    "chunk_index": 2,
                    "total_chunks": 5,
                },
            }
        ]
        retriever = RegulatoryRetriever(
            embedding_manager=_make_mock_embedding(),
            vector_store=mock_store,
        )
        gen = GroundedGenerator(retriever=retriever, llm_provider=MockLLMProvider())
        structured = gen.generate_structured_response(
            query="What does Section 7 of the Bribery Act require?",
            request_id="REQ-PROV-19",
        )
        payload = structured.model_dump()
        assert len(payload["retrieved_evidence"]) == 1
        ev = payload["retrieved_evidence"][0]
        cit = payload["citations"][0]
        prov = payload["provenance"][0]

        expected_fields = {
            "chunk_id": "UK-01-R004-C01",
            "record_id": "UK-01-R004",
            "source_id": "UK-01",
            "regulation": "Bribery Act 2010",
            "regulator": "UK Parliament",
            "jurisdiction": "UK",
            "section_article": "Section 7",
            "title": "Failure of commercial organisations to prevent bribery",
            "topic": "Corporate Liability",
            "official_source": "https://www.legislation.gov.uk/ukpga/2010/23/section/7",
            "version_date": "2010-04-08",
            "effective_date": "2011-07-01",
            "validation_status": "Approved",
            "is_approved_for_rag": True,
            "text_type": "retrieval_text",
            "authority_level": "A",
            "source_type": "Primary Legislation",
            "chunk_index": 2,
            "total_chunks": 5,
        }
        for key, val in expected_fields.items():
            assert ev[key] == val, f"RetrievedEvidenceItem missing/mismatched {key}"
            assert cit[key] == val, f"Citation missing/mismatched {key}"

        for key, val in expected_fields.items():
            if key != "title" or val:
                if key in prov:
                    assert prov[key] == val, f"ProvenanceRecord missing/mismatched {key}"

        assert ev["similarity_score"] == 0.9123
        assert ev["similarity"] == 0.9123
        assert ev["distance"] == 0.0877
        assert prov["similarity_score"] == 0.9123
        assert cit["chunk_id"] == ev["chunk_id"]

    def test_missing_optional_metadata_remains_none_not_fabricated(self):
        """Missing optional fields must remain None and must never invent official URLs."""
        mock_store = MagicMock(spec=ChromaVectorStore)
        mock_store.query.return_value = [
            {
                "chunk_id": "OPT-C01",
                "text": "Requirement with sparse optional metadata.",
                "similarity_score": 0.77,
                "distance": 0.23,
                "metadata": {
                    "record_id": "OPT-R01",
                    "source_id": "UK-01",
                    "regulation": "Bribery Act 2010",
                    "jurisdiction": "UK",
                    "section_article": "Section 1",
                    "title": "Offence",
                    "validation_status": "Approved",
                    "is_approved_for_rag": True,
                },
            }
        ]
        retriever = RegulatoryRetriever(embedding_manager=_make_mock_embedding(), vector_store=mock_store)
        chunks = retriever.retrieve("Section 1", filter_approved_only=True)
        assert len(chunks) == 1
        ev = RetrievedEvidenceItem.from_retrieval_result(chunks[0])
        assert ev.official_source is None
        assert ev.topic is None
        assert ev.version_date is None
        assert ev.effective_date is None
        assert ev.authority_level is None
        assert ev.source_type is None
        assert ev.chunk_index is None
        assert ev.total_chunks is None


# ==============================================================================
# C. Query Response Reliability
# ==============================================================================


class TestQueryReliability:
    """Verify safe handling of malformed metadata, empty LLM output, and failures."""

    def test_malformed_chromadb_metadata_does_not_crash_retrieval(self):
        """Corrupted metadata dicts, None text, invalid numbers, and missing chunk_ids fail gracefully."""
        mock_store = MagicMock(spec=ChromaVectorStore)
        mock_store.query.return_value = [
            "not-a-dict",
            {"chunk_id": "   ", "text": "missing chunk id", "metadata": {}},
            {
                "chunk_id": "VALID-SPARSE-01",
                "text": None,
                "similarity_score": "not-a-float",
                "distance": float("nan"),
                "metadata": None,
            },
            {
                "chunk_id": "VALID-BAD-INTS-02",
                "text": "Bribery offence Section 1.",
                "similarity_score": 0.81,
                "distance": 0.19,
                "metadata": {
                    "record_id": "REC-02",
                    "source_id": "UK-01",
                    "regulation": "Bribery Act 2010",
                    "jurisdiction": "UK",
                    "section_article": "Section 1",
                    "title": "Section 1",
                    "validation_status": "Approved",
                    "is_approved_for_rag": True,
                    "chunk_index": "not-an-int",
                    "total_chunks": True,
                },
            },
        ]
        retriever = RegulatoryRetriever(embedding_manager=_make_mock_embedding(), vector_store=mock_store)
        results = retriever.retrieve("Section 1")
        assert len(results) == 2
        sparse = next(r for r in results if r.chunk_id == "VALID-SPARSE-01")
        assert sparse.text == ""
        assert sparse.similarity_score == 0.0
        assert sparse.is_approved_for_rag is False

        bad_ints = next(r for r in results if r.chunk_id == "VALID-BAD-INTS-02")
        assert bad_ints.chunk_index is None
        assert bad_ints.total_chunks is None
        assert bad_ints.is_approved_for_rag is True

    def test_chromadb_raw_query_handles_none_elements_safely(self, tmp_path):
        """ChromaVectorStore.query tolerates None document/metadata/distance entries."""
        store = ChromaVectorStore(persist_dir=tmp_path / "chroma_malformed", collection_name="test_col")
        mock_col = MagicMock()
        mock_col.count.return_value = 1
        mock_col.query.return_value = {
            "ids": [["C-01"]],
            "documents": [[None]],
            "metadatas": [[None]],
            "distances": [[None]],
        }
        store._collection = mock_col
        hits = store.query([0.1] * 384, top_k=5)
        assert hits == [
            {
                "chunk_id": "C-01",
                "text": "",
                "metadata": {},
                "distance": 0.0,
                "similarity_score": 0.0,
            }
        ]

    def test_empty_or_none_llm_output_does_not_crash_generator(self):
        """Empty or None LLM outputs transition cleanly to INSUFFICIENT_EVIDENCE without AttributeError."""
        mock_llm = MagicMock()
        mock_llm.generate.return_value = None
        chunk = RetrievalResult(
            chunk_id="UK-01-R001-C01",
            record_id="UK-01-R001",
            source_id="UK-01",
            regulation="Bribery Act 2010",
            regulator="UK Parliament",
            jurisdiction="UK",
            section_article="Section 1",
            title="Bribing another person",
            text="Bribery Act Section 1 text.",
            text_type="retrieval_text",
            validation_status="Approved",
            is_approved_for_rag=True,
            similarity_score=0.90,
            distance=0.10,
        )
        gen = GroundedGenerator(retriever=MagicMock(), llm_provider=mock_llm)
        structured = gen.generate_structured_response(query="What is Section 1?", evidence_chunks=[chunk])
        assert structured.status == ResponseStatus.INSUFFICIENT_EVIDENCE
        assert structured.grounded is False
        assert structured.citations == []

    def test_controlled_embedding_and_vector_store_failures(self, caplog):
        """Embedding and vector store failures wrap safely in AdviceRAGAdapter and log diagnostics cleanly."""
        bad_embedder = MagicMock(spec=EmbeddingManager)
        bad_embedder.embed_text.side_effect = RuntimeError("Embedding runtime unavailable")
        retriever = RegulatoryRetriever(embedding_manager=bad_embedder, vector_store=MagicMock(spec=ChromaVectorStore))
        gen = GroundedGenerator(retriever=retriever, llm_provider=MockLLMProvider())
        adapter = AdviceRAGAdapter(generator=gen)

        with caplog.at_level(logging.ERROR):
            res = adapter.execute_advice_rag(
                query="What does Section 7 require?",
                request_id="REQ-ERR-01",
                project_id="PRJ-ERR",
                raise_exceptions=False,
            )
        assert res.external_status == "ERROR"
        assert res.workflow_status == AdviceWorkflowStatus.RAG_ERROR
        assert res.response.status == ResponseStatus.ERROR
        assert "REQ-ERR-01" in caplog.text

        # HTTP endpoint masks internal stack details behind 500 JSON
        with patch.object(gen.retriever, "retrieve", side_effect=RuntimeError("Chroma I/O failure")):
            app.dependency_overrides[get_grounded_generator] = lambda: gen
            try:
                with TestClient(app) as client:
                    http_res = client.post("/api/v1/query", json={"query": "Section 7"})
                    assert http_res.status_code == 500
                    assert "Chroma I/O failure" not in http_res.text
            finally:
                app.dependency_overrides.clear()

    def test_gap_handler_canonical_lookup_independent_of_cwd(self, monkeypatch, tmp_path):
        """GapHandler resolves canonical records via package root even when CWD is unrelated."""
        GapHandler.reset_cache()
        monkeypatch.chdir(tmp_path)
        try:
            in_corpus = GapHandler._is_provision_in_canonical_corpus("Section 1", "Bribery Act Section 1")
            assert in_corpus is True
        finally:
            GapHandler.reset_cache()


# ==============================================================================
# D. Tenant Isolation Safeguards
# ==============================================================================


class TestTenantIsolationSafeguards:
    """Verify tenant-only fail-closed behavior, overwrite protection, and comparator isolation."""

    def test_missing_project_id_with_tenant_only_fails_closed(self):
        """Missing or blank project_id under tenant_only=True must NEVER fall back to public corpus."""
        public_store = MagicMock(spec=ChromaVectorStore)
        public_store.query.return_value = [
            {
                "chunk_id": "PUB-01",
                "text": "Public Bribery Act record.",
                "similarity_score": 0.95,
                "distance": 0.05,
                "metadata": {
                    "record_id": "UK-01-R001",
                    "source_id": "UK-01",
                    "regulation": "Bribery Act 2010",
                    "jurisdiction": "UK",
                    "section_article": "Section 1",
                    "title": "Offence",
                    "validation_status": "Approved",
                    "is_approved_for_rag": True,
                },
            }
        ]
        retriever = RegulatoryRetriever(
            embedding_manager=_make_mock_embedding(),
            vector_store=public_store,
        )
        assert retriever.retrieve("Section 1", project_id=None, tenant_only=True) == []
        assert retriever.retrieve("Section 1", project_id="   ", tenant_only=True) == []
        public_store.query.assert_not_called()

    def test_cross_project_chunk_id_overwrite_rejected(self, tmp_path):
        """Tenant B cannot overwrite an existing chunk_id already owned by Tenant A."""
        store = ChromaVectorStore(
            persist_dir=tmp_path / "tenant_overwrite",
            collection_name="tenant_project_documents",
        )
        indexer = TenantDocumentIndexer(vector_store=store, embedding_manager=_make_mock_embedding())
        indexer.index_documents(
            project_id="PRJ-OWNER-A",
            documents=[{"chunk_id": "SHARED-ID-01", "text": "Owner A secret policy", "validation_status": "Approved", "is_approved_for_rag": True}],
        )
        with pytest.raises(PermissionError):
            indexer.index_documents(
                project_id="PRJ-ATTACKER-B",
                documents=[{"chunk_id": "SHARED-ID-01", "text": "Overwritten by B", "validation_status": "Approved", "is_approved_for_rag": True}],
            )
        assert indexer.count_project_chunks("PRJ-OWNER-A") == 1

    def test_advice_comparator_honors_tenant_only_and_approved_only_context(self):
        """AdviceComparator respects context scope='tenant_only' and filter_approved_only=True."""
        mock_retriever = MagicMock(spec=RegulatoryRetriever)
        mock_retriever.retrieve.return_value = []
        comparator = AdviceComparator(retriever=mock_retriever, conflict_detector=MagicMock())
        comparator.conflict_detector.detect.return_value = []

        comparator.compare_advice(
            advisor_1=AdvisorAdviceItem(advice_id="A1", advice_text="Follow UK Bribery Act Section 7."),
            advisor_2=AdvisorAdviceItem(advice_id="A2", advice_text="Ensure adequate prevention procedures."),
            project_id="PRJ-CMP-1",
            context={"scope": "tenant_only", "tenant_id": "TNT-1", "filter_approved_only": True},
        )
        mock_retriever.retrieve.assert_called_once()
        _, kwargs = mock_retriever.retrieve.call_args
        assert kwargs["project_id"] == "PRJ-CMP-1"
        assert kwargs["tenant_only"] is True
        assert kwargs["tenant_id"] == "TNT-1"
        assert kwargs["filter_approved_only"] is True

    @pytest.mark.parametrize(
        "base_approved,context_payload,expected_approved",
        [
            # String "false" must NOT enable when base is False, and must NOT disable when base is True
            (False, {"filter_approved_only": "false"}, False),
            (True, {"filter_approved_only": "false"}, True),
            (False, {"approved_only": "false"}, False),
            (True, {"approved_only": "false"}, True),
            # Other non-boolean invalid values must not enable via bool() or weaken base=True
            (False, {"filter_approved_only": "true"}, False),
            (False, {"filter_approved_only": 1}, False),
            (True, {"filter_approved_only": 0}, True),
            (True, {"filter_approved_only": None}, True),
            (True, {"approved_only": []}, True),
            # Valid strict bool values behave properly without weakening base=True
            (False, {"filter_approved_only": True}, True),
            (False, {"approved_only": True}, True),
            (False, {"filter_approved_only": False}, False),
            (True, {"filter_approved_only": False}, True),
        ],
    )
    def test_advice_comparator_context_boolean_hardening(self, base_approved, context_payload, expected_approved):
        """Invalid or string boolean hints in comparator context never weaken or spuriously enable approval filtering."""
        mock_retriever = MagicMock(spec=RegulatoryRetriever)
        mock_retriever.retrieve.return_value = []
        comparator = AdviceComparator(retriever=mock_retriever, conflict_detector=MagicMock())
        comparator.conflict_detector.detect.return_value = []

        comparator.compare_advice(
            advisor_1=AdvisorAdviceItem(advice_id="A1", advice_text="Follow UK Bribery Act Section 7."),
            advisor_2=AdvisorAdviceItem(advice_id="A2", advice_text="Ensure adequate prevention procedures."),
            project_id="PRJ-CMP-BOOL",
            context=context_payload,
            filter_approved_only=base_approved,
        )
        mock_retriever.retrieve.assert_called_once()
        _, kwargs = mock_retriever.retrieve.call_args
        assert kwargs["filter_approved_only"] is expected_approved


# ==============================================================================
# E. Human Review Queue Safety
# ==============================================================================


class TestHumanReviewQueueSafety:
    """Verify HRQ resilience against malformed SQLite JSON, blank filters, and whitespace notes."""

    def test_malformed_sqlite_json_and_blank_notes_do_not_corrupt_or_crash(self, tmp_path):
        db_path = tmp_path / "hrq_safety.sqlite3"
        store = HumanReviewStore(db_path=db_path)

        # Insert malformed row directly into SQLite
        with sqlite3.connect(str(db_path)) as conn:
            conn.execute(
                """
                INSERT INTO human_review_items (
                    review_id, project_id, tenant_id, scope_type, request_id, query,
                    response_status, external_status, gap_type, reason,
                    retrieved_chunk_ids, retrieved_record_ids,
                    approved_evidence_count, candidate_evidence_count,
                    conflict_ids, status, reviewer_notes, reviewed_by,
                    occurrence_count, dedup_key, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "HRQ-MALFORMED-1",
                    "PRJ-HRQ-SAFE",
                    "TNT-SAFE",
                    "TENANT",
                    "REQ-MAL-1",
                    "What is FCA SYSC 6.1?",
                    "INSUFFICIENT_EVIDENCE",
                    "GAP_DETECTED",
                    "CONFLICTING_EVIDENCE",
                    "Conflict requires SME review.",
                    "{not valid json",
                    '{"unexpected": "object"}',
                    0,
                    1,
                    "[broken",
                    "OPEN",
                    "Initial SME note",
                    "sme@abc.org",
                    1,
                    "dedup-mal-1",
                    "2026-12-08T00:00:00+00:00",
                    "2026-12-08T00:00:00+00:00",
                ),
            )
            conn.commit()

        items = store.list_reviews(project_id="PRJ-HRQ-SAFE")
        assert len(items) == 1
        assert items[0].retrieved_chunk_ids == []
        assert items[0].retrieved_record_ids == []
        assert items[0].conflict_ids == []

        # Blank whitespace reviewer_notes must NOT overwrite existing reviewer_notes
        updated = store.update_status(
            review_id="HRQ-MALFORMED-1",
            new_status="UNDER_REVIEW",
            reviewer_notes="   ",
            reviewed_by="\t",
        )
        assert updated is not None
        assert updated.status == "UNDER_REVIEW"
        assert updated.reviewer_notes == "Initial SME note"
        assert updated.reviewed_by == "sme@abc.org"

    def test_blank_project_id_hrq_list_fails_closed(self, tmp_path):
        """Whitespace project_id must return [] in list_reviews and HTTP 422 on /projects/{project_id}/human-reviews."""
        store = HumanReviewStore(db_path=tmp_path / "hrq_blank.sqlite3")
        with sqlite3.connect(str(tmp_path / "hrq_blank.sqlite3")) as conn:
            conn.execute(
                """
                INSERT INTO human_review_items (
                    review_id, project_id, tenant_id, scope_type, request_id, query,
                    response_status, external_status, gap_type, reason,
                    retrieved_chunk_ids, retrieved_record_ids,
                    approved_evidence_count, candidate_evidence_count,
                    conflict_ids, status, reviewer_notes, reviewed_by,
                    occurrence_count, dedup_key, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "HRQ-OTHER-1",
                    "PRJ-SECRET",
                    None,
                    "TENANT",
                    "REQ-SEC-1",
                    "Secret project query",
                    "INSUFFICIENT_EVIDENCE",
                    "GAP_DETECTED",
                    None,
                    "Reason",
                    "[]",
                    "[]",
                    0,
                    0,
                    "[]",
                    "OPEN",
                    None,
                    None,
                    1,
                    "dedup-sec-1",
                    "2026-12-08T00:00:00+00:00",
                    "2026-12-08T00:00:00+00:00",
                ),
            )
            conn.commit()

        # Store method must fail closed instead of dropping WHERE clause
        assert store.list_reviews(project_id="   ", public_only=False) == []

        app.dependency_overrides[get_human_review_store] = lambda: store
        try:
            with TestClient(app) as client:
                res = client.get("/api/v1/projects/%20%20/human-reviews")
                assert res.status_code == 422
        finally:
            app.dependency_overrides.clear()
