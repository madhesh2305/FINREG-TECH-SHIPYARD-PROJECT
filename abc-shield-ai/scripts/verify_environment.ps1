<#
.SYNOPSIS
    Comprehensive Windows Environment, Dependency, Canonical ChromaDB, and Readiness Verifier.
.DESCRIPTION
    Verifies all prerequisites for ABC Shield AI/RAG without fabricating pass results:
    1. Project-owned Python executable inside .venv
    2. Python 3.12 version requirement
    3. openpyxl declared in requirements.txt and importable in .venv
    4. Embedding dependencies and 384-dim all-MiniLM-L6-v2 runtime availability
    5. Canonical ChromaDB directory existence (data/staging/madhesh_handover/step6/chroma_db)
    6. Canonical collection existence (canonical_regulatory_records)
    7. Exactly 25 vectors, 5 expected source IDs, and preserved Pending SME Validation flags
    8. Live Uvicorn service readiness (/health and /api/v1/health on port 8001)
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\verify_environment.ps1
#>

param(
    [string]$ServiceUrl = "http://127.0.0.1:8001",
    [switch]$SkipServiceProbe
)

$ErrorActionPreference = "Stop"

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$VenvPython = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
$RequirementsPath = Join-Path $ProjectRoot "requirements.txt"
$CanonicalDir = Join-Path $ProjectRoot "data\staging\madhesh_handover\step6\chroma_db"
$CollectionName = "canonical_regulatory_records"

$Checks = @()
$AllPassed = $true

function Add-CheckResult {
    param([string]$Name, [bool]$Passed, [string]$Details)
    if (-not $Passed) { $script:AllPassed = $false }
    $status = if ($Passed) { "PASS" } else { "FAIL" }
    $color = if ($Passed) { "Green" } else { "Red" }
    Write-Host "[$status] $Name - $Details" -ForegroundColor $color
    $script:Checks += [PSCustomObject]@{
        Check   = $Name
        Status  = $status
        Details = $Details
    }
}

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " ABC Shield AI/RAG - Windows Environment & Canonical Verification" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "Project Root : $ProjectRoot"
Write-Host "Timestamp    : $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Write-Host ""

# 1. Verify project .venv Python exists
if (Test-Path $VenvPython) {
    $resolvedExe = & $VenvPython -c "import sys; print(sys.executable)" 2>$null
    $belongsToVenv = ($resolvedExe -and ($resolvedExe -like "*\.venv\Scripts\python.exe"))
    Add-CheckResult -Name "1. Project .venv Python" -Passed $belongsToVenv -Details $resolvedExe
} else {
    Add-CheckResult -Name "1. Project .venv Python" -Passed $false -Details "Missing $VenvPython"
    Write-Host "`nABORTED: Create .venv with Python 3.12 before continuing." -ForegroundColor Red
    exit 1
}

