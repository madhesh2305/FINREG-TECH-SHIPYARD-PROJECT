"""Automated tests for Windows Python 3.12 dependencies, canonical seeding, ONNX runtime parity, and fail-closed readiness."""

import json
import math
from pathlib import Path
import re
import subprocess
import sys
from unittest.mock import patch

import chromadb
from fastapi.testclient import TestClient
import numpy as np
import pytest

from api.dependencies import (
    check_chromadb_connectivity,
    check_pipeline_readiness,
    get_configured_vector_store,
    reset_grounded_generator,
)
from api.main import app
from config.settings import settings
from rag.ingestion.schemas import RegulatoryChunk
from rag.retrieval.embeddings import EmbeddingManager, _ONNXMiniLMAdapter
from rag.retrieval.vector_store import ChromaVectorStore
import scripts.seed_canonical_vectors as seeder


PROJECT_ROOT = Path(__file__).resolve().parent.parent
REQUIREMENTS_PATH = PROJECT_ROOT / "requirements.txt"
CANONICAL_CHUNKS_PATH = PROJECT_ROOT / "data" / "staging" / "fast_track" / "regulatory_chunks.json"
EXPECTED_SOURCE_IDS = {"EU-01", "UK-01", "UK-02", "UK-03", "UK-09"}


# ---------------------------------------------------------------------------
# 1. Python 3.12 & openpyxl Dependency Declaration Verification
# ---------------------------------------------------------------------------

def test_python_version_is_3_12():
    """Verify tests run under Python 3.12."""
    assert sys.version_info[:2] == (3, 12), f"Expected Python 3.12, got {sys.version}"


def test_openpyxl_declared_in_requirements_and_importable():
    """Verify openpyxl is declared cleanly without duplicates in requirements.txt and imports cleanly."""
    assert REQUIREMENTS_PATH.exists(), "requirements.txt missing"
    lines = [
        line.strip()
        for line in REQUIREMENTS_PATH.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    openpyxl_lines = [line for line in lines if re.match(r"^openpyxl([=<>!~].*)?$", line)]
    assert len(openpyxl_lines) == 1, f"Expected single openpyxl entry, found: {openpyxl_lines}"
    assert "==" in openpyxl_lines[0], f"Expected pinned openpyxl version, found: {openpyxl_lines[0]}"

    import openpyxl

    assert openpyxl.__version__ == openpyxl_lines[0].split("==", 1)[1]


# ---------------------------------------------------------------------------
# 2. Canonical Source Discovery & 25-Chunk Validation
# ---------------------------------------------------------------------------

def test_canonical_source_discovery_and_25_chunks_validation():
    """Verify canonical regulatory_chunks.json exists with exactly 25 governed chunks."""
    assert CANONICAL_CHUNKS_PATH.exists(), f"Missing canonical chunks at {CANONICAL_CHUNKS_PATH}"
    raw_items = json.loads(CANONICAL_CHUNKS_PATH.read_text(encoding="utf-8"))
    assert len(raw_items) == 25

    chunks = [RegulatoryChunk(**item) for item in raw_items]
    assert {c.source_id for c in chunks} == EXPECTED_SOURCE_IDS
    for chunk in chunks:
        assert chunk.is_approved_for_rag is False
        assert chunk.validation_status == "Approved for RAG Integration - Pending SME Validation"


# ---------------------------------------------------------------------------
# 3. Canonical Seeding & Fresh-Process Persistent Store Verification
# ---------------------------------------------------------------------------

def test_canonical_seeding_and_fresh_process_reopen(tmp_path, monkeypatch):
    """Run canonical seeding into isolated temp dir and verify persistence in a fresh subprocess."""
    target_dir = tmp_path / "step6" / "chroma_db"
    monkeypatch.setattr(seeder, "TARGET_PERSIST_DIR", target_dir)

    result = seeder.seed_canonical_vectors(reset=True)
    assert result["status"] == "SUCCESS"
    assert result["collection_name"] == "canonical_regulatory_records"
    assert result["embedding_model"] == "all-MiniLM-L6-v2"
    assert result["embedding_dimension"] == 384
    assert result["vector_count"] == 25
    assert Path(result["source_dataset"]).resolve() == CANONICAL_CHUNKS_PATH.resolve()

    # Reopen ChromaDB from disk in a completely fresh Python process
    verify_script = (
        "import json, math, chromadb; "
        f"c = chromadb.PersistentClient(path=r'{target_dir}'); "
        "col = c.get_collection('canonical_regulatory_records'); "
        "d = col.get(include=['metadatas', 'embeddings', 'documents']); "
        "out = {"
        "'count': len(d['ids']), "
        "'sources': sorted({m['source_id'] for m in d['metadatas']}), "
        "'all_unapproved': all(m['is_approved_for_rag'] is False for m in d['metadatas']), "
        "'all_pending': all(m['validation_status'] == 'Approved for RAG Integration - Pending SME Validation' for m in d['metadatas']), "
        "'dims': sorted({len(e) for e in d['embeddings']}), "
        "'all_finite': all(all(math.isfinite(float(x)) for x in e) for e in d['embeddings'])"
        "}; "
        "print(json.dumps(out))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", verify_script],
        capture_output=True,
        text=True,
        check=True,
    )
    verified = json.loads(proc.stdout.strip())
    assert verified["count"] == 25
    assert set(verified["sources"]) == EXPECTED_SOURCE_IDS
    assert verified["all_unapproved"] is True
    assert verified["all_pending"] is True
    assert verified["dims"] == [384]
    assert verified["all_finite"] is True


