# ABC Shield AI/RAG — Windows Python 3.12 Setup & Application Control Guide

**Project Directory:** `D:\FInregTech Shipyard\abc-shield-ai`  
**Git Branch:** `ai-rag`  
**Target Python Version:** Python 3.12 (project-owned `.venv`)  
**Canonical Store:** `data/staging/madhesh_handover/step6/chroma_db` (`canonical_regulatory_records`, 25 vectors)

---

## 1. Reproducible Windows Environment Setup

### Step 1: Verify Python 3.12
```powershell
cd "D:\FInregTech Shipyard\abc-shield-ai"
py -3.12 --version
```
Expected: `Python 3.12.x`.

### Step 2: Create and Activate Project-Owned `.venv`
```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -c "import sys; print(sys.executable); print(sys.version)"
```
Verify that `sys.executable` resolves inside `...\abc-shield-ai\.venv\Scripts\python.exe`.

### Step 3: Install Requirements
```powershell
python -m pip install -r requirements.txt
python -m pip check
```
Expected: `No broken requirements found.`

### Step 4: Verify `openpyxl` Installation
`openpyxl==3.1.5` is declared in `requirements.txt` for Excel regulatory workbook ingestion (`rag/ingestion/excel_loader.py`).
```powershell
python -c "import openpyxl; print('openpyxl:', openpyxl.__version__)"
```

### Step 5: Verify Embedding Dependencies & Runtime
```powershell
python -c "from rag.retrieval.embeddings import EmbeddingManager; em = EmbeddingManager(); v = em.embed_text('test'); print('backend:', em.backend_name, 'dim:', len(v))"
```
Expected: `dim: 384` with `backend: sentence-transformers` (or `onnxruntime-minilm` on Windows hosts where Application Control blocks unsigned SciPy/PyTorch DLLs — see Section 2 below).

---

## 2. Windows Application Control Diagnosis & Policy-Compliant Remediation

### Root Cause Analysis
When importing `sentence_transformers` on Windows 11 systems protected by **Smart App Control (SAC)**, **Windows Defender Application Control (WDAC)**, or **AppLocker**, the import fails at the SciPy native extension layer:

1. **Exact Import Chain:**
   `scripts/seed_canonical_vectors.py`
   -> `rag.retrieval.embeddings.EmbeddingManager._get_model()`
   -> `from sentence_transformers import SentenceTransformer`
   -> `sentence_transformers\util\retrieval.py`
   -> `sentence_transformers\util\similarity.py` (`from sklearn.metrics import pairwise_distances`)
   -> `sklearn\base.py` -> `sklearn\utils\_param_validation.py` (`from scipy.sparse import csr_array, issparse`)
   -> `scipy` native `.pyd` extensions and `scipy.libs\libscipy_openblas-*.dll`

2. **Package & Binary Signing Audit (Python 3.12 PyPI Wheels):**
   | Package | Version | Binary Path | Authenticode Status |
   | :--- | :--- | :--- | :--- |
   | `scipy` | `1.18.1` | `.venv\Lib\site-packages\scipy.libs\libscipy_openblas-*.dll`, `scipy\**\*.cp312-win_amd64.pyd` | `NotSigned` (PyPI MinGW/Meson build) |
   | `torch` | `2.14.0+cpu` | `.venv\Lib\site-packages\torch\lib\c10.dll`, `torch_cpu.dll`, `torch.dll` | `NotSigned` (`libiomp5md.dll` is Intel-signed) |
   | `numpy` | `2.5.3` | `.venv\Lib\site-packages\numpy.libs\libscipy_openblas64_-*.dll`, `numpy\**\*.pyd` | `NotSigned` (`msvcp140-*.dll` is Microsoft-signed) |
   | `onnxruntime` | `1.30.0` | `.venv\Lib\site-packages\onnxruntime\capi\onnxruntime.dll`, `onnxruntime_providers_shared.dll`, `onnxruntime_pybind11_state.pyd` | **`Valid` (`CN=Microsoft Corporation`)** |

   Because standard PyPI wheels for `scipy` and `torch` distribute unsigned DLLs/`.pyd` files, Windows Application Control may reject them (`ImportError: DLL load failed` / `WinError 4551`).

### Policy-Compliant Solutions

#### Option A: Built-in Microsoft-Signed ONNX Runtime Support (`all-MiniLM-L6-v2`)
- ChromaDB (`1.5.9`, already in `requirements.txt`) includes `chromadb.utils.embedding_functions.ONNXMiniLM_L6_V2`, which runs the **exact same `all-MiniLM-L6-v2` model** (384 dimensions, unit-normalized, verified cosine similarity `0.9999999`–`1.0` against PyTorch `SentenceTransformer`) over **Microsoft-signed `onnxruntime`** without importing `scipy`, `scikit-learn`, or `torch`.
- `EmbeddingManager` (`rag/retrieval/embeddings.py`) automatically uses `sentence-transformers` when permitted by system policy and transparently uses the verified `ONNXMiniLM_L6_V2` adapter for `all-MiniLM-L6-v2` if `sentence_transformers` fails to load due to an `ImportError`/`OSError` DLL block.