# 2. Verify Python version is 3.12
$pyVersion = (& $VenvPython -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')").Trim()
$isPy312 = $pyVersion -like "3.12.*"
Add-CheckResult -Name "2. Python 3.12 Version" -Passed $isPy312 -Details "Python $pyVersion"

# 3. Verify openpyxl declared in requirements.txt and importable
$reqDeclared = $false
if (Test-Path $RequirementsPath) {
    $reqLines = Get-Content $RequirementsPath | Where-Object { $_ -match "^\s*openpyxl\b" }
    $reqDeclared = ($reqLines.Count -eq 1)
}
$openpyxlVer = $null
try {
    $openpyxlVer = (& $VenvPython -c "import openpyxl; print(openpyxl.__version__)" 2>&1).Trim()
    $openpyxlOk = ($LASTEXITCODE -eq 0 -and $reqDeclared)
} catch {
    $openpyxlOk = $false
    $openpyxlVer = $_.Exception.Message
}
Add-CheckResult -Name "3. openpyxl Dependency" -Passed $openpyxlOk -Details "declared_in_requirements=$reqDeclared, imported_version=$openpyxlVer"

# 4. Verify embedding dependencies (report exact runtime & any App Control block)
$embProbeScript = @"
import json, sys
sys.path.insert(0, r'$ProjectRoot')
info = {'st_import': False, 'scipy_import': False, 'onnx_import': False, 'backend': None, 'dim': None, 'error': None}
try:
    import scipy
    info['scipy_import'] = True
except Exception as e:
    info['scipy_error'] = str(e)
try:
    import sentence_transformers
    info['st_import'] = True
except Exception as e:
    info['st_error'] = str(e)
try:
    import onnxruntime
    info['onnx_import'] = True
except Exception as e:
    info['onnx_error'] = str(e)
try:
    from rag.retrieval.embeddings import EmbeddingManager
    em = EmbeddingManager(model_name='all-MiniLM-L6-v2')
    vec = em.embed_text('verification probe')
    info['dim'] = len(vec)
    info['backend'] = em.backend_name
except Exception as e:
    info['error'] = str(e)
print(json.dumps(info))
"@

$embRaw = $null
try {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $embLines = & $VenvPython -c $embProbeScript 2>$null
    $ErrorActionPreference = $prevPref
    $embJson = ($embLines | Where-Object { $_ -and $_.ToString().Trim().StartsWith("{") } | Select-Object -Last 1)
    if (-not $embJson) {
        throw "No JSON telemetry returned from embedding probe."
    }
    $embInfo = $embJson | ConvertFrom-Json
    $embOk = ($embInfo.dim -eq 384 -and ($embInfo.backend -in @("sentence-transformers", "onnxruntime-minilm")))
    $embDetails = "backend=$($embInfo.backend), dim=$($embInfo.dim), st=$($embInfo.st_import), scipy=$($embInfo.scipy_import), onnx=$($embInfo.onnx_import)"
    if (-not $embOk -and $embInfo.error) { $embDetails += ", error=$($embInfo.error)" }
    Add-CheckResult -Name "4. Embedding Runtime" -Passed $embOk -Details $embDetails
} catch {
    $ErrorActionPreference = "Stop"
    Add-CheckResult -Name "4. Embedding Runtime" -Passed $false -Details "Probe failed: $($_.Exception.Message)"
}

# 5. Canonical ChromaDB directory exists
$dirExists = (Test-Path $CanonicalDir) -and (Test-Path (Join-Path $CanonicalDir "chroma.sqlite3"))
Add-CheckResult -Name "5. Canonical ChromaDB Dir" -Passed $dirExists -Details $CanonicalDir

# 6 & 7. Collection exists, 25 records, 5 source IDs, approval flags preserved
if ($dirExists) {
    $dbProbeScript = @"
import json
import chromadb
client = chromadb.PersistentClient(path=r'$CanonicalDir')
names = [c.name for c in client.list_collections()]
if '$CollectionName' not in names:
    print(json.dumps({'exists': False, 'collections': names}))
else:
    col = client.get_collection('$CollectionName')
    data = col.get(include=['metadatas', 'embeddings'])
    ids = data['ids']
    metas = data['metadatas']
    embs = data['embeddings']
    sources = sorted({m.get('source_id') for m in metas})
    all_unapproved = all(m.get('is_approved_for_rag') is False for m in metas)
    all_pending = all(m.get('validation_status') == 'Approved for RAG Integration - Pending SME Validation' for m in metas)
    dims_ok = (embs is not None and len(embs) == len(ids) and all(len(e) == 384 for e in embs))
    print(json.dumps({
        'exists': True,
        'count': len(ids),
        'sources': sources,
        'all_unapproved': all_unapproved,
        'all_pending_status': all_pending,
        'dims_ok': dims_ok
    }))
"@
    $dbRaw = & $VenvPython -c $dbProbeScript 2>$null
    $dbInfo = $dbRaw | ConvertFrom-Json
    Add-CheckResult -Name "6. Canonical Collection" -Passed ([bool]$dbInfo.exists) -Details $CollectionName

    $expectedSources = @("EU-01", "UK-01", "UK-02", "UK-03", "UK-09")
    $sourcesMatch = ($null -ne $dbInfo.sources) -and (@(Compare-Object $expectedSources $dbInfo.sources).Count -eq 0)
    $recordsOk = ([bool]$dbInfo.exists) -and ($dbInfo.count -eq 25) -and $sourcesMatch -and ([bool]$dbInfo.all_unapproved) -and ([bool]$dbInfo.all_pending_status) -and ([bool]$dbInfo.dims_ok)
    Add-CheckResult -Name "7. 25 Records & Governance" -Passed $recordsOk -Details "count=$($dbInfo.count), sources=$($dbInfo.sources -join ','), unapproved=$($dbInfo.all_unapproved), pending_status=$($dbInfo.all_pending_status)"
} else {
    Add-CheckResult -Name "6. Canonical Collection" -Passed $false -Details "Skipped: directory missing"
    Add-CheckResult -Name "7. 25 Records & Governance" -Passed $false -Details "Skipped: directory missing"
}

# 8. Uvicorn Service Readiness Probe
if (-not $SkipServiceProbe) {
    try {
        $h1 = Invoke-RestMethod -Uri "$ServiceUrl/health" -Method Get -TimeoutSec 5 -ErrorAction Stop
        $h2 = Invoke-RestMethod -Uri "$ServiceUrl/api/v1/health" -Method Get -TimeoutSec 5 -ErrorAction Stop
        $readyOk = ($h1.status -eq "ok" -and $h1.rag_pipeline_initialized -eq $true -and $h1.chromadb_status -eq "connected" -and $h2.status -eq "ok")
        Add-CheckResult -Name "8. Uvicorn Readiness" -Passed $readyOk -Details "status=$($h1.status), pipeline=$($h1.rag_pipeline_initialized), chroma=$($h1.chromadb_status)"
    } catch {
        Add-CheckResult -Name "8. Uvicorn Readiness" -Passed $false -Details "Service unreachable at $ServiceUrl ($($_.Exception.Message))"
    }
} else {
    Write-Host "[INFO] 8. Uvicorn Readiness - Skipped via -SkipServiceProbe" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "==================== VERIFICATION SUMMARY ====================" -ForegroundColor Cyan
$Checks | Format-Table -AutoSize

if ($AllPassed) {
    Write-Host "ALL CHECKS PASSED." -ForegroundColor Green
    exit 0
} else {
    Write-Host "ONE OR MORE CHECKS FAILED." -ForegroundColor Red
    exit 1
}
