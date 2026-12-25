Add-Type -AssemblyName System.Windows.Forms
$csPath = Join-Path $PSScriptRoot "scanner-hook.cs"
Add-Type -Path $csPath -ReferencedAssemblies "System.Windows.Forms"
Write-Output "MIX POINT Background Scanner Hook Active"
[GlobalScannerHook]::Start()
[System.Windows.Forms.Application]::Run()
