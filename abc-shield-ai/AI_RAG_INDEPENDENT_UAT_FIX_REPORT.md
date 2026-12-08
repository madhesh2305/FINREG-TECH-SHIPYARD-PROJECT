# ABC Shield AI/RAG — Final UAT Completion & Tenant Purge Integration Report

**Module:** `D:\FInregTech Shipyard\abc-shield-ai` (AI/RAG Microservice)  
**Branch:** `ai-rag`  
**Starting HEAD Commit:** `f8fb50ce2e4a495c387e417a65239bd8fb84190d` (`f8fb50c`)  
**Backend Contract Reference:** `origin/feature/vishal-backend` (`e24da9a2d606064df0b1bbb814b9ee33cadf78de`) — inspected read-only via `git fetch` + `git show`  
**Python Environment:** `D:\FInregTech Shipyard\.venv\Scripts\python.exe`

---

## 1. Initial Working-Tree & Remote State
- Starting branch was `ai-rag` at `f8fb50c` matching `origin/ai-rag`.
- Preserved all previously completed independent AI/RAG UAT fixes (`A1`–`F1`) and confirmed Vishal's signed-request protocol in `origin/feature/vishal-backend` (`app/security/rag_gateway_guard.py`, `app/services/rag_service.py`, `app/core/config.py`).

---

## 2. Completed Fixes & Classification

| ID | Area | Summary | Classification |
|---|---|---|---|
| **A1** | Retrieval Approval Enforcement | `RegulatoryRetriever._parse_approved_flag` requires exact Python boolean `True` AND `is_sme_approved(validation_status)`; enforces same gate in `_filter_jurisdiction_and_approval`. | **FIXED** |
| **A2** | Retrieval Approval Enforcement | `GroundedGenerator` filters pre-supplied `evidence_chunks` via `_filter_supplied_evidence` across `generate_response` and `generate_structured_response`. | **FIXED** |
| **A3** | Retrieval Approval Enforcement | `TenantDocumentIndexer.index_documents` defaults missing `validation_status` to `"Candidate - Awaiting Approval"` and enforces strict dual-condition approval (`raw_approved is True` AND `is_sme_approved(validation_status)`). | **FIXED** |
| **A4** | Retrieval Approval Enforcement | `AdviceComparator._resolve_context_approved_only` strictly parses boolean `filter_approved_only` / `approved_only` without `bool()` coercion, preventing `"false"` or invalid types from enabling or weakening filtering. | **FIXED** |
| **B1** | Provenance & Metadata Preservation | All 19 metadata fields + similarity/distance scores survive retrieval, ranking, citations, provenance, and `RetrievedEvidenceItem` serialization without fabricating missing optional fields. | **FIXED** |
| **C1–C3** | Query Response Reliability | Hardened `ChromaVectorStore.query`, `RegulatoryRetriever._map_raw_results`, `GroundedGenerator` (`None`/empty LLM outputs & non-string queries), and `GapHandler` (package-root resolution independent of CWD). | **FIXED** |
| **D1–D2** | Tenant Isolation Safeguards | Fail-closed `[]` when `tenant_only=True` lacks `project_id`; pre-upsert cross-project chunk overwrite protection (`PermissionError`); comparator `tenant_only` & `tenant_id` scoping. | **FIXED** |
| **E1–E2** | Human Review Queue Safety | Resilient SQLite JSON parsing (`_safe_json_id_list`), whitespace audit-note protection in `update_status`, fail-closed `list_reviews` on blank `project_id` (`[]` / HTTP `422`). | **FIXED** |
| **F1** | Logging & Diagnostics | Structured `request_id` / `project_id` correlation logs without exposing document bodies or signing secrets. | **FIXED** |
| **P1** | Confirmed Tenant Purge Integration | Implemented `POST /internal/v1/tenant/projects/purge`, 14-header HMAC-SHA256 verifier (`rag/security/internal_auth.py`), and persistent SQLite `PurgeFenceRegistry` (`rag/security/purge_fence.py`) aligned with Vishal's `e24da9a` contract. | **FIXED** |
| **G1** | Runtime External LLM Providers | Live OpenAI/Ollama providers were not invoked in offline UAT (`llm_provider="mock"`). | **NOT TESTED** |
| **G2** | Live `:8000 <-> :8001` E2E Purge Run | Verified via TestClient + exact 16-line backend canonical signing algorithm; live cross-process `:8000`/`PostgreSQL` <-> `:8001` run with shared `.env` secret not executed in this workspace. | **NOT TESTED** |
| **G3** | Additional Stage-4 Document Routes | `origin/feature/vishal-backend` also references `/internal/v1/tenant/documents/{stage,activate,deactivate,revoke}` and `/internal/v1/tenant/authz-snapshots`, which were outside the purge task scope and are not registered in `abc-shield-ai`. | **BLOCKED / PENDING** |

---

## 3. Signed-Request Purge Contract Implemented (`P1`)

