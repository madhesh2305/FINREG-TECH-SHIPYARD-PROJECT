# ABC Shield AI/RAG — UAT Completion Report (02 December 2026)

**Module:** AI/RAG & Conflict Detection (`abc-shield-ai`)  
**Branch:** `ai-rag`  
**Owner:** Padma Kumar (AI/RAG Engineer)  
**Date:** 02 December 2026  

---

## 1. Executive Summary

This submission completes all AI/RAG-side actions for the FinRegTech ShipYard / ABC Shield UAT cycle (`UAT AI defects (1.12).pdf`) and promotes all 25 manager-reviewed canonical regulatory evidence records from Pending to Approved using the confirmed validation package (`ABC_Shield_25_Record_Validation_Approved_2026-10-20 (2)`).

- **25 Canonical Regulatory Records Approved:** All 25 canonical records (`UK-01`, `UK-02`, `UK-03`, `UK-09`, `EU-01`) now carry `validation_status: "Approved"`, `validation_date: "20 October 2026"`, and `is_approved_for_rag: True` across normalized records, chunks, and ChromaDB (`data/staging/madhesh_handover/step6/chroma_db`). All 25 text hashes were verified 100% unchanged.
- **Unreviewed & Legacy Records Remain Unapproved:** All 15 legacy records in `data/processed/` remain `is_approved_for_rag: False` (`15` vectors untouched), and supporting/deferred Source Register entries (`EU-02`, `UK-04..08`, `EU-03..06`) remain fail-closed.
- **AI/RAG UAT Defects Fixed:** Fixed shared-corpus project scoping (`AI-RAG-01`), explicit tenant-only isolation (`AI-PROJECT-01`), MLR 2017 / CDD out-of-scope gap handling (`AI-QUERY-03`), dynamic corpus approval responses (`MockLLMProvider`, `SYSTEM_GROUNDING_PROMPT`), and verified deterministic multi-account parity (`AI-QUERY-04`).
- **Cross-Repository Dependencies Documented Honestly:** Three defects/display gaps (`AI-QUERY-03` `"Statutory Evidence: None"` title formatting in backend mapper, `AI-HRQ-02` HRQ persistence on `/rag/analyze` + UI `/human-reviews` wiring, and `AI-COMPARE-02` UI placeholder IDs like `ADV-00T`) sit partially or wholly in `D:\vishal-backend` or `Fin Proj` and are reported with reproducible live HTTP/line-level evidence without altering teammate branches.

---

## 2. Canonical 25-Record Regulatory Approval Update

### Authoritative Approval Source & Backups
- **Source Package:** `ABC_Shield_25_Record_Validation_Approved_2026-10-20 (2)` (`Validation_Status: "Approved"`, `Validation_Date: "20 October 2026"`, `Approval/Validator: "Mohan / TTVCOM Programme Lead (confirmation reported by user)"`).
- **Pre-Modification Backup Created:** `data/backups/pre_approval_20261202/` (gitignored).
- **Audit Trail Created:** [`data/staging/fast_track/approval_audit_trail.json`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/data/staging/fast_track/approval_audit_trail.json) recording old vs. new status and SHA-256 text hashes for all 25 chunks (`text_unchanged: true` on 25/25 entries).

