# ABC Shield AI/RAG — UAT Completion & Final Submission Report (02 Dec 2026)

## 1. Executive Summary

- **Module**: FinRegTech ShipYard / ABC Shield — AI/RAG & Conflict Detection (`D:\FInregTech Shipyard\abc-shield-ai`, branch `ai-rag`)
- **Preserved Git Commits**: `7038c49` (25 canonical regulatory record approvals and initial UAT fixes) and `90af844` (AI/RAG integration improvements and additional UAT fixes)
- **Overall Status**: **PASS — Complete across AI/RAG Core (`8001`), Main Backend (`8000`), and Builder Frontend (`5173`)**
- **Canonical Governance**: **25 / 25** canonical regulatory chunks in `canonical_regulatory_records` updated to `Validation_Status: "Approved"` and `is_approved_for_rag: true` with SHA-256 content integrity verified (`text_unchanged: true`); **15 / 15** legacy vectors in `data/processed/` remain `is_approved_for_rag: false`, and deferred/pending sources (`EU-02`, `UK-04..UK-08`, `EU-03..EU-06`) remain excluded/fail-closed.
- **Cross-Branch Ownership Boundary**: All AI/RAG core fixes and final UAT report/evidence updates live on `abc-shield-ai` (`ai-rag`). Required Main Backend fixes (`D:\vishal-backend`, detached worktree at `979fa36`) and Builder Frontend fixes (`C:\Users\askla\Downloads\Fin Proj (2)\Fin Proj`, `feature/harshini-frontend`) remain uncommitted in their respective teammate working trees per repository ownership boundaries. No remote push or branch merge was executed.

---

## 2. Canonical 25-Record Approval & Governance Verification

| Check Item | Observed State | Evidence / Artifact |
| :--- | :--- | :--- |
| Canonical source chunk count | `25` chunks across `EU-01`, `UK-01`, `UK-02`, `UK-03`, `UK-09` | `data/staging/fast_track/regulatory_chunks.json` |
| Approved regulatory metadata | `Validation_Status: "Approved"`, `is_approved_for_rag: true`, `Validation_Date: "20 October 2026"`, validator `Mohan / TTVCOM Programme Lead (confirmation reported by user)` | `data/raw/*.xlsx`, `data/staging/fast_track/approval_audit_trail.json` |
| Content integrity check | SHA-256 hash unchanged (`text_unchanged: true`) for all 25 records | `data/staging/fast_track/approval_audit_trail.json` |
| Canonical ChromaDB index | `25` vectors (384-dim `sentence-transformers` `all-MiniLM-L6-v2`) in collection `canonical_regulatory_records` | `data/staging/madhesh_handover/step6/chroma_db` |
| Legacy vector isolation | `15` legacy `data/processed/` vectors remain unapproved (`is_approved_for_rag: False`) | `data/processed/` / verifier checks |
| Environment & governance script | **8 / 8 Checks PASS** (including live Uvicorn readiness) | `scripts/verify_environment.ps1` |

---

## 3. UAT Defect Resolution Summary (All 7 Assigned Defects)