- **Endpoint:** `POST /internal/v1/tenant/projects/purge` (`api/routes/internal_tenant.py`, registered in `api/main.py`)
- **Authentication (`rag/security/internal_auth.py` & `api/dependencies.py`):**
  - Implements the exact 16-line canonical HMAC-SHA256 signing string from `origin/feature/vishal-backend:app/security/rag_gateway_guard.py` (`sign_internal_request`).
  - Validates all 14 required headers: `X-Internal-Service-Id`, `X-Internal-Key-Id`, `X-Internal-Timestamp`, `X-Internal-Nonce`, `X-Verified-User-Id`, `X-Verified-Project-Id`, `X-Corpus-Scope`, `X-Project-Authz-Epoch`, `X-Authz-Mode`, `X-Authz-Count`, `X-Authz-Grant-Id`, `X-Authz-Grant-SHA256`, `X-Internal-Body-SHA256`, `X-Internal-Signature`.
  - Uses constant-time `hmac.compare_digest`, timestamp skew window validation (`internal_timestamp_skew_seconds=300`), key rotation via `INTERNAL_SERVICE_PREVIOUS_SECRETS`, and persistent nonce replay protection in SQLite.
  - Configured in `config/settings.py` via `INTERNAL_SERVICE_SECRET`, `INTERNAL_SERVICE_KEY_ID`, `INTERNAL_SERVICE_PREVIOUS_SECRETS`, and `REQUIRE_SERVICE_AUTH`.
- **Purge & Fence Behavior (`rag/security/purge_fence.py`):**
  - Strictly validates `project_id` (non-empty `<= 64` chars) and `fence_epoch` (strict non-boolean integer `>= 0`).
  - Enforces `X-Corpus-Scope == "PROJECT_TENANT_ONLY"`, `X-Verified-Project-Id == project_id`, and `X-Project-Authz-Epoch == fence_epoch`.
  - Rejects stale epochs (`fence_epoch < registered_epoch`) with HTTP `409` (`STALE_AUTHORIZATION_EPOCH`).
  - Deletes only `project_id`-matched vectors from isolated `tenant_project_documents` (`ChromaVectorStore.delete_by_project_id`), never touches `canonical_regulatory_records` / `regulatory_records`, preserves SQLite Human Review Queue history, advances/registers the monotonic purge fence in SQLite, and returns HTTP `200`:
    ```json
    {
      "status": "PROJECT_PURGED",
      "project_id": "196",
      "chunks_deleted": 0,
      "fence_epoch": 42
    }
    ```

---

## 4. Modified & New AI/RAG Files

**Modified Files:**
- `api/dependencies.py`
- `api/main.py`
- `api/routes/human_reviews.py`
- `api/routes/query.py`
- `config/settings.py`
- `rag/generation/citations.py`
- `rag/generation/gap_handler.py`
- `rag/generation/grounded_generator.py`
- `rag/output/structured_response.py`
- `rag/pipeline/advice_comparator.py`
- `rag/pipeline/human_review_store.py`
- `rag/pipeline/tenant_indexer.py`
- `rag/retrieval/retriever.py`
- `rag/retrieval/vector_store.py`
- `rag/security/__init__.py`
- `tests/conftest.py`
- `tests/test_uat_03_dec_2026_defects.py`

**New Files:**
- `api/routes/internal_tenant.py`
- `rag/security/internal_auth.py`
- `rag/security/purge_fence.py`
- `tests/test_independent_uat_fixes.py`
- `tests/test_internal_tenant_purge.py`
- `AI_RAG_INDEPENDENT_UAT_FIX_REPORT.md`

---

## 5. Verification Commands & Actual Results

Executed with `D:\FInregTech Shipyard\.venv\Scripts\python.exe`:

| Check | Command | Result |
|---|---|---|
| **Targeted Purge & Auth Contract Tests** | `python -m pytest tests\test_internal_tenant_purge.py -v` | **17 passed**, 0 failed, 0 skipped (`9.34s`) |
| **Independent UAT Regression Suite** | `python -m pytest tests\test_independent_uat_fixes.py -v` | **45 passed**, 0 failed, 0 skipped (`11.95s`) |
| **Full AI/RAG Regression Suite** | `python -m pytest -q` | **976 passed**, 0 failed, 0 skipped (`35.06s`) |
| **OpenAPI Route Verification** | `python -c "from api.main import app; ..."` | **Passed** (`/internal/v1/tenant/projects/purge` + all `/api/v1/*` and `/health` routes registered) |
| **Whitespace / Diff Check** | `git diff --check` | **Passed** (exit code `0`) |

**Canonical ChromaDB & Isolation Confirmation:** All canonical integrity tests passed in the 976-test suite (`canonical_regulatory_records` remains at 25 `Approved` vectors). No `.env`, backend, or frontend files were modified.

---

## 6. Remaining Cross-Module Blockers & Owners (For Amritha / Team)

1. **Shared Secret Provisioning (`AI/RAG Ops` + `Vishal`):** Ensure deployed/UAT `.env` configures `INTERNAL_SERVICE_SECRET` on AI/RAG (`:8001`) to match backend `RAG_INTERNAL_SERVICE_SECRET` (`:8000`) and `INTERNAL_SERVICE_KEY_ID="k1"`.
2. **End-to-End Live Purge Smoke Run (`Vishal` + `Padma` + `Amritha`):** Because `:8000` + PostgreSQL and `:8001` were not run together in this workspace, run one live project-delete + reconciler test against running `:8000` and `:8001` processes after deploying both updated branches.
3. **Additional Stage-4 Internal Document Endpoints (`Vishal` + `Padma`):** `origin/feature/vishal-backend` (`e24da9a`) also contains client methods for `/internal/v1/tenant/documents/{stage,activate,deactivate,revoke}` and `/internal/v1/tenant/authz-snapshots`, which are not yet registered in `abc-shield-ai`.
4. **Frontend E2E UI Verification (`Harshini` + `Amritha`):** Frontend repository was not modified or tested in this task.
