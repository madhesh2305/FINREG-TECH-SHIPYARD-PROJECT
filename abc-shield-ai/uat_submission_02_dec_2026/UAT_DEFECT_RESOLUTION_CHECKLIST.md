# UAT Defect & Task Checklist (02 December 2026)

| Item | Scope / Owner | Status | Verified Result / Dependency |
| :--- | :--- | :--- | :--- |
| Approve all 25 manager-reviewed canonical records (`Pending -> Approved`, `20 October 2026`) | `abc-shield-ai` (AI/RAG & KB) | **DONE** | 25/25 `is_approved_for_rag=True`, `validation_status="Approved"` in JSON & `step6/chroma_db`; SHA-256 texts unchanged (`approval_audit_trail.json`) |
| Preserve legacy 15-record corpus & unreviewed/deferred sources as unapproved | `abc-shield-ai` (AI/RAG & KB) | **DONE** | 15/15 `data/processed/` records stay `is_approved_for_rag=False`; `EU-02`, `UK-04..08`, `EU-03..06` stay fail-closed |
| `AI-RAG-01`: Project-scoped query returns shared approved canonical corpus without cross-tenant leak | `abc-shield-ai` | **FIXED** | `PRJ-4F46B1` returns `GROUNDED`, 5 approved citations (`validation_status="Approved"`); foreign tenant chunks excluded |
| `AI-UI-01`: Authenticated UI query forwarding & HRQ endpoint auth | `abc-shield-ai` + Main Backend | **PASS** | Unauth `401`, non-member `403`, member `200` verified live on `:8000` for `/rag/analyze` & `/human-reviews` |
| `AI-QUERY-03`: CDD verification timelines under MLR 2017 returns evidence gap without Bribery Act citations | `abc-shield-ai` | **FIXED** | Returns `OUT_OF_SCOPE`, `grounded=False`, `0` citations, `0` conflicts, zero fabricated MLR timelines |
| `AI-QUERY-03` (UI display note): `"Statutory Evidence: None"` on grounded citations | Main Backend (`D:\vishal-backend\app\services\rag_service.py:396-408`) | **BLOCKED (Backend Dependency)** | Backend reads `cit.get('topic')` / `cit.get('sourceTitle')` instead of `title` / `regulation`; observed live on `:8000` |
| `AI-QUERY-04`: Identical queries across two Builder accounts return consistent findings | `abc-shield-ai` + Main Backend | **PASS (AI/RAG)** | Identical `status`, `grounded`, `5` evidence chunks, `5` citations, `1` conflict verified across 2 Builder accounts on `:8000` |
| `AI-HRQ-02`: Routed review tasks visible in Human Verification Queue UI | Main Backend + Frontend (`Fin Proj`) | **BLOCKED (Backend + Frontend Dependency)** | `/query` persists `ConflictGap` (`review_status="OPEN"`), but `/rag/analyze` does not persist `ConflictGap` and Frontend does not call `/human-reviews` |
| `AI-COMPARE-02`: Advice compare fails with invalid placeholder `ADV-00T` (`404`) | Main Backend + Frontend (`Fin Proj`) | **BLOCKED (Frontend / Backend Advice IDs)** | Valid compare returns `200` with `decision=null`; invalid DB ID returns `404`; empty input returns `422` |
| `AI-PROJECT-01`: Tenant-only query (`PRJ-05443F`) with 0 project docs fails closed cleanly | `abc-shield-ai` | **FIXED** | `context={"scope": "tenant_only"}` returns `INSUFFICIENT_EVIDENCE` / `NO_RETRIEVED_EVIDENCE` (`0` docs, `0` citations) |
| Full Pytest Regression Suite (`tests/`) | `abc-shield-ai` | **PASS** | `907 passed in 27.42s` (`0 failed`, `0 skipped`) |
| Environment & Canonical DB Verification (`verify_environment.ps1`) | `abc-shield-ai` | **PASS** | `8 / 8 PASSED` |
| 3-Tier Live Service Health (`verify_services.ps1`) | `:8001`, `:8000`, `:5173` | **PASS** | All 3 services healthy/listening (`HTTP 200 OK`) |