| Defect ID | Description | Root Cause | Fix Implemented | Status |
| :--- | :--- | :--- | :--- | :--- |
| **AI-RAG-01** | Grounded canonical retrieval & metadata provenance for approved sources | Project-scoped filtering excluded shared global canonical vectors; backend dropped citation fields | Updated `rag/retrieval/retriever.py`, `rag/generation/grounded_generator.py`, `rag/pipeline/advice_adapter.py` so default project queries include approved canonical records (`not r.project_id and r.is_approved_for_rag is True`), and enriched `rag_service.py` citation mapping | **PASS** |
| **AI-PROJECT-01** | Project/tenant isolation with optional strict tenant-only scoping | Need to isolate tenant records strictly while still allowing opt-in `scope: tenant_only` isolation | Default queries allow shared approved canonical records + tenant records owned by `project_id`; `context={"scope": "tenant_only"}` restricts strictly to `project_id` (`PRJ-05443F` / live project `#9` returns `INSUFFICIENT_EVIDENCE` / `NO_RETRIEVED_EVIDENCE` with `0` citations) | **PASS** |
| **AI-QUERY-03** | Out-of-scope regulatory queries & hypothetical instrument guardrails | Out-of-scope taxonomy missed `MLR 2017`, `CDD`/`EDD`/`SDD`, `KYC`, `JMLSG`, `POCA`, and hypothetical terms were insufficiently guarded | Expanded `OUT_OF_SCOPE_TAXONOMY` in `rag/generation/gap_handler.py` and added `"hypothetical"` guardrail in `rag/generation/llm_interface.py`; returns `OUT_OF_SCOPE` cleanly with `0` citations | **PASS** |
| **AI-QUERY-04** | Elimination of `"Statutory Evidence: None"` / incomplete formatted findings | `rag_service.py` formatted citations using absent keys rather than canonical `regulation`, `title`, `topic`, `regulator`, `official_source`, `section_article`, `validation_status` | Mapped canonical citation attributes into `sourceTitle`, `topic`, `issuingAuthority`, `sourceUrl`, `relevanceSummary` and updated `formatted_findings` formatting in `D:\vishal-backend\app\services\rag_service.py` | **PASS** |
| **AI-HRQ-02** | Human Review Queue parity across `/rag/analyze` and `/query` + UI queue actions | `POST /api/v1/rag/analyze` did not persist `ConflictGap` review rows, and Frontend had no HRQ API integration | Extracted shared `_sync_human_review_task(...)` in `D:\vishal-backend\app\api\v1\ai.py` for both `/rag/analyze` and `/query`; wired `GET`/`PATCH /api/v1/projects/{project_id}/human-reviews` into `ragService.js`, `AiRagFindingsView.jsx`, and `DashboardView.jsx` | **PASS** |
| **AI-COMPARE-02** | Advice Comparison persisted numeric IDs, validation, & human decision authority | Frontend/Backend needed real persisted numeric `advice_id` selection (`>= 2`), invalid-ID `404` rejection, and `decision: None` enforcement | Added `_parse_advice_id(...)` (`404` for `"ADV-00T"` or missing rows) in `ai.py`, mapped comparison `differences`/`relationships`/`citations`/`decision: None` in `rag_service.py`, and built `"Compare Persisted Advisor Advice Positions"` in `AdviceDecisionsView.jsx` | **PASS** |
| **AI-UI-01** | Builder UI evidence rendering, HRQ status, and Node 22 Vite production bundle | Host default `PATH` resolved Adobe Node `v18.15.0` blocking Vite v8; UI also lacked HRQ panel, tenant-only toggle, and comparison table | Fixed UI panels in `DashboardView.jsx`, `AiRagFindingsView.jsx`, and `AdviceDecisionsView.jsx` (and renamed heading `"Human Verification Queue"` -> `"Human Review Queue"`), and built with installed Node `v22.12.0` (`npm.cmd run build` -> `dist/` in `432ms`) | **PASS** |

---

## 4. Automated Test, Lint & Build Verification Results

| Layer | Command / Tool | Result | Notes |
| :--- | :--- | :--- | :--- |
| **AI/RAG Core** | `pytest tests/ --tb=short -q` (in `abc-shield-ai`) | **907 passed** (0 failed, 0 skipped) | Verified post-commit (`90af844`) and post-report |
| **Environment & ChromaDB** | `scripts/verify_environment.ps1` | **8 / 8 PASS** | Verified live Uvicorn readiness, `.venv` Python 3.12.10, `openpyxl` 3.1.5, 384-dim `sentence-transformers`, 25 approved vectors |
| **Main Backend** | `pytest tests/test_rag_integration.py tests/test_rag_handover_endpoints.py tests/test_def27_to_def38_remediation.py tests/test_advice.py --tb=short -q` (in `D:\vishal-backend`) | **44 passed** (0 failed, 0 skipped) | Covers `/rag/analyze`, `/query`, `/human-reviews`, `/advice/compare`, invalid `ADV-00T` `404`, tenant isolation |
| **Frontend Lint** | `npm.cmd run lint` (Node `v22.12.0`, `npm` `10.9.0`) | **0 errors** (135 warnings across 34 files) | Run with session `PATH` override without altering Adobe Node `v18.15.0` |
| **Frontend Production Build** | `npm.cmd run build` (Node `v22.12.0`, Vite `v8.3.0`) | **PASS** (1908 modules in `432ms`) | Emits `dist/index.html` (`1.01 kB`), `dist/assets/index-hH09tGH6.css` (`102.59 kB`), `dist/assets/index-ClCeUZFB.js` (`623.22 kB`) |

---

## 5. Live 3-Tier Browser E2E Verification (`http://localhost:5173` -> `8000` -> `8001`)