### Code & Data Changes Applied
- Synced approved workbooks (`ABC_Shield_Canonical_25_Record_Corpus.xlsx`, `ABC_Shield_Canonical_Source_Register.xlsx`) from `data/incoming_handover_20261021/` to `data/raw/`.
- [`rag/ingestion/normalizer.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/ingestion/normalizer.py): Preserves confirmed `Approved` / `SME Approved` validation status when the source register does not mark the source pending/deferred, while failing closed on pending, candidate, or deferred sources.
- [`scripts/prepare_fast_track_step2_kb.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/scripts/prepare_fast_track_step2_kb.py) and [`scripts/seed_canonical_vectors.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/scripts/seed_canonical_vectors.py): Enforced `total=25`, `valid=25`, `candidate=0`, `approved=25`, `is_approved_for_rag=True`, `validation_status="Approved"`, and reseeded `data/staging/madhesh_handover/step6/chroma_db` (`canonical_regulatory_records`, `25` vectors, `sentence-transformers` `all-MiniLM-L6-v2`, 384-dim).
- [`rag/generation/llm_interface.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/generation/llm_interface.py) and [`rag/generation/prompts.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/generation/prompts.py): Updated `MockLLMProvider` approval-status response and `SYSTEM_GROUNDING_PROMPT` rule 7 to inspect actual chunk approval flags dynamically.

---

## 3. UAT Defect Resolution Summary & Root Causes

| Defect ID | Description | Final Status | Summary & Owner Boundary |
| :--- | :--- | :--- | :--- |
| `AI-RAG-01` | Project-scoped query (`PRJ-4F46B1`) returns 0 chunks | **FIXED** | Updated [`rag/retrieval/retriever.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/retrieval/retriever.py) to include shared approved canonical records (`project_id is None and is_approved_for_rag is True`) alongside project-owned chunks while strictly blocking cross-tenant or unapproved shared docs. |
| `AI-UI-01` | Builder UI query forwarding & HRQ endpoint auth | **PASS** | Verified live on `:8000`: `POST /api/v1/rag/analyze` returns `401` unauthenticated, `403` outsider, `200` member; `GET /api/v1/projects/{projectId}/human-reviews` returns `401` unauthenticated, `403` outsider, `200` member. |
| `AI-QUERY-03` | MLR 2017 / CDD timelines retrieves Bribery Act chunks with 5 citations & 3 overlaps | **FIXED (AI/RAG)** / **BLOCKED (Backend UI label bug)** | Fixed in [`rag/generation/gap_handler.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/generation/gap_handler.py): added MLR 2017 / SI 2017/692 / CDD / JMLSG / POCA / KYC keywords to `OUT_OF_SCOPE_TAXONOMY`. Live queries on `:8001` and `:8000` return `OUT_OF_SCOPE`, `grounded=False`, `citations=[]`, `conflicts=[]`, zero fabricated timelines. Separate backend finding-label bug (`"Statutory Evidence: None"` on grounded queries) remains in `D:\vishal-backend\app\services\rag_service.py:396-408`. |
| `AI-QUERY-04` | Amritha vs Zendaya inconsistent chunks/citations/overlaps for same query | **PASS (AI/RAG)** | Verified deterministic identical outputs (`status=CONFLICT_DETECTED`, `grounded=True`, `evidence=5`, `citations=5`, `conflicts=1`, identical `chunk_id`s) across two independent Builder accounts via live `:8000` `POST /api/v1/rag/analyze`. Historical account divergence is traced to different backend endpoints (`/rag/analyze` vs `/query` `scope_tenant_documents` flag) or project-level DB state. |
| `AI-HRQ-02` | Human Verification Queue shows Clear when query requires review | **BLOCKED (Backend + Frontend Dependency)** | Live test on `:8000` confirmed `POST /api/v1/query` persists `ConflictGap` rows (`review_status="OPEN"`) readable via `GET /api/v1/projects/{projectId}/human-reviews`, whereas `POST /api/v1/rag/analyze` (used by Frontend) does NOT write `ConflictGap` rows, and Frontend (`Fin Proj/src/`) does not call `/human-reviews`. |
| `AI-COMPARE-02` | Advice comparison failing 404 with invalid `ADV-00T` | **BLOCKED (Frontend / Backend Advice ID Handling)** | `POST /api/v1/compare` (`:8001`) and `POST /api/v1/rag/compare` (`:8000`) return `200 OK` with `decision=null`, differences, relationships, and approved citations for valid advice payloads; missing advice returns `404` (`Advice '999999' not found`) on DB lookup and empty payloads return `422`. UI must avoid placeholder `ADV-00T` IDs. |
| `AI-PROJECT-01` | Tenant-scope query (`PRJ-05443F`) returns insufficient evidence when no project docs exist | **FIXED** | Added `tenant_only` scope handling across [`rag/pipeline/advice_adapter.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/pipeline/advice_adapter.py), [`rag/generation/grounded_generator.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/generation/grounded_generator.py), and [`rag/retrieval/retriever.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/rag/retrieval/retriever.py). With `context={"scope": "tenant_only"}`, `PRJ-05443F` returns `INSUFFICIENT_EVIDENCE` / `NO_RETRIEVED_EVIDENCE` with 0 leaked records. |

