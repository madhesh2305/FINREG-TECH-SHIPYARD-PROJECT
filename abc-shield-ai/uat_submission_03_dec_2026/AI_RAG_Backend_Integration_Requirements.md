# AI/RAG <-> Backend Integration Requirements (For Vishal — `feature/vishal-backend`)

Prepared by: AI/RAG Module (`abc-shield-ai`, branch `ai-rag`)  
Date: 03 Dec 2026

Per strict module ownership rules, no files in `feature/vishal-backend` or `feature/harshini-frontend` were accessed or modified. The items below document the exact cross-module integration requirements discovered during the 02-12-2026 UAT defect audit.

---

## 1. Defect 1 Alignment: Human Review Queue Persistence Across Application Refresh

### Observed Gap
- AI/RAG (`abc-shield-ai`) now persists queries flagged `requires_human_review=True` (including `PUBLIC` queries with `project_id=None`, `UNAPPROVED_EVIDENCE`, `CONFLICTING_EVIDENCE`, `INSUFFICIENT_RETRIEVED_EVIDENCE`, and `CONFLICT_DETECTED`) in SQLite and exposes:
  - `GET /api/v1/human-reviews?project_id=...&public_only=...&status=...&include_closed=...`
  - `GET /api/v1/projects/{project_id}/human-reviews`
  - `GET /api/v1/human-reviews/{review_id}`
  - `PATCH /api/v1/human-reviews/{review_id}`
- However, when the Builder Frontend refreshes via Main Backend (`8000`), Main Backend reads from its own PostgreSQL `ConflictGap` / Human Review tables (and scopes exclusively by numeric `project_id`).

### Required Backend Actions (Vishal)
1. Ensure **all** AI/RAG responses from both `POST /api/v1/query` and `POST /api/v1/rag/analyze` that return `metadata.requires_human_review == true` (including `UNAPPROVED_EVIDENCE`, `CONFLICTING_EVIDENCE`, `INSUFFICIENT_RETRIEVED_EVIDENCE`, and `GAP_DETECTED` — not just `conflicts`) persist a deduplicated review record in PostgreSQL when `project_id` is supplied.
2. Decide and enforce whether public-corpus queries (without a specific `project_id`) are either:
   - scoped on Main Backend by the user's active workspace `project_id` before persisting, **or**
   - exposed on an admin/public review endpoint on Main Backend (or proxied from AI/RAG `GET http://127.0.0.1:8001/api/v1/human-reviews?public_only=true`).
3. Ensure `GET /api/v1/projects/{project_id}/human-reviews` returns those persisted rows cleanly across full page reloads.

---

## 2. Defect 2 Alignment: Tenant Document Indexing Pipeline for `PRJ-FCFBA0` (and Other Projects)

### Observed State in AI/RAG
- AI/RAG maintains a dedicated tenant ChromaDB store (`data/tenant_chroma_db`, collection `tenant_project_documents`), strictly separate from the 25-vector public canonical collection (`canonical_regulatory_records`).
- `PRJ-FCFBA0` currently has **0** indexed tenant documents in AI/RAG; queries with `context={"scope": "tenant_only"}` return an honest `NO_RETRIEVED_EVIDENCE` / `INSUFFICIENT_EVIDENCE` empty response rather than leaking public regulatory chunks.
- AI/RAG fixed `ChromaVectorStore._sanitize_metadata` so `project_id` is preserved in ChromaDB metadata and added `rag/pipeline/tenant_indexer.py` (`TenantDocumentIndexer`).

### Required Backend / Ingestion Actions (Vishal)
1. Confirm how project-uploaded compliance documents in Main Backend are triggered for RAG indexing.
2. Align a document-indexing contract (or CLI/HTTP ingestion call) passing `project_id` (e.g. `"PRJ-FCFBA0"` or backend string identifier used consistently in `/rag/analyze`), text chunks, and document provenance into AI/RAG's `TenantDocumentIndexer`.
3. Ensure `project_id` format sent at indexing time matches the exact string format sent in `POST /api/v1/query` / `/api/v1/rag/analyze` (`"PRJ-..."` vs numeric ID).

---

## 3. Defect 3 Alignment: `POST /internal/v1/tenant/projects/purge -> 404`

### Ambiguity & Current State
- `POST /internal/v1/tenant/projects/purge` does **not** exist in `abc-shield-ai` (AI/RAG) and returns `404 Not Found`.
- Because AI/RAG cannot inspect `feature/vishal-backend`, it cannot verify from AI/RAG alone:
  - Whether Main Backend expects **AI/RAG (`8001`)** to host `POST /internal/v1/tenant/projects/purge` (called by Main Backend on project deletion), **or** whether Main Backend itself missed registering an internal route.
  - Exact request field names (`project_id: str` vs `project_ids: list[str]` vs `tenant_id`), response schema, and service-to-service authentication header.

### Safe Core Primitive Ready in AI/RAG
- `ChromaVectorStore.delete_by_project_id(project_id: str) -> int` and `TenantDocumentIndexer.purge_project(project_id: str) -> int` are implemented and verified:
  - Deletes ONLY tenant vectors matching `project_id` inside `tenant_project_documents`.
  - Raises `ValueError` on empty/blank `project_id`.
  - Raises `PermissionError` if ever pointed at `canonical_regulatory_records` or legacy `regulatory_records`.

### Recommended HTTP Contract Specification for Alignment
- **Service Owner (Recommended)**: Hosted on **AI/RAG (`8001`)** as `POST /internal/v1/tenant/projects/purge`, invoked server-to-server by **Main Backend (`8000`)** upon authorized project deletion in PostgreSQL (and NEVER exposed directly to browser CORS/Frontend).
- **Mandatory Auth Requirement**: Shared service secret header (e.g. `X-Internal-Service-Token: <INTERNAL_SERVICE_TOKEN>` configured in `.env` on both Backend and AI/RAG) verified with constant-time comparison (`hmac.compare_digest`), returning `401 Unauthorized` if missing/invalid.
- **Proposed Request JSON**:
  ```json
  {
    "project_id": "PRJ-EXAMPLE-001",
    "reason": "project_deleted_by_owner"
  }
  ```
- **Proposed Response JSON (`200 OK`)**:
  ```json
  {
    "status": "PURGED",
    "project_id": "PRJ-EXAMPLE-001",
    "deleted_vectors": 0,
    "deleted_review_items": 0,
    "protected_canonical_intact": true
  }
  ```
- Once Vishal confirms the exact payload schema and internal auth header name/env var, Padma Kumar can expose `api/routes/internal_tenant.py` on `ai-rag` and verify live integration with a disposable test project.
