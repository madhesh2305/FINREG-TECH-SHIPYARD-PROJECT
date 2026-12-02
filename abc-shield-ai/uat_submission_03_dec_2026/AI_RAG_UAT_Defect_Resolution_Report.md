# ABC Shield AI/RAG — UAT Defect Investigation & Resolution Report (03 Dec 2026)

- **Project**: FinRegTech ShipYard / ABC Shield
- **Assigned Module**: AI/RAG ONLY (`D:\FInregTech Shipyard\abc-shield-ai`, Git branch `ai-rag`, baseline commit `8fe89aa`)
- **Governance Rule**: Strict single-module ownership preserved. Zero files modified or accessed in Vishal's backend (`feature/vishal-backend`) or Harshini's frontend (`feature/harshini-frontend`).
- **Overall Module Status**: **AI/RAG-OWNED CORRECTIONS COMPLETE (`914 passed`); CROSS-MODULE E2E PARTIALLY BLOCKED BY BACKEND**

---

## 1. Phase 1 & 2 Audit Summary (Environment & Previously Approved 25 Records)

- **Git & Environment Baseline**: Branch `ai-rag` tracking `origin/ai-rag` at `8fe89aa`; zero dirty/deleted files inside `abc-shield-ai` at start; Python `3.12.10` in `abc-shield-ai\.venv`; configured port `8001` (no services listening at baseline). Fixed `.env.example` (previously referenced `data/processed/chroma_db` and `LLM_PROVIDER=openai`) and `api/main.py` OpenAPI notice (previously stated all records were `Candidate - Awaiting Approval`).
- **Canonical 25 Records Verification**:
  - `data/staging/fast_track/regulatory_chunks.json` & `normalized_regulatory_records.json`: **25 records**, **25 unique `chunk_id`s / `record_id`s**, **0 duplicates**, all marked `validation_status: "Approved"`, `validation_date: "20 October 2026"`, `is_approved_for_rag: true`.
  - `data/staging/madhesh_handover/step6/chroma_db` (`canonical_regulatory_records`): **25 vectors**, **25 unique IDs**, all `validation_status: "Approved"`, `is_approved_for_rag: true`, `384-dim`.
  - `data/processed/chroma_db` (`regulatory_records`): **15 legacy vectors**, all `Candidate - Awaiting Approval`, `is_approved_for_rag: false` (kept strictly unapproved and untouched).
  - Re-indexing preservation: `RegulatoryDataNormalizer` & `scripts/seed_canonical_vectors.py` preserve `"Approved"` for confirmed sources (`UK-01`, `UK-02`, `UK-03`, `UK-09`, `EU-01`) while keeping deferred/pending sources (`EU-02`, `UK-04..08`, `EU-03..06`) fail-closed.
- **Five FCA Chunk Approval Findings (`UK-03`)**:
  - All 5 `UK-03` (`FCA Financial Crime Guide - FCG 6`) chunks (`UK-03-R001-C01`..`UK-03-R005-C01`) currently carry `validation_status: "Approved"`, `is_approved_for_rag: true`, `validation_date: "20 October 2026"` in both JSON staging artifacts and ChromaDB (`canonical_regulatory_records`).
  - Live `FCA SYSC 6.1` query returns `approved_evidence_count: 5`, `has_candidate_evidence: false`, `grounded: false`, `status: "CONFLICTING_EVIDENCE"`, `requires_human_review: true` (honestly withholding a grounded answer because primary FCA `SYSC 6.1` rule text is not in the 25-record corpus and `UK-03` vs `UK-09` triggers registered conflict overlap).
  - Why UAT observed `"Pending SME validation — not approved for RAG"` with `approved_evidence_count=0`: prior to commit `7038c49` (or if UAT ran an older snapshot/stale DB), those 5 `UK-03` vectors held `"Approved for RAG Integration - Pending SME Validation"` with `is_approved_for_rag=false`; additionally `UK-03` `Notes` prose still retains `"Pending SME validation."` / `"subject to SME review"` text verbatim from original spreadsheets. **Status: NOT REPRODUCED on current `8fe89aa` canonical corpus (confirmed Approved 25/25).**

---

## 2. Detailed Defect Breakdown

### Defect 1 — Human Review Queue Persistence
- **Original UAT Observation**: Public-corpus query (`FCA SYSC 6.1`) retrieved 5 FCA FCG chunks, withheld a grounded answer, and indicated routing to Human Review; after application refresh, Human Review Queue appeared empty.
- **Root Cause**:
  1. `abc-shield-ai` only computed transient `metadata.requires_human_review` / `workflow_status="RAG_REVIEW_REQUIRED"` in memory and had **no persistent Human Review Queue storage or retrieval/status endpoints**.
  2. In the multi-tier architecture, Main Backend (`8000`) / Frontend (`5173`) query PostgreSQL `ConflictGap` by `project_id`; public queries (`project_id=None`) and/or unpersisted AI/RAG responses were not persisted by Backend across refresh.
