<#
.SYNOPSIS
    Operational Health Verification Script for ABC Shield FinRegTech ShipYard.
.DESCRIPTION
    Probes all three architectural services:
    - AI/RAG Microservice (port 8001)
    - Main Backend Gateway (port 8000)
    - Builder Frontend (port 5173)
    Validates dynamic health status, pipeline readiness, and vector database connectivity.
.EXAMPLE
    .\scripts\verify_services.ps1
#>

param(
    [string]$RagUrl = "http://127.0.0.1:8001",
    [string]$BackendUrl = "http://127.0.0.1:8000",
    [string]$FrontendUrl = "http://127.0.0.1:5173",
    [int]$TimeoutSeconds = 5
)

$ErrorActionPreference = "Continue"

Write-Host "========================================================" -ForegroundColor Cyan
Write-Host " ABC Shield FinRegTech ShipYard - Service Health Probe" -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan
Write-Host "Timestamp: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Write-Host ""

$results = @()
$allHealthy = $true

# ---------------------------------------------------------------------------
# 1. Probe AI/RAG Microservice (Port 8001)
# ---------------------------------------------------------------------------
Write-Host "[1/3] Checking AI/RAG Microservice ($RagUrl)..." -NoNewline
try {
    $ragHealth = Invoke-RestMethod -Uri "$RagUrl/health" -Method Get -TimeoutSec $TimeoutSeconds -ErrorAction Stop
    $ragPipelineInit = $ragHealth.rag_pipeline_initialized
    $chromaStatus = $ragHealth.chromadb_status
    $overallStatus = $ragHealth.status

    if ($overallStatus -eq "ok" -and $ragPipelineInit -eq $true -and $chromaStatus -eq "connected") {
        Write-Host " [HEALTHY]" -ForegroundColor Green
        $results += [PSCustomObject]@{
            Service = "AI/RAG Service (8001)"
            Port = 8001
            Status = "HEALTHY"
            Details = "status=ok, pipeline=ready, chroma=connected"
        }
    } else {
        Write-Host " [DEGRADED]" -ForegroundColor Yellow
        $allHealthy = $false
        $results += [PSCustomObject]@{
            Service = "AI/RAG Service (8001)"
            Port = 8001
            Status = "DEGRADED"
            Details = "status=$overallStatus, pipeline=$ragPipelineInit, chroma=$chromaStatus"
        }
    }
} catch {
    Write-Host " [OFFLINE]" -ForegroundColor Red
    $allHealthy = $false
    $results += [PSCustomObject]@{
        Service = "AI/RAG Service (8001)"
        Port = 8001
        Status = "OFFLINE"
        Details = $_.Exception.Message
    }
}

# ---------------------------------------------------------------------------
# 2. Probe Main Backend Gateway (Port 8000)
# ---------------------------------------------------------------------------
Write-Host "[2/3] Checking Main Backend Gateway ($BackendUrl)..." -NoNewline
try {
    $backendHealth = Invoke-RestMethod -Uri "$BackendUrl/api/v1/rag/health" -Method Get -TimeoutSec $TimeoutSeconds -ErrorAction Stop
    $backendStatus = $backendHealth.status
    $ragBridgeStatus = if ($backendHealth.rag_microservice) { $backendHealth.rag_microservice.status } else { $backendStatus }

    if ($backendStatus -eq "healthy" -and $ragBridgeStatus -eq "connected") {
        Write-Host " [HEALTHY]" -ForegroundColor Green
        $results += [PSCustomObject]@{
            Service = "Main Backend (8000)"
            Port = 8000
            Status = "HEALTHY"
            Details = "gateway=healthy, rag_bridge=connected"
        }
    } else {
        Write-Host " [DEGRADED]" -ForegroundColor Yellow
        $allHealthy = $false
        $results += [PSCustomObject]@{
            Service = "Main Backend (8000)"
            Port = 8000
            Status = "DEGRADED"
            Details = "gateway=$backendStatus, rag_bridge=$ragBridgeStatus"
        }
    }
} catch {
    Write-Host " [OFFLINE/UNREACHABLE]" -ForegroundColor Red
    $allHealthy = $false
    $results += [PSCustomObject]@{
        Service = "Main Backend (8000)"
        Port = 8000
        Status = "OFFLINE"
        Details = $_.Exception.Message
    }
}

# ---------------------------------------------------------------------------
# 3. Probe Builder Frontend (Port 5173)
# ---------------------------------------------------------------------------
Write-Host "[3/3] Checking Builder Frontend ($FrontendUrl)..." -NoNewline
try {
    $feResponse = Invoke-WebRequest -Uri $FrontendUrl -Method Get -TimeoutSec $TimeoutSeconds -UseBasicParsing -ErrorAction Stop
    if ($feResponse.StatusCode -eq 200) {
        Write-Host " [LISTENING]" -ForegroundColor Green
        $results += [PSCustomObject]@{
            Service = "Builder Frontend (5173)"
            Port = 5173
            Status = "LISTENING"
            Details = "HTTP 200 OK"
        }
    } else {
        Write-Host " [STATUS $($feResponse.StatusCode)]" -ForegroundColor Yellow
        $results += [PSCustomObject]@{
            Service = "Builder Frontend (5173)"
            Port = 5173
            Status = "WARNING"
            Details = "HTTP $($feResponse.StatusCode)"
        }
    }
} catch {
    Write-Host " [OFFLINE]" -ForegroundColor Yellow
    $results += [PSCustomObject]@{
        Service = "Builder Frontend (5173)"
        Port = 5173
        Status = "OFFLINE"
        Details = "Frontend not running or dist not served"
    }
}

Write-Host ""
Write-Host "================== SERVICE STATUS SUMMARY ==================" -ForegroundColor Cyan
$results | Format-Table -AutoSize

if ($allHealthy) {
    Write-Host "SUCCESS: All core backend and RAG services are operational." -ForegroundColor Green
    exit 0
} else {
    Write-Host "ACTION REQUIRED: One or more services are degraded or offline." -ForegroundColor Red
    Write-Host "To start services:"
    Write-Host "  RAG (8001): cd 'D:\FInregTech Shipyard\abc-shield-ai'; .\.venv\Scripts\python.exe -m api.main"
    Write-Host "  Backend (8000): cd 'D:\vishal-backend'; D:\FInregTech Shipyard\.venv\Scripts\python.exe -m uvicorn app.main:app --port 8000"
    Write-Host "  Frontend (5173): cd 'C:\Users\askla\Downloads\Fin Proj (2)\Fin Proj'; npm run dev"
    exit 1
}
