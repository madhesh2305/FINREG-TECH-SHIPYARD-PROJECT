# ABC Shield AI/RAG — Final UAT Defect Remediation Report

- **Project**: FINREG-TECH SHIPYARD / ABC SHIELD (`PRJ-FCFBA0` focus)
- **Assigned Module**: AI/RAG ONLY (`D:\FInregTech Shipyard\abc-shield-ai`)
- **Git Branch & Base Commit**: `ai-rag` @ `8fe89aa` (uncommitted remediation staged in working tree pending explicit review/approval)
- **Overall Status**: **AI/RAG-OWNED DEFECTS FIXED & VERIFIED (`914 passed`, live port `8001` process-restart verified); FULL 3-TIER E2E PENDING BACKEND INTEGRATION (`BLOCKED BY BACKEND`)**

---

## 1. Continuation Audit Findings (What Existed vs What Was Completed)

1. **Previously Completed Before This Continuation**:
   - SQLite-backed `HumanReviewStore` (`rag/pipeline/human_review_store.py`) and `/api/v1/human-reviews` routes (`api/routes/human_reviews.py`) wired into `query.py` (`api/routes/query.py`).
   - Isolated tenant ChromaDB configuration (`settings.tenant_chroma_persist_dir` = `data/tenant_chroma_db`, `tenant_project_documents`) separated from canonical `canonical_regulatory_records` (`25` vectors at `data/staging/madhesh_handover/step6/chroma_db`), `ChromaVectorStore._sanitize_metadata` preserving `project_id`, `TenantDocumentIndexer` (`rag/pipeline/tenant_indexer.py`), and `delete_by_project_id` canonical protection.
   - Four reports in `uat_submission_03_dec_2026/` preserved untouched.
2. **Additional Gaps Found & Repaired During This Final Audit**:
   - `RetrievedEvidenceItem` (`rag/output/structured_response.py`) dropped `project_id`, `tenant_id`, and had no `corpus_source` (`"PUBLIC_SHARED"` vs `"TENANT_PRIVATE"`) identifier in API responses. Fixed cleanly while preserving exact 11 top-level fields on `StructuredAIResponse` (`test_w53`).
   - `tenant_id` association was missing from `HumanReviewStore`, `RetrievalResult`, `ChromaVectorStore._sanitize_metadata`, `TenantDocumentIndexer`, `GroundedGenerator`, `AdviceRAGAdapter`, and `/api/v1/human-reviews` filtering. Fixed cleanly with backwards-compatible SQLite `ALTER TABLE` migration.
   - `GroundedGenerator.generate_response` (`rag/generation/grounded_generator.py`) returned a generic empty message on `tenant_only=True`; updated to return a clear truthful explanation naming `project_id` (e.g. `PRJ-FCFBA0`) and stating public shared sources were excluded under tenant-only scope.
   - Live OS-process restart persistence on Uvicorn port `8001` had not yet been exercised end-to-end; executed live dual-process Uvicorn verification on `127.0.0.1:8001` confirming HTTP persistence across real process termination and restart.

---

## 2. Defect-by-Defect Resolution Summary

### Defect 1 — Human Review Queue Persistence
- **Original Observation**: Regulatory query (`FCA SYSC 6.1`) indicated routing to Human Review, yet after application refresh the Human Review Queue appeared empty.
- **Root Cause**:
  1. AI/RAG previously had no persistent storage (fixed in SQLite `HumanReviewStore` + `tenant_id`/`project_id` propagation).
  2. Multi-tier application refresh queries Main Backend (`8000`) PostgreSQL `ConflictGap` / Human Review tables rather than AI/RAG (`8001`); Backend (`8000`) was offline (`port 8000 open: False`) and cannot be modified under module ownership rules.
- **Exact Files Changed**: `config/settings.py`, `api/dependencies.py`, `api/main.py`, `api/routes/query.py`, `api/routes/human_reviews.py`, `rag/pipeline/human_review_store.py`, `tests/conftest.py`, `tests/test_uat_03_dec_2026_defects.py`.
- **Correction Implemented**: Persistent SQLite `HumanReviewStore` storing `review_id` (`HRQ-...`), `project_id`, `tenant_id`, `scope_type` (`PUBLIC`/`TENANT`), `status`, timestamps, deduplicated `occurrence_count`, guarded error logging, validated status transitions (`OPEN -> UNDER_REVIEW -> RESOLVED | DISMISSED`, `409` on invalid transition), and genuine empty-queue responses (`[]`) when zero records exist.
- **Test Command**: `.\.venv\Scripts\python.exe -m pytest tests/test_uat_03_dec_2026_defects.py -v --tb=short` and live `uvicorn api.main:app --port 8001` dual-process restart check.
- **Actual Test Result**: AI/RAG persistence, dedup, `tenant_id`/`project_id`, transitions, error safety, and real Uvicorn process restart persistence (`HRQ-AA813FCD07CB`, `occ=2`) **PASSED**. Live UI/Backend refresh **not verified** (`8000` & `5173` offline).
- **Evidence**: `tests/test_uat_03_dec_2026_defects.py`, `uat_submission_final/AI_RAG_Final_Test_Results.md`.
- **External Dependency**: Vishal (`feature/vishal-backend`) PostgreSQL persistence/proxy for public/unapproved/withheld review items; Harshini UI live integration check afterward.
- **Final Status**: **FIXED** (AI/RAG local persistence & API `8001`) / **BLOCKED BY BACKEND** (Backend PostgreSQL sync) / **PENDING LIVE INTEGRATION TEST** (Frontend refresh via `8000`)

