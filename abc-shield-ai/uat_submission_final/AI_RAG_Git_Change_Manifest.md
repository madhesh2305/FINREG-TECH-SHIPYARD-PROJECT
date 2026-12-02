# ABC Shield AI/RAG — Git Change Manifest

- **Repository Root**: `D:\FInregTech Shipyard`
- **Authorized Directory**: `D:\FInregTech Shipyard\abc-shield-ai`
- **Active Branch**: `ai-rag` (`HEAD` preserved at `8fe89aa`, zero commits/pushes made)

## 1. Modified Tracked Files (12 files in `abc-shield-ai`)

| File | Purpose of Modification |
| :--- | :--- |
| `abc-shield-ai/.env.example` | Align template defaults with `canonical` ChromaDB store, isolated `tenant_chroma_db`, `human_review_queue.sqlite3`, and `LLM_PROVIDER=mock`. |
| `abc-shield-ai/.gitignore` | Exclude `data/tenant_chroma_db/` and `*.sqlite3*` WAL/SHM runtime artifacts while keeping code/tests/UAT reports tracked. |
| `abc-shield-ai/api/dependencies.py` | Add `get_tenant_vector_store()`, `get_human_review_store()`, `reset_human_review_store()`, and wire isolated `tenant_vector_store` into `RegulatoryRetriever`. |
| `abc-shield-ai/api/main.py` | Include `human_reviews_router`, permit `PATCH` in CORS `allow_methods`, update stale Swagger notice regarding 25 canonical records. |
| `abc-shield-ai/api/routes/query.py` | Extract optional `context.tenant_id` and persist `requires_human_review=True` outcomes via guarded `HumanReviewStore.enqueue_from_response`. |
| `abc-shield-ai/config/settings.py` | Configure deterministic `tenant_chroma_persist_dir`, `tenant_chroma_collection_name`, and `human_review_db_path`. |
| `abc-shield-ai/rag/generation/grounded_generator.py` | Forward `tenant_id` to `RegulatoryRetriever` and emit truthful clear empty explanation naming `project_id` under `tenant_only=True`. |
| `abc-shield-ai/rag/output/structured_response.py` | Add `project_id`, `tenant_id`, and `corpus_source` (`PUBLIC_SHARED` / `TENANT_PRIVATE`) to `RetrievedEvidenceItem` while preserving all 11 fields of `StructuredAIResponse`. |
| `abc-shield-ai/rag/pipeline/advice_adapter.py` | Propagate `context.tenant_id` from advice requests into `GroundedGenerator`. |
| `abc-shield-ai/rag/retrieval/retriever.py` | Support separate `tenant_vector_store`, `tenant_id` filtering, and `corpus_source` provenance on `RetrievalResult`. |
| `abc-shield-ai/rag/retrieval/vector_store.py` | Stamp `project_id` and `tenant_id` into ChromaDB metadata cleanly, guard empty/small queries, and add canonical-protected `delete_by_project_id`. |
| `abc-shield-ai/tests/conftest.py` | Isolate session `tenant_chroma_persist_dir` and `human_review_db_path` into pytest temp directories. |

## 2. New Untracked Files (AI/RAG-Owned)

- `api/routes/human_reviews.py` — Human Review Queue REST API (`GET` list/project/item, `PATCH` validated status transition).
- `rag/pipeline/human_review_store.py` — SQLite-backed `HumanReviewStore` (restart survival, deduplication, status transitions, `tenant_id`/`project_id` filtering).
- `rag/pipeline/tenant_indexer.py` — `TenantDocumentIndexer` targeting isolated `tenant_project_documents` with shared 384-dim `all-MiniLM-L6-v2` embeddings.
- `tests/test_uat_03_dec_2026_defects.py` — Comprehensive UAT defect verification & isolation test suite (`7` tests).
- `uat_submission_03_dec_2026/` (4 markdown reports preserved untouched).
- `uat_submission_final/` (5 markdown reports in final submission package).

## 3. Preserved External / Untouched Artifacts

- Harshini Frontend (`feature/harshini-frontend`): **0 files modified or accessed**.
- Vishal Backend (`feature/vishal-backend`): **0 files modified or accessed**.
- Parent-directory pre-existing untracked files (`../ABC_Shield_AI_RAG_Final_Handover_Report.md`, `../live_api_results.json`): **untouched and unstaged**.
- Previous UAT packages (`uat_submission_02_dec_2026/`, `uat_submission_03_dec_2026/`) and ChromaDB data stores (`step6/chroma_db`, `data/processed/chroma_db`, `data/chroma_db`): **preserved intact**.