---

## 4. External Dependencies (Backend & Frontend Teams)

1. **Backend (`D:\vishal-backend\app\services\rag_service.py:396-408`):** `format_rag_response_for_frontend` reads `cit.get('topic')` and `cit.get('sourceTitle')`, which are absent from `formatted_citations` (lines `195-210`), causing grounded findings to display `"Statutory Evidence: None"`. Update fallback keys to use `regulation` / `title` / `official_source`.
2. **Backend (`D:\vishal-backend\app\api\v1\ai.py:145-258`):** `POST /api/v1/rag/analyze` does not persist `ConflictGap` records when gaps/unapproved evidence occur (unlike `POST /api/v1/query` at lines `516-566`), and `rag_service.py:207, 218` still hardcodes the old fallback `"Approved for RAG Integration - Pending SME Validation"`.
3. **Frontend (`Fin Proj/src/`):** Wire Human Verification Queue view to `GET /api/v1/projects/{projectId}/human-reviews`, ensure real persisted numeric `advice_id`s are selected for advice comparisons rather than placeholder `ADV-00T`, and surface backend `404`/`422` errors transparently.

---

## 5. Verification Evidence

- **AI/RAG Automated Pytest Suite:** `907 passed in 27.42s` (`0 failed`, `0 skipped`), including new UAT regression suite [`tests/test_uat_02_dec_2026.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/tests/test_uat_02_dec_2026.py).
- **Windows Environment & Canonical Verification ([`scripts/verify_environment.ps1`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/scripts/verify_environment.ps1)):** `8 / 8 PASSED` (`25` approved canonical vectors, `5` source IDs, `384`-dim `sentence-transformers`, Uvicorn ready).
- **Task 10 Evaluation ([`scripts/run_evaluation.py`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/scripts/run_evaluation.py)):** `MRR 0.9524`, `Recall@5 1.0000`, `Citation Validity Rate 100.0%`, Safety & Adversarial Checks `6 / 6 Passed`.
- **Service Health Probe ([`scripts/verify_services.ps1`](file:///D:/FInregTech%20Shipyard/abc-shield-ai/scripts/verify_services.ps1)):** Ports `8001` (`HEALTHY`), `8000` (`HEALTHY`), `5173` (`LISTENING`, HTTP `200 OK`) verified operational together.
- **Backend RAG Integration Suite (`D:\vishal-backend` `tests/test_rag_integration.py` + `test_rag_handover_endpoints.py`):** `20 passed, 4 failed` where all 4 failures reflect legacy pre-approval / pre-`AI-RAG-01` test assertions expecting `is_approved_for_rag is False`, `UNAPPROVED_EVIDENCE`, or zero shared-corpus retrieval when `project_id` is sent.

---

## 6. UAT Retest Instructions

1. Ensure AI/RAG service runs on `127.0.0.1:8001` from `abc-shield-ai` `.venv` (serving `step6/chroma_db` with `25` approved vectors).
2. Re-run `AI-RAG-01`, `AI-PROJECT-01` (with `context: {"scope": "tenant_only"}`), `AI-QUERY-03` (MLR 2017 CDD), and `AI-QUERY-04` (two Builder accounts querying identical project/context).
3. Coordinate with Vishal & Harshini on Sections 4.1–4.3 before re-testing `AI-HRQ-02`, `AI-COMPARE-02`, and `"Statutory Evidence: <Title>"` rendering in the Builder UI.
