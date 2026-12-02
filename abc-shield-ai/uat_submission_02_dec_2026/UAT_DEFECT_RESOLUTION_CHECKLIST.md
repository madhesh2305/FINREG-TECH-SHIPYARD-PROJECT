# UAT Defect & Integration Checklist (02 December 2026)

| Defect / Task | Component Scope | Status | Observed Result / Remaining Dependency |
| :--- | :--- | :--- | :--- |
| 25 canonical records approved (`Pending -> Approved`, `20 Oct 2026`) | `abc-shield-ai` | **DONE** (`7038c49`) | `25/25` `is_approved_for_rag=True`, `validation_status="Approved"`; SHA-256 unchanged |
| Legacy 15 records & deferred sources unapproved | `abc-shield-ai` | **DONE** (`7038c49`) | `15/15` `data/processed/` vectors `is_approved_for_rag=False`; deferred sources fail-closed |
| `AI-RAG-01`: Project-scoped shared approved canonical retrieval | `abc-shield-ai` | **FIXED** (`7038c49`) | `PRJ-4F46B1` retrieves shared approved corpus (`5` citations, `is_approved_for_rag=true`) with tenant isolation |
| `AI-PROJECT-01`: Explicit tenant-only scoping (`PRJ-05443F`) | `abc-shield-ai` | **FIXED** (`7038c49`) | `scope: tenant_only` returns `INSUFFICIENT_EVIDENCE` / `NO_RETRIEVED_EVIDENCE` (`0` docs, `0` citations) |
| `AI-UI-01`: Auth & project forwarding (`401`/`403`/`200`) | `abc-shield-ai` + Main Backend | **PASS** | Verified live on `:8000` for `/rag/analyze` and `/human-reviews` |
| `AI-QUERY-04`: Multi-account deterministic parity | `abc-shield-ai` + Main Backend | **PASS** | Two Builder accounts receive identical status, evidence IDs, citations, and conflicts |
| `AI-QUERY-03`: MLR 2017 `OUT_OF_SCOPE` + citation labels (`sourceTitle`/`topic`) | `abc-shield-ai` + Main Backend (`rag_service.py`) | **FIXED** | MLR 2017 returns `0` citations / `0` overlaps; grounded queries return real `sourceTitle`/`topic` and zero `"Statutory Evidence: None"` |
| `AI-HRQ-02`: Shared `/rag/analyze` + `/query` ConflictGap persistence & Frontend HRQ view | Main Backend (`ai.py`) + Frontend (`Fin Proj/src`) | **PARTIAL (Code FIXED & Verified; Bundle Rebuild Blocked on Node 18)** | Backend deduplicated persistence verified live & `44/44` pytest; Frontend HRQ code passed `oxlint` (`0 errors`); needs Node 20+ for `vite build` |
| `AI-COMPARE-02`: Persisted numeric advice comparison & `ADV-00T` `404` rejection | Main Backend (`ai.py`, `advice.py`) + Frontend (`AdviceDecisionsView.jsx`) | **PARTIAL (Code FIXED & Verified; Bundle Rebuild Blocked on Node 18)** | Live comparison on persisted IDs `[1, 2]` returned `200`, `decision=null`; `ADV-00T` returned `404`; Frontend code passed `oxlint`; needs Node 20+ for `vite build` |
| Complete AI/RAG Pytest Suite (`abc-shield-ai`) | `abc-shield-ai` | **PASS** | `907 passed`, `0 failed`, `0 skipped` |
| Backend RAG, HRQ & Advice Suites (`D:\vishal-backend`) | Main Backend | **PASS** | `44 passed in 40.93s` (`0 failed`, `0 skipped`) |
| Environment & Canonical DB Verification (`verify_environment.ps1`) | `abc-shield-ai` | **PASS** | `8 / 8 PASSED` |
| Frontend Build (`vite build`) & Live UI Screenshots | Frontend (`Fin Proj`) | **BLOCKED (Host Tooling)** | `oxlint src/` passed (`0 errors`), but Vite 8 `rolldown` requires Node.js 20+ (host has Adobe `node.exe v18.15.0`) |
