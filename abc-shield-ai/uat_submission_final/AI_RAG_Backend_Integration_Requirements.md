# AI/RAG <-> Backend Integration Requirements (For Vishal — `feature/vishal-backend`)

Module Owner: Padma Kumar (`abc-shield-ai`, branch `ai-rag`)  
Scope Rule: Strict single-module ownership respected. Zero files in `feature/vishal-backend` or `feature/harshini-frontend` were accessed or modified.

---

## 1. Human Review Queue Persistence & Refresh Integration (Defect 1)

### Current AI/RAG Capability (`http://127.0.0.1:8001`)
AI/RAG now automatically persists any query where `metadata.requires_human_review == true` into SQLite (`HumanReviewStore`) across restarts, with active-state deduplication (`occurrence_count`) and `project_id` / `tenant_id` metadata:
- `GET /api/v1/human-reviews` (query params: `project_id`, `tenant_id`, `public_only`, `status`, `include_closed`)
- `GET /api/v1/projects/{project_id}/human-reviews` (query params: `status`, `include_closed`)
- `GET /api/v1/human-reviews/{review_id}`
- `PATCH /api/v1/human-reviews/{review_id}` (JSON body: `{"status": "UNDER_REVIEW"|"RESOLVED"|"DISMISSED"|"OPEN", "reviewer_notes": "...", "reviewed_by": "..."}`)

`HumanReviewItem` Response Schema:
```json
{
  "review_id": "HRQ-AA813FCD07CB",
  "project_id": "PRJ-FCFBA0",
  "tenant_id": "TNT-001",
  "scope_type": "TENANT",
  "request_id": "REQ-...",
  "query": "FCA SYSC 6.1",
  "response_status": "CONFLICTING_EVIDENCE",
  "external_status": "CONFLICT_DETECTED",
  "gap_type": "CONFLICTING_EVIDENCE",
  "reason": "...",
  "retrieved_chunk_ids": ["UK-03-R002-C01"],
  "retrieved_record_ids": ["UK-03-R002"],
  "approved_evidence_count": 5,
  "candidate_evidence_count": 0,
  "conflict_ids": ["CO-005"],
  "status": "OPEN",
  "reviewer_notes": null,
  "reviewed_by": null,
  "occurrence_count": 2,
  "dedup_key": "...",
  "created_at": "2026-12-02T...",
  "updated_at": "2026-12-02T..."
}
```

### Required Backend Actions (Vishal)
1. Ensure Main Backend (`8000`) persists deduplicated PostgreSQL review tasks for **all** AI/RAG responses with `metadata.requires_human_review == true` across both `/api/v1/query` and `/api/v1/rag/analyze` (including `UNAPPROVED_EVIDENCE`, `CONFLICTING_EVIDENCE`, `INSUFFICIENT_RETRIEVED_EVIDENCE`, and `GAP_DETECTED` — not solely conflict records).
2. Decide and implement handling for public-corpus queries (`project_id: null`): either attach the user's active project context in Backend before persistence or expose/proxy AI/RAG's `?public_only=true` queue through an authorized Backend endpoint.
3. Pass optional `context.tenant_id` in Gateway requests (never trusting unvalidated client tenant claims; enforced from authenticated user/project membership on Backend).

---

## 2. Tenant Document Indexing Pipeline Integration (Defect 2 & 3)

### Current AI/RAG Capability
- Separate persistent tenant vector store (`data/tenant_chroma_db`, collection `tenant_project_documents`), never mixed with the 25 canonical records (`canonical_regulatory_records`).
- `TenantDocumentIndexer` (`rag/pipeline/tenant_indexer.py`) embeds chunks using 384-dim `all-MiniLM-L6-v2` and stores both `project_id` and `tenant_id` in ChromaDB metadata.
- Every `RetrievedEvidenceItem` now returns `project_id`, `tenant_id`, and `corpus_source` (`"PUBLIC_SHARED"` or `"TENANT_PRIVATE"`).

### Required Backend Actions (Vishal)
1. Confirm whether project `PRJ-FCFBA0` has uploaded files in Backend PostgreSQL/object storage; if yes, wire Backend's file upload/processing flow to an agreed indexing call passing consistent `project_id` (e.g. `"PRJ-FCFBA0"`) and `tenant_id`.
2. Ensure `/api/v1/rag/analyze` sets `context.scope = "tenant_only"` when requesting private-project-only retrieval vs default combined retrieval.

---

## 3. Tenant Project Purge Alignment: `POST /internal/v1/tenant/projects/purge -> 404` (Defect 4)

### Current Status
- Route does **not** exist in `abc-shield-ai` (`404` reproduced) and no caller payload/auth header contract exists inside `abc-shield-ai`.
- `ChromaVectorStore.delete_by_project_id(project_id)` is implemented, tested on disposable projects, refuses blank `project_id` (`ValueError`), and refuses `canonical_regulatory_records` / `regulatory_records` (`PermissionError`).

### Proposed Contract for Backend <-> AI/RAG Alignment
- **Owner**: AI/RAG (`127.0.0.1:8001`) hosts `POST /internal/v1/tenant/projects/purge`; Main Backend (`8000`) invokes it server-to-server upon authorized project deletion in PostgreSQL.
- **Authentication**: Shared internal secret header `X-Internal-Service-Token: <INTERNAL_SERVICE_TOKEN>` configured via `.env` on both services (constant-time validation; `401` if missing/invalid).
- **Request Payload**:
  ```json
  {
    "project_id": "PRJ-EXAMPLE-001",
    "tenant_id": "TNT-EXAMPLE-001",
    "reason": "project_deleted"
  }
  ```
- **Response Payload (`200 OK`)**:
  ```json
  {
    "status": "PURGED",
    "project_id": "PRJ-EXAMPLE-001",
    "deleted_vectors": 0,
    "canonical_protected": true
  }
  ```
- **Error Responses**: `401 Unauthorized` (invalid/missing internal token), `403 Forbidden` (attempt against protected canonical store), `422 Unprocessable Entity` (empty/invalid `project_id`).
