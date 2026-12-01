#Requires -Version 5.1
<#
  ocs-ai-bank installer (Windows)

  - creates config.json from config.example.json if missing
  - starts the bank + watchdog now
  - registers a logon scheduled task and a Startup-folder launcher so it
    comes back after reboot (this is what most people get wrong)

  Usage:
    powershell -ExecutionPolicy Bypass -File install.ps1
#>

param(
  [string]$TaskName = 'OCS-AI-Bank-Logon',
  [int]$Port = 18321
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

function Write-Step($msg) { Write-Host "[install] $msg" -ForegroundColor Cyan }

# --- node -------------------------------------------------------------------
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js not found in PATH. Install Node 18+ first: https://nodejs.org/' }
$ver = (& node -v).TrimStart('v')
Write-Step "node $ver ($node)"

# --- config -----------------------------------------------------------------
$cfgPath = Join-Path $root 'config.json'
if (-not (Test-Path $cfgPath)) {
  Copy-Item (Join-Path $root 'config.example.json') $cfgPath
  Write-Step 'created config.json from config.example.json'
  Write-Step 'EDIT config.json: set baseURL / model / apiKeyEnv, then export the API key env var.'
} else {
  Write-Step 'config.json already exists'
}

# --- launcher (ASCII + CRLF: VBScript chokes on UTF-8 BOM) ------------------
$tpl = 'sh.Run """<NODE>"" ""<SCRIPT>""", 0, False'
$lines = @(
  "' ocs-ai-bank launcher",
  'Set sh = CreateObject("WScript.Shell")',
  ($tpl.Replace('<NODE>', $node).Replace('<SCRIPT>', (Join-Path $root 'server.mjs'))),
  'WScript.Sleep 2000',
  ($tpl.Replace('<NODE>', $node).Replace('<SCRIPT>', (Join-Path $root 'watch.mjs')))
)
$vbs = Join-Path $root 'boot.vbs'
[System.IO.File]::WriteAllText($vbs, ($lines -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)
Write-Step "wrote $vbs"

# --- start now --------------------------------------------------------------
Start-Process -FilePath $node -ArgumentList "`"$(Join-Path $root 'server.mjs')`"" -WindowStyle Hidden
Start-Sleep -Seconds 2
Start-Process -FilePath $node -ArgumentList "`"$(Join-Path $root 'watch.mjs')`"" -WindowStyle Hidden
Start-Sleep -Seconds 2

try {
  $health = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 5
  Write-Step "bank is up: $($health.Content)"
} catch {
  Write-Warning "bank did not answer on port $Port. Check logs\ and config.json."
}

# --- autostart: startup folder + scheduled task -----------------------------
$startupDir = [Environment]::GetFolderPath('Startup')
Copy-Item $vbs (Join-Path $startupDir 'OCS-AI-Bank.vbs') -Force
Write-Step "startup launcher: $(Join-Path $startupDir 'OCS-AI-Bank.vbs')"

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
  -Description 'ocs-ai-bank: start local AI question bank after logon' -Force | Out-Null
Write-Step "scheduled task: $TaskName (at logon)"

# --- wire it into OCS -------------------------------------------------------
& node (Join-Path $root 'apply-config.mjs') --port $Port
Write-Step 'restart OCS Desktop once, then open any course page.'

Write-Host ''
Write-Host 'Next steps:' -ForegroundColor Green
Write-Host "  1. put your model key in the environment, e.g.  setx DEEPSEEK_API_KEY sk-..."
Write-Host '  2. restart OCS Desktop'
Write-Host '  3. the question-bank panel should show "AI 题库 (ocs-ai-bank)"'
Write-Host "  4. health: http://127.0.0.1:$Port/health"