---

### Defect 2 — Tenant-Scoped Retrieval (`PRJ-FCFBA0`)
- **Original Observation**: Tenant-scoped query for `PRJ-FCFBA0` returned zero chunks.
- **Root Cause**:
  1. Verified disk/DB state: `data/tenant_chroma_db` does not exist yet on disk, `data/chroma_db/chroma.sqlite3` contains zero collections, and `PRJ-FCFBA0` genuinely has **0 uploaded/indexed tenant documents**. Truthful empty `NO_RETRIEVED_EVIDENCE` is expected and must not be fabricated from public records.
  2. Structural AI/RAG defects fixed: `project_id` & `tenant_id` omission in `ChromaVectorStore._sanitize_metadata`, missing separate tenant ChromaDB collection wiring, missing `corpus_source` / `project_id` / `tenant_id` on `RetrievalResult` & `RetrievedEvidenceItem`, and generic empty message under `tenant_only`.
- **Exact Files Changed**: `config/settings.py`, `rag/retrieval/vector_store.py`, `rag/retrieval/retriever.py`, `rag/pipeline/tenant_indexer.py`, `rag/output/structured_response.py`, `rag/generation/grounded_generator.py`, `rag/pipeline/advice_adapter.py`, `api/dependencies.py`, `.gitignore`, `tests/conftest.py`, `tests/test_uat_03_dec_2026_defects.py`.
- **Correction Implemented**: Explicit `project_id` & `tenant_id` preservation in `ChromaVectorStore`, separated `tenant_project_documents` collection (`data/tenant_chroma_db`), `TenantDocumentIndexer` using consistent 384-dim `all-MiniLM-L6-v2` embeddings, strict cross-tenant/wrong-project filtering, `corpus_source` (`TENANT_PRIVATE` / `PUBLIC_SHARED`), and clear truthful empty message naming `PRJ-FCFBA0`.
- **Test Command**: `.\.venv\Scripts\python.exe -m pytest tests/test_uat_03_dec_2026_defects.py::test_phase4_tenant_retrieval_separation_and_prj_fcfba0_empty -v` + live `/api/v1/rag/analyze` (`PRJ-FCFBA0`, `scope: tenant_only`).
- **Actual Test Result**: **PASS** (`PRJ-FCFBA0` truthful `INSUFFICIENT_EVIDENCE` / `NO_RETRIEVED_EVIDENCE`; indexed `PRJ-TENANT-A`/`TNT-A` isolated cleanly with `corpus_source="TENANT_PRIVATE"`).
- **Evidence**: `uat_submission_final/AI_RAG_Final_Test_Results.md`.
- **External Dependency**: Backend document upload ingestion trigger from Vishal if files exist for `PRJ-FCFBA0` in Backend storage.
- **Final Status**: **FIXED** (AI/RAG ingestion/retrieval/empty-state verified) / **BLOCKED BY BACKEND** (live document upload wiring for `PRJ-FCFBA0`)

---

### Defect 3 — Shared-Corpus vs Tenant-Corpus Separation
- **Original Observation**: Verify independent behavior and corpus-source metadata across public, tenant, absent-tenant, invalid-project, and cross-tenant scenarios.
- **Root Cause**: `RetrievedEvidenceItem` omitted `project_id`, `tenant_id`, and `corpus_source`; `RegulatoryRetriever` needed isolated `tenant_vector_store` + `tenant_id` strict filtering.
- **Exact Files Changed**: `rag/retrieval/retriever.py`, `rag/output/structured_response.py`, `rag/generation/grounded_generator.py`, `api/dependencies.py`, `tests/test_uat_03_dec_2026_defects.py`.
- **Correction Implemented**: Verified independent retrieval paths A–F (`PUBLIC_SHARED` vs `TENANT_PRIVATE`, absent tenant `PRJ-FCFBA0`, indexed `PRJ-TENANT-A`, incorrect `PRJ-WRONG-999`, wrong `tenant_id="TNT-B"`). Public evidence is never returned as private tenant evidence (`tenant_only=True`), and tenant documents never leak to public or foreign tenant queries.
- **Test Command**: `.\.venv\Scripts\python.exe -m pytest tests/test_uat_03_dec_2026_defects.py -v` and `tests/test_security_phase2_retrieval_context.py tests/test_rag_tenant_isolation_regression.py -v`.
- **Actual Test Result**: **PASS** (100% pass inside `914 passed` suite).
- **Evidence**: `tests/test_uat_03_dec_2026_defects.py`.
- **External Dependency**: None within AI/RAG.
- **Final Status**: **FIXED**