# ---------------------------------------------------------------------------
# 4. Embedding Runtime Parity & Windows Application Control Resilience
# ---------------------------------------------------------------------------

def test_onnx_fallback_activates_on_dll_block_and_matches_all_minilm_parity(monkeypatch):
    """Verify signed ONNX all-MiniLM-L6-v2 fallback matches SentenceTransformer parity and fails closed for other models."""
    saved_models = dict(EmbeddingManager._shared_models)
    saved_backends = dict(EmbeddingManager._shared_backends)
    try:
        EmbeddingManager._shared_models.clear()
        EmbeddingManager._shared_backends.clear()

        # Baseline vector from primary runtime (when available)
        baseline_em = EmbeddingManager(model_name="all-MiniLM-L6-v2")
        probe_text = "Section 7 failure of commercial organisations to prevent bribery under Bribery Act 2010"
        baseline_vec = np.asarray(baseline_em.embed_text(probe_text), dtype=np.float32)

        # Simulate Windows Application Control blocking SciPy/sentence-transformers DLL load
        EmbeddingManager._shared_models.clear()
        EmbeddingManager._shared_backends.clear()

        real_import = __import__

        def blocked_st_import(name, globals=None, locals=None, fromlist=(), level=0):
            if name == "sentence_transformers" or name.startswith("sentence_transformers."):
                raise OSError(
                    "[WinError 4551] An Application Control policy has blocked this file: scipy.libs\\libscipy_openblas.dll"
                )
            return real_import(name, globals, locals, fromlist, level)

        monkeypatch.setattr("builtins.__import__", blocked_st_import)

        fallback_em = EmbeddingManager(model_name="all-MiniLM-L6-v2")
        fallback_vec = np.asarray(fallback_em.embed_text(probe_text), dtype=np.float32)

        assert fallback_em.backend_name == "onnxruntime-minilm"
        assert fallback_em.embedding_dimension == 384
        assert fallback_vec.shape == (384,)
        assert math.isclose(float(np.linalg.norm(fallback_vec)), 1.0, rel_tol=1e-5)

        cosine_sim = float(np.dot(baseline_vec, fallback_vec))
        assert cosine_sim >= 0.9999, f"Expected parity >= 0.9999, got {cosine_sim}"

        # Batch embedding works identically
        batch = fallback_em.embed_texts(["Bribery Act 2010", "MLR 2017 CDD"])
        assert len(batch) == 2
        assert all(len(v) == 384 for v in batch)

        # Unsupported model must fail closed (never fake embeddings)
        other_em = EmbeddingManager(model_name="some-other-unverified-model")
        with pytest.raises(ImportError):
            other_em.embed_text("test")
    finally:
        EmbeddingManager._shared_models = saved_models
        EmbeddingManager._shared_backends = saved_backends


