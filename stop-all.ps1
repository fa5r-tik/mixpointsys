# ======================================================
# MIX POINT - Verified Graceful & Reliable Service Stopper
# Targets ONLY processes and ports verified to belong to MIX POINT.
# Never terminates unrelated applications or browser windows.
# ======================================================

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host "======================================================" -ForegroundColor Red
Write-Host " MIX POINT - Stopping ALL Services and Freeing Ports" -ForegroundColor Red
Write-Host "======================================================" -ForegroundColor Red
Write-Host ""

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$whatsappDir = Join-Path $scriptDir "whatsapp-service"

$report = [ordered]@{
    WhatsAppService = "Not running"
    WhatsAppBrowser = "Not running"
    PosServer       = "Not running"
    ScannerHook     = "Not running"
    KioskBrowser    = "Not running"
    MasterConsole   = "Not running"
    Port3000        = "Free"
    Port4000        = "Free"
}

# ------------------------------------------------------
# 1. Graceful WhatsApp Client Shutdown via HTTP
# ------------------------------------------------------
Write-Host "[1/6] Attempting graceful WhatsApp shutdown..." -ForegroundColor Yellow
$waPortListening = Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue
if ($waPortListening) {
    try {
        $null = Invoke-RestMethod -Uri "http://localhost:4000/api/shutdown" -Method Post -TimeoutSec 4 -ErrorAction Stop
        Write-Host "   - Sent shutdown command to WhatsApp service (client.destroy initiated)." -ForegroundColor Cyan
        Start-Sleep -Seconds 2
        $report.WhatsAppService = "Gracefully stopped"
    } catch {
        Write-Host "   - HTTP shutdown endpoint not responding or offline, will check processes directly." -ForegroundColor DarkGray
    }
} else {
    Write-Host "   OK: WhatsApp port 4000 is not currently listening." -ForegroundColor DarkGray
}

# ------------------------------------------------------
# 2. Stop WhatsApp Browser Processes (Puppeteer / Edge / Chrome)
# ------------------------------------------------------
Write-Host ""
Write-Host "[2/6] Closing WhatsApp Puppeteer browser processes..." -ForegroundColor Yellow
$waBrowsers = Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -in @("msedge.exe", "chrome.exe", "chromium.exe")) -and (
        $_.CommandLine -like "*whatsapp-service\.wwebjs_auth*" -or
        $_.CommandLine -like "*\.wwebjs_auth\session*"
    )
}

if ($waBrowsers) {
    $waBrowserCount = 0
    foreach ($b in $waBrowsers) {
        $p = Get-Process -Id $b.ProcessId -ErrorAction SilentlyContinue
        if ($p) {
            Write-Host "   - Stopping WhatsApp Browser ($($b.Name) PID $($b.ProcessId))..." -ForegroundColor Cyan
            Stop-Process -Id $b.ProcessId -Force -ErrorAction SilentlyContinue
            $waBrowserCount++
        }
    }
    $report.WhatsAppBrowser = "Stopped ($waBrowserCount process(es))"
    Write-Host "   OK: Closed $waBrowserCount WhatsApp browser process(es)." -ForegroundColor Green
} else {
    Write-Host "   OK: No active WhatsApp browser processes found." -ForegroundColor DarkGray
}

# ------------------------------------------------------
# 3. Stop MIX POINT Node.js Processes (POS Server & WhatsApp Service)
# ------------------------------------------------------
Write-Host ""
Write-Host "[3/6] Stopping MIX POINT Node.js services..." -ForegroundColor Yellow
$nodeProcs = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq "node.exe" -and (
        $_.CommandLine -like "*mix point*" -or
        $_.CommandLine -like "*whatsapp-service*" -or
        $_.CommandLine -like "*launcher.js*"
    )
}

if ($nodeProcs) {
    $stoppedNodeCount = 0
    foreach ($p in $nodeProcs) {
        if ($p.ProcessId -ne $PID) {
            Write-Host "   - Stopping Node.js PID $($p.ProcessId)..." -ForegroundColor Cyan
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
            $stoppedNodeCount++
        }
    }
    $report.PosServer = "Stopped"
    if ($report.WhatsAppService -eq "Not running") {
        $report.WhatsAppService = "Stopped"
    }
    Write-Host "   OK: Terminated $stoppedNodeCount MIX POINT Node.js process(es)." -ForegroundColor Green
} else {
    Write-Host "   OK: No active MIX POINT Node.js processes found." -ForegroundColor DarkGray
}