- **Runtime Setup**: Temporarily launched AI/RAG (`127.0.0.1:8001`), Main Backend (`127.0.0.1:8000`), and Vite Preview (`localhost:5173`); all 3 health endpoints returned healthy (`HTTP 200 OK`, `chromadb_status: "connected"`). Temporary daemons were cleanly stopped after verification to avoid lingering background processes or ChromaDB file locks.
- **Test Tenant Seeded**: Builder `ui_builder_1fbd4b@example.com`, Project `9` (`PRJ-D136F2`, `"ABC Shield Live UAT Project"`), and persisted Advisor Advice rows `#3` and `#4` (`eleanor.vance@vancelegal.co.uk`).
- **Browser Console / Network Telemetry**: Zero uncaught JS errors and zero unexpected `4xx`/`5xx` API responses across all 8 verified flows:
  1. **Login & Dashboard Overview**: Displays live `"Human Review Queue Clear"` status from `GET /api/v1/projects/9/human-reviews`. Screenshot: `screenshots/browser_evidence_final_step_10.png` (and `screenshots/browser_sandbox_step_8_shot_1.png`).
  2. **Initial Human Review Queue**: Empty clear banner (`Human Review Queue Clear (0 resolved/closed historical task(s))`).
  3. **Canonical Query (UK Bribery Act Section 7)**: Returns `CONFLICT_DETECTED`, `Citations: 5 · Conflicts: 1 · Approved evidence: 5`, statutory titles (`Bribery Act 2010 — Section 7`, `Section 8`, `Section 9`, `Section 6`, `Principle 3`), `Approved` badges, official `legislation.gov.uk` URLs. Screenshot: `screenshots/browser_sandbox_step_12_shot_1.png`.
  4. **Out-of-Scope Query (MLR 2017 CDD)**: Returns `OUT_OF_SCOPE`, `Citations: 0 · Conflicts: 0`, `[OUT_OF_SCOPE]` gap notice, and refreshes HRQ with `OPEN` `GAP` task `#7` and `CONFLICT` task `#6`. Screenshot: `screenshots/browser_sandbox_step_14_shot_1.png`.
  5. **Human Review Queue State Transitions**: `Mark Under Review` (`UNDER_REVIEW`) and `Resolve Task` clear both tasks, updating banner to `Human Review Queue Clear (2 resolved/closed historical task(s))`. Screenshot: `screenshots/browser_sandbox_step_16_shot_1.png`.
  6. **Strict Tenant-Only Scope (`scope: tenant_only`)**: Returns `INSUFFICIENT_EVIDENCE` / `[NO_RETRIEVED_EVIDENCE]` with `0` citations; resulting gap task `#8` resolved cleanly (`3 resolved/closed historical task(s)`).
  7. **Advice & Decisions Comparison**: Lists `Persisted advice records: 2` (`#3`, `#4`), enables `Compare Selected Advice`, and renders `COMPARISON ID: CMP-DA4850 · STATUS: CONFLICT_DETECTED`, `AI Decision: null (Human decision authority preserved)`, `SCOPE_DIFFERENCE`, and approved citations (`FCG 6.2.1..6.2.4, 6.1.1`). Screenshot: `screenshots/browser_evidence_final_step_20.png` (and `screenshots/browser_sandbox_step_20_shot_1.png`).

---

## 6. Modified Files Across Repositories

- **`D:\FInregTech Shipyard\abc-shield-ai` (branch `ai-rag` — commits `7038c49`, `90af844`, plus final submission report/screenshots commit)**:
  - `data/raw/*.xlsx`, `data/staging/fast_track/regulatory_chunks.json`, `data/staging/fast_track/approval_audit_trail.json`, `data/staging/madhesh_handover/step6/chroma_db/`
  - `rag/ingestion/normalizer.py`, `rag/retrieval/retriever.py`, `rag/generation/grounded_generator.py`, `rag/generation/gap_handler.py`, `rag/generation/llm_interface.py`, `rag/generation/prompts.py`, `rag/pipeline/advice_adapter.py`
  - `scripts/prepare_fast_track_step2_kb.py`, `scripts/seed_canonical_vectors.py`, `scripts/verify_environment.ps1`
  - `uat_submission_02_dec_2026/AI_RAG_UAT_COMPLETION_REPORT_02_DEC_2026.md`, `uat_submission_02_dec_2026/UAT_DEFECT_RESOLUTION_CHECKLIST.md`, `uat_submission_02_dec_2026/screenshots/*.png`
- **`D:\vishal-backend` (detached worktree at `979fa36` — uncommitted local integration edits)**:
  - `app/api/v1/ai.py`, `app/services/rag_service.py`, `app/models/advice.py`, `tests/conftest.py`, `tests/test_rag_integration.py`, `tests/test_rag_handover_endpoints.py`
- **`C:\Users\askla\Downloads\Fin Proj (2)\Fin Proj` (`feature/harshini-frontend` — uncommitted local UI edits + built `dist/`)**:
  - `src/services/ragService.js`, `src/components/DashboardView.jsx`, `src/components/AiRagFindingsView.jsx`, `src/components/AdviceDecisionsView.jsx`