# ---------------------------------------------------------------------------
# 5. Fail-Closed Service Readiness & Recovery Tests
# ---------------------------------------------------------------------------

def test_fail_closed_readiness_missing_invalid_unavailable_and_recovery(tmp_path, monkeypatch):
    """Verify readiness fails closed on missing/empty/unavailable store and recovers when valid store returns."""
    client = TestClient(app)

    try:
        # A. Missing canonical directory -> fails closed
        missing_dir = tmp_path / "missing_chroma_db"
        monkeypatch.setattr(settings, "canonical_chroma_persist_dir", missing_dir)
        monkeypatch.setattr(settings, "chroma_persist_dir", missing_dir)
        reset_grounded_generator()

        with pytest.raises(FileNotFoundError):
            get_configured_vector_store()
        assert not missing_dir.exists(), "Must not auto-create missing canonical directory"
        assert check_chromadb_connectivity() is False
        assert check_pipeline_readiness() is False

        resp_missing = client.get("/health")
        assert resp_missing.status_code == 200
        assert resp_missing.json()["status"] == "degraded"
        assert resp_missing.json()["rag_pipeline_initialized"] is False
        assert resp_missing.json()["chromadb_status"] == "disconnected"

        # B. Empty/invalid collection (< 25 vectors) -> fails closed
        empty_dir = tmp_path / "empty_chroma_db"
        empty_dir.mkdir(parents=True, exist_ok=True)
        c = chromadb.PersistentClient(path=str(empty_dir))
        c.get_or_create_collection(name="canonical_regulatory_records")
        del c

        monkeypatch.setattr(settings, "canonical_chroma_persist_dir", empty_dir)
        monkeypatch.setattr(settings, "chroma_persist_dir", empty_dir)
        reset_grounded_generator()

        with pytest.raises(RuntimeError, match="insufficient vectors"):
            get_configured_vector_store()
        assert check_chromadb_connectivity() is False
        assert check_pipeline_readiness() is False

        resp_empty = client.get("/api/v1/health")
        assert resp_empty.status_code == 200
        assert resp_empty.json()["status"] == "degraded"
        assert resp_empty.json()["rag_pipeline_initialized"] is False
        assert resp_empty.json()["chromadb_status"] == "disconnected"

        # C. ChromaDB exception -> fails closed
        with patch("api.dependencies.get_configured_vector_store", side_effect=RuntimeError("ChromaDB offline")):
            assert check_chromadb_connectivity() is False
            assert check_pipeline_readiness() is False
            resp_err = client.get("/health")
            assert resp_err.status_code == 200
            assert resp_err.json()["status"] == "degraded"
            assert resp_err.json()["rag_pipeline_initialized"] is False

        # D. Restore valid canonical 25-vector store -> readiness recovers
        valid_dir = (PROJECT_ROOT / "data" / "staging" / "madhesh_handover" / "step6" / "chroma_db").resolve()
        monkeypatch.setattr(settings, "canonical_chroma_persist_dir", valid_dir)
        monkeypatch.setattr(settings, "chroma_persist_dir", valid_dir)
        reset_grounded_generator()

        store = get_configured_vector_store()
        assert store.get_collection_stats()["total_vectors"] == 25
        assert check_chromadb_connectivity() is True
        assert check_pipeline_readiness() is True

        resp_ok = client.get("/health")
        assert resp_ok.status_code == 200
        assert resp_ok.json()["status"] == "ok"
        assert resp_ok.json()["rag_pipeline_initialized"] is True
        assert resp_ok.json()["chromadb_status"] == "connected"
    finally:
        reset_grounded_generator()
