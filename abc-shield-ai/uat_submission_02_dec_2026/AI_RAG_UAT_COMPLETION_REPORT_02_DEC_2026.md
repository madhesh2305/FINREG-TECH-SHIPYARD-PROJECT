# ABC Shield AI/RAG — Final UAT Integration & Completion Report (02 December 2026)

**Module:** AI/RAG & Conflict Detection (`abc-shield-ai`)  
**Primary Branch:** `ai-rag` (Preserved Commit: `7038c49`, followed by a separate integration commit on `ai-rag`)  
**Integrated Sibling Worktrees (local integration updates, uncommitted per branch ownership):**
- Main Backend: `D:\vishal-backend` (detached HEAD at `979fa36` + local integration patches)
- Builder Frontend: `C:\Users\askla\Downloads\Fin Proj (2)\Fin Proj` (`feature/harshini-frontend`)  
**Date:** 02 December 2026  

---

## 1. Executive Summary & Preserved Approval Baseline

All prior work from commit `7038c49` on `ai-rag` was preserved without reset or revert:
- **25 Canonical Regulatory Records Approved:** All 25 records (`UK-01`, `UK-02`, `UK-03`, `UK-09`, `EU-01`) carry `validation_status: "Approved"`, `validation_date: "20 October 2026"`, and `is_approved_for_rag: True` across normalized JSON, chunk JSON, [`approval_audit_trail.json`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/data/staging/fast_track/approval_audit_trail.json) (SHA-256 text hashes 100% unchanged), and ChromaDB (`data/staging/madhesh_handover/step6/chroma_db`, `25` vectors, `sentence-transformers` `all-MiniLM-L6-v2`, 384-dim).
- **15 Legacy & Unreviewed Sources Preserved Unapproved:** `data/processed/` remains `15` unapproved records (`is_approved_for_rag: False`) and unapproved/deferred Source Register entries remain fail-closed.

In this final integration phase, all remaining UAT defects (`AI-HRQ-02`, `AI-COMPARE-02`, `AI-QUERY-03` citation-label alignment, hypothetical instrument guard) were implemented across `abc-shield-ai`, `D:\vishal-backend`, and `Fin Proj\src\` and verified live against ports `8001` and `8000` plus automated pytest suites and `oxlint`. The only remaining environment limitation is that host `node` is `v18.15.0` (while Vite 8 / Rolldown requires Node 20+), preventing local rebuild of the static bundle (`Fin Proj\dist\`) and live UI screenshot capture until rebuilt on Node 20+.

---

## 2. Integration Fixes Implemented by Component

### A. AI/RAG Microservice (`abc-shield-ai`, branch `ai-rag`)
- [`rag/generation/llm_interface.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/generation/llm_interface.py): Added guard against `"hypothetical"` instrument queries so non-existent/hypothetical directives fail closed as insufficient evidence (`requires_human_review=True`) instead of falling back to keyword-matched canonical chunks.
- [`rag/generation/citations.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/generation/citations.py) & [`tests/test_uat_02_dec_2026.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/tests/test_uat_02_dec_2026.py): Verified all canonical citations populate `regulation`, `title`, `topic`, `regulator`, `section_article`, `official_source`, `validation_status: "Approved"`, and `is_approved_for_rag: True`.