- **Actual Implementation Owner**: **Shared** — AI/RAG-owned query persistence & review store (**Padma Kumar / AI/RAG**) + Gateway/DB persistence & project/public HRQ proxy (**Vishal / Backend**) + UI public-scope display if desired (**Harshini / Frontend**).
- **Correction Performed (AI/RAG Only)**:
  - Implemented `rag/pipeline/human_review_store.py` (`HumanReviewStore`, SQLite-backed at `settings.human_review_db_path`) with persistent `HumanReviewItem` storage surviving restarts, active-state deduplication (`occurrence_count` increment instead of duplicate `OPEN` rows), explicit `scope_type` (`PUBLIC` vs `TENANT`), guarded `HumanReviewPersistenceError` handling, and validated transitions (`OPEN -> UNDER_REVIEW -> RESOLVED | DISMISSED`, `409` on invalid transitions).
  - Wired automatic review persistence into `api/routes/query.py` (`execute_query`) for `/api/v1/query`, `/api/v1/rag/analyze`, `/api/v1/analyze`, `/rag/analyze`, `/analyze`.
  - Exposed `api/routes/human_reviews.py` (`GET /api/v1/human-reviews`, `GET /api/v1/projects/{project_id}/human-reviews`, `GET /api/v1/human-reviews/{review_id}`, `PATCH /api/v1/human-reviews/{review_id}`).
