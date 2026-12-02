# ABC Shield AI/RAG — Final Test & Live Verification Results

## 1. Environment & Canonical Governance Script

- **Command**:
  ```powershell
  cd "D:\FInregTech Shipyard\abc-shield-ai"
  powershell -ExecutionPolicy Bypass -File "D:\FInregTech Shipyard\abc-shield-ai\scripts\verify_environment.ps1"
  ```
- **Observed Result**: **8 / 8 Checks PASS** (`ALL CHECKS PASSED.` with live Uvicorn on `http://127.0.0.1:8001`):
  1. `.venv` Python: `D:\FInregTech Shipyard\abc-shield-ai\.venv\Scripts\python.exe` — **PASS**
  2. Python 3.12 Version: `Python 3.12.10` — **PASS**
  3. `openpyxl` Dependency: `declared_in_requirements=True, imported_version=3.1.5` — **PASS**
  4. Embedding Runtime: `backend=sentence-transformers, dim=384, st=True, scipy=True, onnx=True` — **PASS**
  5. Canonical ChromaDB Dir: `data\staging\madhesh_handover\step6\chroma_db` — **PASS**
  6. Canonical Collection: `canonical_regulatory_records` — **PASS**
  7. 25 Records & Governance: `count=25, sources=EU-01,UK-01,UK-02,UK-03,UK-09, approved=True, approved_status=True` — **PASS**
  8. Uvicorn Readiness: `status=ok, pipeline=True, chroma=connected` — **PASS**

---

## 2. Full Automated AI/RAG Regression Suite

- **Command**:
  ```powershell
  cd "D:\FInregTech Shipyard\abc-shield-ai"
  .\.venv\Scripts\python.exe -m pytest tests/ --tb=short -q
  ```
- **Observed Final Result**:
  - **Passed**: `914`
  - **Failed**: `0`
  - **Skipped**: `0`
  - **Duration**: `37.25s`
- **Included Test Coverage**:
  - Existing AI/RAG unit, ingestion, chunking, normalized record schema, embeddings, ChromaDB indexing, grounded generation, conflict detection, gap handling, evaluation, FastAPI API endpoints, health/readiness, and security/tenant-isolation suites.
  - All `7` defect remediation & regression tests in `tests/test_uat_03_dec_2026_defects.py` covering canonical 25/25 + 5 FCA chunks, normalizer approval preservation, unapproved/conflicted `FCA SYSC 6.1` review routing, HRQ SQLite persistence across restarts, duplicate deduplication, `project_id`/`tenant_id` filtering, `corpus_source` (`PUBLIC_SHARED`/`TENANT_PRIVATE`), `PRJ-FCFBA0` truthful empty response, incorrect `project_id` isolation, disposable project purge, and canonical purge refusal.

---

## 3. Live Port `8001` Uvicorn & Process-Restart Verification

- **External Services Check**: `Backend 8000 open: False`, `Frontend 5173 open: False`.
- **AI/RAG Server Test Configuration**: Started real `uvicorn api.main:app --host 127.0.0.1 --port 8001` against isolated temp `HUMAN_REVIEW_DB_PATH` and `TENANT_CHROMA_PERSIST_DIR` (preserving repository `data/`).
- **Observed Live HTTP Results**:
  1. `GET /health` -> `200 OK` (`status='ok'`, `rag_pipeline_initialized=True`, `chromadb_status='connected'`).
  2. `GET /api/v1/projects/PRJ-EMPTY-LIVE/human-reviews` -> `200 OK []` (empty only when zero persisted items exist).
  3. `POST /api/v1/rag/analyze` (`{"query": "FCA SYSC 6.1"}`) -> `200 OK` (`status='CONFLICTING_EVIDENCE'`, `grounded=False`, `approved_evidence_count=5`, `requires_human_review=True`, all 5 `retrieved_evidence[*].corpus_source == 'PUBLIC_SHARED'`).
  4. Duplicate `POST /api/v1/query` (`{"query": "FCA SYSC 6.1"}`) -> `GET /api/v1/human-reviews?public_only=true` returned single deduplicated item `HRQ-AA813FCD07CB` (`occurrence_count=2`, `status='OPEN'`).
  5. `POST /api/v1/rag/analyze` (`{"query": "FCA SYSC 6.1", "project_id": "PRJ-FCFBA0", "context": {"scope": "tenant_only"}}`) -> `200 OK`, `INSUFFICIENT_EVIDENCE`, `NO_RETRIEVED_EVIDENCE`, `retrieved_evidence=[]`, truthful answer: `"The available tenant evidence is insufficient to answer this question. Project 'PRJ-FCFBA0' currently has no indexed tenant-specific documents (public shared regulatory records are excluded under tenant-only scope)."`
  6. `POST /internal/v1/tenant/projects/purge` -> `404 Not Found` (live reproduction).
  7. **Process Termination & Fresh Restart Verification (`LIVE1` terminated -> `LIVE2` started on port `8001`)**:
     - `GET /api/v1/human-reviews/HRQ-AA813FCD07CB` -> `200 OK`, `occurrence_count=2`, `status='OPEN'`.
     - `PATCH /api/v1/human-reviews/HRQ-AA813FCD07CB` -> `OPEN -> UNDER_REVIEW` (`200`), `UNDER_REVIEW -> RESOLVED` (`200`), invalid `RESOLVED -> UNDER_REVIEW` (`409 Conflict`).
  8. Both temporary Uvicorn processes terminated cleanly after verification.

---

## 4. Blocked / Pending Cross-Module Tests

- **Main Backend (`8000`) & Builder Frontend (`5173`)**: Offline during execution and excluded by strict single-module ownership boundaries (**BLOCKED BY BACKEND** / **PENDING LIVE INTEGRATION TEST**).
