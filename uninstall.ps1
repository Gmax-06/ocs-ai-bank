#Requires -Version 5.1
<#
  Removes the autostart entries created by install.ps1 and stops the bank.
  Your OCS config.json stays patched; use --restore to also roll it back.

  Usage:
    powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-Restore]
#>

param(
  [string]$TaskName = 'OCS-AI-Bank-Logon',
  [switch]$Restore
)

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot

function Write-Step($msg) { Write-Host "[uninstall] $msg" -ForegroundColor Cyan }

# stop our node processes
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
  if ($_.CommandLine -and $_.CommandLine -like "*$root*") {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Step "stopped pid $($_.ProcessId)"
  }
}

# startup folder
$startupVbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'OCS-AI-Bank.vbs'
if (Test-Path $startupVbs) { Remove-Item $startupVbs -Force; Write-Step "removed $startupVbs" }

# scheduled task
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false; Write-Step "removed task $TaskName" }

if ($Restore) {
  $ocsDir = Join-Path $env:APPDATA 'OCS Desktop'
  $bak = Get-ChildItem $ocsDir -Filter 'config.json.bak-*' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($bak) {
    Copy-Item $bak.FullName (Join-Path $ocsDir 'config.json') -Force
    Write-Step "restored OCS config from $($bak.Name)"
  } else {
    Write-Step 'no backup found, OCS config left as is'
  }
}

Write-Step 'done. The bank can still be started manually: npm start'