- **Files Modified**: `config/settings.py`, `api/dependencies.py`, `api/routes/query.py`, `api/main.py`, `api/routes/human_reviews.py` (new), `rag/pipeline/human_review_store.py` (new), `tests/conftest.py`, `tests/test_uat_03_dec_2026_defects.py` (new).
- **Test Performed & Result**: `test_phase3_human_review_persistence_dedup_restart_and_transitions` and `test_phase3_human_review_persistence_error_does_not_crash_query` — **PASS** (persists across `reset_human_review_store()` restart, deduplicates repeat queries, preserves `project_id` vs `PUBLIC` scope, rejects invalid transitions with `409`).
- **Evidence Location**: `tests/test_uat_03_dec_2026_defects.py`, `uat_submission_03_dec_2026/AI_RAG_Test_Results.md`.
- **Remaining Dependency**: Main Backend (`8000`) / PostgreSQL HRQ endpoint in `feature/vishal-backend` must also persist/fetch review tasks for public & project-scoped queries on browser refresh (cannot modify Vishal's code).
- **Final Status**: **FIXED (in AI/RAG service `8001`) / BLOCKED BY BACKEND (for cross-tier UI refresh via `8000`)**

---

### Defect 2 — Tenant-Scoped Retrieval (`PRJ-FCFBA0`)
- **Original UAT Observation**: Tenant-scoped query for `FCA SYSC 6.1` on project `PRJ-FCFBA0` returned zero chunks.
- **Root Cause**:
  1. **Real Data State**: `PRJ-FCFBA0` has **0 tenant-specific indexed documents** in ChromaDB; returning empty (`NO_RETRIEVED_EVIDENCE` / `INSUFFICIENT_EVIDENCE`) under `scope: tenant_only` is **truthful fail-closed behavior** (never fabricate tenant results from public corpus).
  2. **Structural AI/RAG Bugs Found During Audit**:
     - `ChromaVectorStore._sanitize_metadata` (`rag/retrieval/vector_store.py`) **omitted `project_id` completely**, so any indexed tenant `RegulatoryChunk` lost its `project_id` in ChromaDB and could never match `where={"project_id": clean_pid}`!
     - `ChromaVectorStore` had no separate tenant store/collection configuration (`canonical_regulatory_records` is guarded at `count == 25`) and no `total == 0` / `n_results` guard when querying an empty tenant collection.
     - No AI/RAG `TenantDocumentIndexer` existed to chunk/embed tenant documents with consistent 384-dim `all-MiniLM-L6-v2` embeddings and `project_id` metadata.
- **Actual Implementation Owner**: **Padma Kumar (AI/RAG)** for vector storage/indexing/retrieval + **Vishal (Backend)** for forwarding uploaded project files to AI/RAG indexing when documents are uploaded.
- **Correction Performed (AI/RAG Only)**:
  - Updated `ChromaVectorStore._sanitize_metadata(..., project_id=...)` and `store_chunks(..., project_id=...)` in `rag/retrieval/vector_store.py` to persist non-empty `project_id` in ChromaDB metadata while keeping public canonical records free of `project_id` and preserving existing `RegulatoryChunk` JSON schema field counts.
  - Added empty-collection guard (`total_vectors <= 0 -> []`) and safe `n_results` clamping in `ChromaVectorStore.query(...)`.
  - Separated dedicated persistent tenant ChromaDB (`data/tenant_chroma_db` / `tenant_project_documents`) from public `canonical_regulatory_records` (`step6/chroma_db`) via `config/settings.py`, `api/dependencies.py`, and `RegulatoryRetriever(..., tenant_vector_store=...)`.
  - Added `rag/pipeline/tenant_indexer.py` (`TenantDocumentIndexer`) using the same 384-dim `EmbeddingManager` (`all-MiniLM-L6-v2`).
- **Files Modified**: `config/settings.py`, `.gitignore`, `rag/retrieval/vector_store.py`, `rag/retrieval/retriever.py`, `rag/pipeline/tenant_indexer.py` (new), `api/dependencies.py`, `tests/conftest.py`, `tests/test_uat_03_dec_2026_defects.py` (new).
- **Test Performed & Result**: `test_phase4_tenant_retrieval_separation_and_prj_fcfba0_empty` — **PASS** (`PRJ-FCFBA0` returns truthful empty `NO_RETRIEVED_EVIDENCE`; indexing `PRJ-TENANT-A` & `PRJ-TENANT-B` retrieves strictly own tenant docs under `tenant_only=True`, merges own + approved public under `tenant_only=False`, prevents cross-tenant and public leakage, keeps canonical count at `25`).
- **Evidence Location**: `tests/test_uat_03_dec_2026_defects.py`, `uat_submission_03_dec_2026/AI_RAG_Test_Results.md`.
- **Remaining Dependency**: Backend document-upload ingestion hook (Vishal) to invoke tenant indexing when users upload files for a project (note: `PRJ-FCFBA0` itself currently has 0 uploaded/indexed documents).
- **Final Status**: **FIXED (AI/RAG indexing/isolation/empty-state verified; Backend upload wiring pending Vishal)**

---

### Defect 3 — Tenant Project Purge Route (`POST /internal/v1/tenant/projects/purge -> 404`)
- **Original UAT Observation**: UAT backend log recorded `POST /internal/v1/tenant/projects/purge -> 404`.
- **Root Cause**:
  1. Exhaustive search of `D:\FInregTech Shipyard\abc-shield-ai` (`api/`, `rag/`, `config/`, `scripts/`, `tests/`, git history on `ai-rag`) confirms **zero `/internal/v1/...` or `purge` HTTP endpoints exist in AI/RAG**.
  2. Under strict module-ownership rules (no access to `feature/vishal-backend`), the exact caller payload schema (`project_id` vs `project_ids` vs `tenant_id`), response schema, and internal auth header (`X-Internal-Service-Token`) expected by Vishal's backend are **ambiguous** from AI/RAG alone. Per Phase 5 rules, an unverified HTTP endpoint was **not invented**.
- **Actual Implementation Owner**: **Cross-Module Contract (`Vishal / Backend` + `Padma Kumar / AI/RAG`)** — Backend orchestrates project deletion and calls AI/RAG; AI/RAG owns ChromaDB tenant vector cleanup once the shared `/internal/v1/tenant/projects/purge` payload & auth contract is agreed.
- **Correction Performed (AI/RAG Only)**:
  - Verified route absence & reproduced `404` safely.
  - Added canonical-protected tenant deletion primitive `ChromaVectorStore.delete_by_project_id(project_id)` (refuses empty `project_id` with `ValueError` and strictly refuses `canonical_regulatory_records` / `regulatory_records` with `PermissionError`) and `TenantDocumentIndexer.purge_project(project_id)`.
  - Authored complete Backend integration specification in `AI_RAG_Backend_Integration_Requirements.md`.
- **Files Modified**: `rag/retrieval/vector_store.py`, `rag/pipeline/tenant_indexer.py` (new), `tests/test_uat_03_dec_2026_defects.py` (new), `uat_submission_03_dec_2026/AI_RAG_Backend_Integration_Requirements.md`.
- **Test Performed & Result**: `test_phase5_purge_route_404_and_safe_disposable_tenant_purge` — **PASS (route 404 reproduced + underlying disposable-project purge & canonical guard PASS)**; live backend integration test is **BLOCKED BY BACKEND**.
- **Evidence Location**: `tests/test_uat_03_dec_2026_defects.py`, `uat_submission_03_dec_2026/AI_RAG_Backend_Integration_Requirements.md`.
- **Remaining Dependency**: Vishal must confirm exact `/internal/v1/tenant/projects/purge` request/response schema, authentication header, and backend route alignment before activating the HTTP route on AI/RAG (`8001`).
- **Final Status**: **BLOCKED BY BACKEND** (HTTP contract alignment pending Vishal; safe tenant purge core primitive implemented & verified)