---

### Governance & Five FCA Chunks (`UK-03`) & Canonical 25 Records
- **Original Observation**: Five FCA Financial Crime Guide chunks showed `"Pending SME validation — not approved for RAG"` with `approved_evidence_count: 0` in UAT; 25 canonical records must preserve legitimate status without fabrication.
- **Root Cause & Discrepancy Analysis**:
  - In `data/incoming_handover_20261014/` (earlier package), all 5 `UK-03` rows (`UK-03-R001`..`UK-03-R005`) had `Validation_Status="Pending SME Validation"`.
  - In `data/incoming_handover_20261021/` and `data/raw/ABC_Shield_Canonical_25_Record_Corpus.xlsx`, `Validation_Status` is recorded as `"Approved"` (`Validation_Date="20 October 2026"`, Source Register: `"Approved - SME Validation Confirmed (per programme confirmation)"`), and `data/staging/madhesh_handover/step6/chroma_db` (`canonical_regulatory_records`, `25` vectors, `0` duplicates) has all 25 indexed with `validation_status="Approved"`, `is_approved_for_rag=True`.
  - **Source Notes Discrepancy Identified**: `Notes_Limitations` text inside `UK-03-R001`..`UK-03-R005` was preserved verbatim and still contains phrases like `"Pending SME validation."` / `"subject to SME review."`, conflicting visually with authoritative `Validation_Status="Approved"`. Additionally, legacy `data/processed/chroma_db` (`regulatory_records`, `15` vectors) keeps `RR-UK-03-C01` as `"Candidate - Awaiting Approval"` (`is_approved_for_rag=False`).
  - **Behavior Verified Without Fabricating Approvals**: Querying `"FCA SYSC 6.1"` on current canonical corpus returns `approved_evidence_count: 5`, **withholds a grounded answer (`grounded: false`, `CONFLICTING_EVIDENCE`)**, and routes to Human Review (`requires_human_review: true`). Zero approval metadata was fabricated or modified.
- **Exact Files Changed**: Documentation/verification only (`api/main.py` stale OpenAPI text updated; `.env.example` aligned to `canonical`).
- **Final Status**: **NOT REPRODUCED** (canonical 25/25 legitimately Approved on `8fe89aa`; `FCA SYSC 6.1` grounded answer honestly withheld) / **REQUIRES SME VALIDATION** (only if programme wishes to clarify legacy `Notes_Limitations` wording or add actual FCA `SYSC 6.1` primary rules in future SME review)

---

### Defect 4 — Tenant Project Purge API (`POST /internal/v1/tenant/projects/purge -> 404`)
- **Original Observation**: UAT backend log reported `POST /internal/v1/tenant/projects/purge -> 404`.
- **Root Cause**: Route does not exist anywhere in `abc-shield-ai` (`404` reproduced live on port `8001` and in `TestClient`). Exact schema, tenant/project fields, and internal authentication header expected by Vishal's backend could not be inspected under strict module ownership rules (`feature/vishal-backend` not accessed). No unverified endpoint was invented.
- **Exact Files Changed**: `rag/retrieval/vector_store.py` (`delete_by_project_id`), `rag/pipeline/tenant_indexer.py` (`purge_project`), `tests/test_uat_03_dec_2026_defects.py`, `uat_submission_final/AI_RAG_Backend_Integration_Requirements.md`.
- **Correction Implemented**: Safe canonical-protected deletion primitive (`delete_by_project_id`) tested solely against disposable project `PRJ-DISPOSABLE-TEST` while raising `PermissionError` against `canonical_regulatory_records` / `regulatory_records` and `ValueError` on blank `project_id`. `PRJ-FCFBA0` and canonical data untouched.
- **Test Command**: `.\.venv\Scripts\python.exe -m pytest tests/test_uat_03_dec_2026_defects.py::test_phase5_purge_route_404_and_safe_disposable_tenant_purge -v` + live `POST http://127.0.0.1:8001/internal/v1/tenant/projects/purge`.
- **Actual Test Result**: `404` reproduced cleanly; disposable purge primitive **PASS** (`deleted == 1`, `PRJ-KEEP-ME == 1`, canonical count `== 25`); live cross-service purge **BLOCKED BY BACKEND**.
- **External Dependency**: Vishal contract confirmation on route ownership, payload, and `X-Internal-Service-Token` authentication.
- **Final Status**: **BLOCKED BY BACKEND**