# ------------------------------------------------------
# 4. Stop Barcode Scanner Hook & Console Windows
# ------------------------------------------------------
Write-Host ""
Write-Host "[4/6] Stopping Barcode Scanner Hook & Console..." -ForegroundColor Yellow
$scannerProcs = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq "powershell.exe" -and 
    $_.CommandLine -like "*scanner-hook*" -and 
    $_.ProcessId -ne $PID
}
if ($scannerProcs) {
    foreach ($p in $scannerProcs) {
        Write-Host "   - Stopping Scanner Hook PID $($p.ProcessId)..." -ForegroundColor Cyan
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $report.ScannerHook = "Stopped"
}

# Close Master Console cmd.exe if running start-all.bat
$cmdProcs = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq "cmd.exe" -and 
    $_.CommandLine -like "*start-all.bat*" -and 
    $_.CommandLine -notlike "*stop-all*" -and 
    $_.ProcessId -ne $PID
}
if ($cmdProcs) {
    foreach ($p in $cmdProcs) {
        Write-Host "   - Closing Master Console PID $($p.ProcessId)..." -ForegroundColor Cyan
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $report.MasterConsole = "Closed"
}

# ------------------------------------------------------
# 5. Close POS Kiosk Browser Windows (Edge/Chrome/Brave)
# ------------------------------------------------------
Write-Host ""
Write-Host "[5/6] Closing POS Kiosk Browser windows..." -ForegroundColor Yellow
$kioskProcs = Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -in @("msedge.exe", "chrome.exe", "brave.exe")) -and (
        $_.CommandLine -like "*EdgePOSProfile*" -or 
        $_.CommandLine -like "*ChromePOSProfile*" -or 
        $_.CommandLine -like "*BravePOSProfile*" -or 
        $_.CommandLine -like "*kiosk*localhost:3000*"
    )
}
if ($kioskProcs) {
    $kioskCount = 0
    foreach ($p in $kioskProcs) {
        Write-Host "   - Closing POS Browser ($($p.Name) PID $($p.ProcessId))..." -ForegroundColor Cyan
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        $kioskCount++
    }
    $report.KioskBrowser = "Closed ($kioskCount process(es))"
} else {
    Write-Host "   OK: No POS Kiosk browser windows found." -ForegroundColor DarkGray
}

# ------------------------------------------------------
# 6. Verify and Free Ports 3000 and 4000 (With Verified Ownership)
# ------------------------------------------------------
Write-Host ""
Write-Host "[6/6] Verifying Ports 3000 and 4000 are freed..." -ForegroundColor Yellow
$allFree = $true

foreach ($port in @(3000, 4000)) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($conns) {
        foreach ($conn in $conns) {
            $owningPid = $conn.OwningProcess
            if ($owningPid -and $owningPid -ne 0) {
                # Look up process to verify ownership before stopping
                $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $owningPid" -ErrorAction SilentlyContinue
                if ($proc) {
                    $isMixPoint = ($proc.CommandLine -like "*mix point*" -or 
                                   $proc.CommandLine -like "*whatsapp*" -or 
                                   $proc.CommandLine -like "*server.js*" -or 
                                   $proc.CommandLine -like "*launcher.js*")
                    if ($isMixPoint) {
                        Write-Host "   - Freeing Port ${port} - Terminating remaining MIX POINT process ($($proc.Name) PID $owningPid)..." -ForegroundColor Yellow
                        Stop-Process -Id $owningPid -Force -ErrorAction SilentlyContinue
                    } else {
                        Write-Host "   [WARNING] Port ${port} is listening by an UNRELATED process: $($proc.Name) (PID: $owningPid)." -ForegroundColor Red
                        Write-Host "     CommandLine: $($proc.CommandLine)" -ForegroundColor Red
                        Write-Host "     This process will NOT be terminated as it does not belong to MIX POINT." -ForegroundColor Red
                        $allFree = $false
                        if ($port -eq 3000) { $report.Port3000 = "Occupied by unrelated PID $owningPid" }
                        if ($port -eq 4000) { $report.Port4000 = "Occupied by unrelated PID $owningPid" }
                    }
                }
            }
        }
    } else {
        Write-Host "   OK: Port ${port} is free." -ForegroundColor Green
    }
}

# Clean lock files if any
$launcherLock = Join-Path $scriptDir "data\mixpoint-launcher.lock"
if (Test-Path $launcherLock) {
    Remove-Item $launcherLock -Force -ErrorAction SilentlyContinue
}
$waLock = Join-Path $whatsappDir ".wwebjs_auth\service.lock"
if (Test-Path $waLock) {
    Remove-Item $waLock -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "======================================================" -ForegroundColor $(if ($allFree) { "Green" } else { "Yellow" })
Write-Host " MIX POINT Shutdown Summary:" -ForegroundColor $(if ($allFree) { "Green" } else { "Yellow" })
Write-Host "======================================================" -ForegroundColor $(if ($allFree) { "Green" } else { "Yellow" })
foreach ($key in $report.Keys) {
    Write-Host "  - $($key.PadRight(18)): $($report[$key])" -ForegroundColor Cyan
}
Write-Host "======================================================" -ForegroundColor $(if ($allFree) { "Green" } else { "Yellow" })

if ($allFree) {
    Write-Host "  SUCCESS: All MIX POINT Services Stopped Cleanly!" -ForegroundColor Green
    exit 0
} else {
    Write-Host "  WARNING: Completed with warnings (unrelated processes on required ports)." -ForegroundColor Yellow
    exit 1
}