### B. Main Backend Integration Worktree (`D:\vishal-backend`)
- **Shared Human Review Persistence (`AI-HRQ-02`) — [`D:\vishal-backend\app\api\v1\ai.py`](file:///D:/vishal-backend/app/api/v1/ai.py):**
  - Added shared `_sync_human_review_task(...)` helper invoked identically by **both** `POST /api/v1/rag/analyze` and `POST /api/v1/query`.
  - Persists `AIAnalysis` + `ConflictGap` (`OPEN`) when evidence is gapped, unapproved, out-of-scope, or conflicted, and deduplicates existing open tasks for the same project/issue type/query without creating duplicate rows.
  - Enabled `scope_tenant_documents=True` consistently across both `/rag/analyze` and `/query` when a project is selected, and enforced strict `404` on invalid/placeholder advice IDs such as `ADV-00T` via `_parse_advice_id(...)`.
- **Citation Metadata & Label Mapping (`AI-QUERY-03`) — [`D:\vishal-backend\app\services\rag_service.py`](file:///D:/vishal-backend/app/services/rag_service.py):**
  - Mapped canonical citation fields cleanly into `sourceTitle`, `topic`, `issuingAuthority`, `sourceUrl`, `relevanceSummary`, `validation_status`, and `is_approved_for_rag` without fabricating any data.
  - Fixed `formatted_findings` so grounded citations display real statutory sources (e.g. `"Statutory Evidence: Bribery Act 2010 — Section 7 (Failure of commercial organisations to prevent bribery)"`) instead of `"Statutory Evidence: None"`.
  - Updated fallback approval strings from legacy pending text to `"Approved"` when `is_approved_for_rag` is `True`, and preserved `decision: None`, `differences`, `relationships`, and `citations` on advice comparisons.
- **SQLite Advice Auto-Increment Fix (`AI-COMPARE-02`) — [`D:\vishal-backend\app\models\advice.py`](file:///D:/vishal-backend/app/models/advice.py) & [`tests/conftest.py`](file:///D:/vishal-backend/tests/conftest.py):**
  - Updated `Advice.advice_id` and `AdviceSourceLink.advice_source_link_id` from bare `BigInteger` to `PK_BIGINT` (`BigInteger().with_variant(Integer, "sqlite")`), enabling real persisted advice creation (`POST /api/v1/projects/{projectId}/advice`) in both PostgreSQL and SQLite.

### C. Builder Frontend Integration (`C:\Users\askla\Downloads\Fin Proj (2)\Fin Proj\src`)
- **[`ragService.js`](file:///C:/Users/askla/Downloads/Fin%20Proj%20(2)/Fin%20Proj/src/services/ragService.js):** Added `getProjectHumanReviews`, `updateProjectHumanReview`, and `compareProjectAdvice` (requiring >= 2 valid positive numeric `advice_id`s); propagated real API errors instead of masking failures.
- **[`AiRagFindingsView.jsx`](file:///C:/Users/askla/Downloads/Fin%20Proj%20(2)/Fin%20Proj/src/components/AiRagFindingsView.jsx) & [`DashboardView.jsx`](file:///C:/Users/askla/Downloads/Fin%20Proj%20(2)/Fin%20Proj/src/components/DashboardView.jsx):** Passed `activeProject={currentProject}`, added regulatory analysis submission (`POST /rag/analyze` with optional `scope: 'tenant_only'`), integrated live `GET`/`PATCH /projects/{projectId}/human-reviews`, displayed `"Human Verification Queue Clear"` only after a successful empty API response (`[]`), and displayed explicit API error banners when requests fail.
- **[`AdviceDecisionsView.jsx`](file:///C:/Users/askla/Downloads/Fin%20Proj%20(2)/Fin%20Proj/src/components/AdviceDecisionsView.jsx):** Integrated real persisted advice retrieval (`GET /projects/{projectId}/advice`), filtered strictly to valid numeric `advice_id`s (removing any `ADV-00T` placeholder path), disabled comparison until >= 2 persisted advice records exist, passed `project_id`, displayed differences, overlaps/conflicts, approved citations, and explicitly preserved `AI Decision: null` (human decision authority).

---

## 3. UAT Defect Status Summary

| Defect ID | Description | Final Status | Verification Evidence / Remaining Dependency |
| :--- | :--- | :--- | :--- |
| **`AI-RAG-01`** | Project-scoped query (`PRJ-4F46B1`) returns shared approved corpus without cross-tenant leak | **FIXED** | `pytest` + live `:8001` & `:8000` return `GROUNDED`/`CONFLICT_DETECTED`, `5` approved citations (`is_approved_for_rag=true`) |
| **`AI-PROJECT-01`** | Tenant-only query (`PRJ-05443F`) fails closed with no leakage | **FIXED** | `context={"scope": "tenant_only"}` returns `INSUFFICIENT_EVIDENCE` / `NO_RETRIEVED_EVIDENCE` (`0` docs, `0` citations) |
| **`AI-UI-01`** | Builder UI query forwarding & HRQ endpoint auth | **PASS** | Unauth `401`, outsider `403`, member `200` verified live on `:8000` for `/rag/analyze` and `/human-reviews` |
| **`AI-QUERY-04`** | Equivalent queries across Builder accounts produce consistent results | **PASS** | Live `:8000` parity verified across two independent Builder accounts (`5` evidence, `5` citations, `1` conflict) |
| **`AI-QUERY-03`** | MLR 2017 safe `OUT_OF_SCOPE` + grounded citation label alignment | **FIXED** | MLR 2017 returns `OUT_OF_SCOPE` (`0` citations, `0` conflicts); grounded Bribery Act query returns real `"Statutory Evidence: Bribery Act 2010 — Section 7 ..."` (`any_none_finding: false`, `all_citations_approved: true`) |
| **`AI-HRQ-02`** | Shared ConflictGap persistence + Frontend Human Review Queue UI | **PARTIAL (Backend + UI Source FIXED; Dist Rebuild Blocked on Host Node 18)** | Backend `/rag/analyze` + `/query` shared task ID (`task_id=4`, count `1`, no duplicate) verified live; Frontend source updated & passed `oxlint`; requires Node 20+ to rebuild `Fin Proj\dist\` |
| **`AI-COMPARE-02`** | Persisted numeric advice comparison + rejecting `ADV-00T` (`404`) + UI flow | **PARTIAL (Backend + UI Source FIXED; Dist Rebuild Blocked on Host Node 18)** | Live `POST /projects/{pid}/advice` created IDs `[1, 2]`; comparison returned `200`, `decision=null`, `differences=1`, `conflicts=2`, `citations=5`; `ADV-00T` returned `404`; Frontend source passed `oxlint`; requires Node 20+ to rebuild `Fin Proj\dist\` |

---

## 4. Test & Verification Results (Observed)

- **AI/RAG Complete Pytest Suite (`abc-shield-ai` `pytest tests/`):** **`907 passed`** (`0 failed`, `0 skipped` in 46.62s prior to report write; re-run post-commit).
- **Main Backend Integration, HRQ & Advice Suites (`D:\vishal-backend` `test_rag_integration.py`, `test_rag_handover_endpoints.py`, `test_def27_to_def38_remediation.py`, `test_advice.py`):** **`44 passed in 40.93s`** (`0 failed`, `0 skipped`).
- **Live End-to-End Integration Probe (`127.0.0.1:8000` -> `127.0.0.1:8001`):**
  - Advisor submitted persisted Advice IDs `[1, 2]` -> Builder listed `2` persisted records -> Comparison returned `HTTP 200`, `decision=null`, `differences_count=1`, `conflicts_count=2`, `citations_count=5`, `citation_source_titles` populated.
  - Invalid `"ADV-00T"` returned `HTTP 404` (`"Advice 'ADV-00T' not found in project '8'"`).
  - MLR 2017 query on `/rag/analyze` then `/query` both returned `task_id=4` with total matching HRQ count `= 1` (no duplicate task).
  - Grounded Bribery Act Section 7 query returned `all_citations_approved: true` and `any_none_finding: false`.
- **Environment Verification ([`scripts/verify_environment.ps1`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/scripts/verify_environment.ps1)):** **`8 / 8 PASSED`**.
- **Frontend Linting & Build Check (`Fin Proj`):**
  - `oxlint src/` (33 files, 104 rules): **`0 errors`** (135 warnings across legacy codebase; 0 errors on all 4 modified files).
  - `node --check src/services/ragService.js`: **exit code `0`**.
  - `vite build`: **Failed on host Node `v18.15.0`** (`rolldown` requires `node:util` `styleText`, available in Node.js 20+). Consequently, `Fin Proj\dist\` could not be regenerated on this host and live browser UI screenshots were not captured.
