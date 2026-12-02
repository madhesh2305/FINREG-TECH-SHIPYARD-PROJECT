# ABC Shield AI/RAG — Test & Verification Results (03 Dec 2026)

## 1. Environment & Canonical Governance Verification

- **Command**:
  ```powershell
  powershell -ExecutionPolicy Bypass -File "D:\FInregTech Shipyard\abc-shield-ai\scripts\verify_environment.ps1" -SkipServiceProbe
  ```
- **Observed Outcome**: **7 / 7 Offline Checks PASS** (`ALL CHECKS PASSED.`, Check 8 Uvicorn Readiness skipped via `-SkipServiceProbe` as Uvicorn was not started as a daemon).
- **Details**:
  1. `.venv` Python: `D:\FInregTech Shipyard\abc-shield-ai\.venv\Scripts\python.exe` — **PASS**
  2. Python Version: `Python 3.12.10` — **PASS**
  3. `openpyxl`: `declared_in_requirements=True, imported_version=3.1.5` — **PASS**
  4. Embedding Runtime: `backend=sentence-transformers, dim=384, st=True, scipy=True, onnx=True` — **PASS**
  5. Canonical ChromaDB Dir: `data\staging\madhesh_handover\step6\chroma_db` — **PASS**
  6. Canonical Collection: `canonical_regulatory_records` — **PASS**
  7. 25 Records & Governance: `count=25, sources=EU-01,UK-01,UK-02,UK-03,UK-09, approved=True, approved_status=True` — **PASS**

---

## 2. Targeted New UAT Defect Test Suite (`tests/test_uat_03_dec_2026_defects.py`)

- **Command**:
  ```powershell
  cd "D:\FInregTech Shipyard\abc-shield-ai"
  .\.venv\Scripts\python.exe -m pytest tests/test_uat_03_dec_2026_defects.py -v --tb=short
  ```
- **Coverage (`7` tests, included in full run below)**:
  - `test_phase2_25_canonical_and_5_fca_chunks_approved_no_duplicates`: Validates 25 unique canonical records + all 5 `UK-03` FCA FCG chunks in JSON & ChromaDB.
  - `test_phase2_reindexing_preserves_approval_and_blocks_deferred`: Validates `RegulatoryDataNormalizer` preserves `"Approved"` and keeps `Deferred` sources fail-closed.
  - `test_phase3_unapproved_or_conflicted_fca_sysc_routes_to_human_review`: Validates FCG candidate chunks under `FCA SYSC 6.1` withhold grounded answers (`grounded=False`) and set `requires_human_review=True`.
  - `test_phase3_human_review_persistence_dedup_restart_and_transitions`: Validates `/api/v1/rag/analyze`, `/api/v1/query` persistence into SQLite, active deduplication (`occurrence_count=2`), survival across `reset_human_review_store()` restart simulation, `project_id` vs `PUBLIC` filtering, valid transitions (`OPEN -> UNDER_REVIEW -> RESOLVED`), `409` on invalid transitions, and `404` on unknown IDs.
  - `test_phase3_human_review_persistence_error_does_not_crash_query`: Validates guarded logging of `HumanReviewPersistenceError` without breaking `/api/v1/query`.
  - `test_phase4_tenant_retrieval_separation_and_prj_fcfba0_empty`: Validates `PRJ-FCFBA0` truthful empty `NO_RETRIEVED_EVIDENCE`, real `TenantDocumentIndexer` storage preserving `project_id`, `tenant_only=True` isolation, default shared-approved + tenant merge, public query non-leakage, and untouched 25 canonical vectors.
  - `test_phase5_purge_route_404_and_safe_disposable_tenant_purge`: Reproduces `POST /internal/v1/tenant/projects/purge -> 404` and tests `delete_by_project_id` against `PRJ-DISPOSABLE-TEST` while confirming `PRJ-KEEP-ME`, empty `project_id` rejection (`ValueError`), and `canonical_regulatory_records` protection (`PermissionError`).

---

## 3. Full AI/RAG Automated Regression Suite

- **Command**:
  ```powershell
  cd "D:\FInregTech Shipyard\abc-shield-ai"
  .\.venv\Scripts\python.exe -m pytest tests/ --tb=short -q
  ```
- **Observed Final Result**: **`914 passed in 36.47s`** (`0 failed`, `0 skipped`).

---

## 4. External Module Tests Not Executed (Ownership Boundary)

- Main Backend (`D:\vishal-backend`, `feature/vishal-backend`) and Builder Frontend (`feature/harshini-frontend`) files/worktrees were neither accessed nor modified per mandatory module ownership rules.
- Live 3-tier E2E HTTP integration across ports `8000` + `8001` + `5173` for HRQ public-scope refresh and `POST /internal/v1/tenant/projects/purge` remains **BLOCKED BY BACKEND** until Vishal implements/aligns the Backend side.