#### Option B: Official Administrator Application Control Approval (If Full PyTorch/SciPy or Strict WDAC Allowlisting Is Required)
Do **NOT** disable Windows Defender, Smart App Control, WDAC, or AppLocker, and never replace DLLs from unofficial sources. Instead, request authorized IT/Security administrator approval:

1. **Inspect CodeIntegrity / AppLocker Event Logs on the Affected Host:**
   ```powershell
   Get-WinEvent -LogName "Microsoft-Windows-CodeIntegrity/Operational" -MaxEvents 50 |
     Where-Object { $_.Id -in 3076, 3077, 3033 } |
     Select-Object TimeCreated, Id, Message | Format-List
   Get-WinEvent -LogName "Microsoft-Windows-AppLocker/EXE and DLL" -MaxEvents 50 |
     Select-Object TimeCreated, Id, Message | Format-List
   ```
2. **Collect Package Hashes for Administrator WDAC/AppLocker Policy:**
   ```powershell
   Get-ChildItem -Recurse ".\.venv\Lib\site-packages\scipy*",".\.venv\Lib\site-packages\torch*",".\.venv\Lib\site-packages\numpy*",".\.venv\Lib\site-packages\tokenizers*" -Include *.dll,*.pyd |
     Get-FileHash -Algorithm SHA256 |
     Export-Csv -Path "venv_binary_hashes.csv" -NoTypeInformation
   ```
3. **Administrator Policy Addition (WDAC / Intune / AppLocker):**
   - **WDAC:** Generate a supplemental policy rule (`New-CIPolicyRule -Level Hash` or signed catalog via `PackageInspector.exe`) scoped strictly to the approved `.venv` hashes and deploy via Microsoft Intune / Group Policy.
   - **AppLocker:** Add approved file-hash or controlled service-account path rules under **DLL Rules** for the vetted `.venv\Lib\site-packages` binaries.

---

## 3. Canonical ChromaDB Seeding & Verification

### Seed Canonical 25 Vectors
- **Source Chunks:** `data/staging/fast_track/regulatory_chunks.json` (25 validated chunks)
- **Destination Directory:** `data/staging/madhesh_handover/step6/chroma_db`
- **Collection Name:** `canonical_regulatory_records`
- **Expected Vector Count:** `25`
- **Expected Source IDs:** `EU-01`, `UK-01`, `UK-02`, `UK-03`, `UK-09`

```powershell
.\.venv\Scripts\python.exe scripts/seed_canonical_vectors.py
```
(Use `--reset` for a clean collection rebuild: `.\.venv\Scripts\python.exe scripts/seed_canonical_vectors.py --reset`.)

### Fresh-Process Persistent Store Verification
```powershell
.\.venv\Scripts\python.exe -c "
import chromadb
client = chromadb.PersistentClient(path='data/staging/madhesh_handover/step6/chroma_db')
col = client.get_collection('canonical_regulatory_records')
data = col.get(include=['metadatas', 'embeddings'])
print('Count:', len(data['ids']))
print('Sources:', sorted({m['source_id'] for m in data['metadatas']}))
print('All Unapproved:', all(m['is_approved_for_rag'] is False for m in data['metadatas']))
print('All Pending SME:', all(m['validation_status'] == 'Approved for RAG Integration - Pending SME Validation' for m in data['metadatas']))
"
```

---

## 4. Service Startup & Readiness Verification

### Start AI/RAG Service (Port 8001)
```powershell
.\.venv\Scripts\python.exe -m api.main
```

### Verify Health & Readiness Endpoints
```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8001/health" | ConvertTo-Json
Invoke-RestMethod -Uri "http://127.0.0.1:8001/api/v1/health" | ConvertTo-Json
```
Expected: `"status": "ok"`, `"rag_pipeline_initialized": true`, `"chromadb_status": "connected"`.

### Automated Environment & Service Verification Script
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify_environment.ps1
```
(Run with `-SkipServiceProbe` before starting Uvicorn if verifying environment + seeded ChromaDB only.)

---

## 5. Troubleshooting Missing Canonical Storage (Fail-Closed Behavior)

The API is intentionally **fail-closed**:
- If `data/staging/madhesh_handover/step6/chroma_db` is missing or contains `< 25` vectors, `api/main.py` lifespan startup fails with `FileNotFoundError` / `RuntimeError` so Uvicorn refuses to serve ungrounded traffic.
- `GET /health` and `GET /api/v1/health` dynamically return `status: "degraded"`, `rag_pipeline_initialized: false`, `chromadb_status: "disconnected"`.
- **Resolution:** Run `.\.venv\Scripts\python.exe scripts/seed_canonical_vectors.py` to generate the canonical 25-vector store, then restart `.\.venv\Scripts\python.exe -m api.main`.
