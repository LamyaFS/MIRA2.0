# Starts the MIRA 2.0 laptop stack in one command:
#   Supabase (if not running) -> Edge Functions -> whisper -> llama -> assistant -> pose -> voice -> dashboard
#
#   scripts\start-mira2.cmd               (or: powershell -ExecutionPolicy Bypass -File scripts\start-mira2.ps1)
#   scripts\start-mira2.cmd -NoVoice      (no microphone, speech recognition or assistant)
#
# * Anything already listening on its port is left alone and NOT owned: stop-mira2 never touches it.
# * What this script starts is written to logs\mira2\owned.json; scripts\stop-mira2.ps1 stops only that.
# * Logs go to logs\mira2\ (git-ignored). The simulation (8779 / 5174) is never started.
# * Docker Desktop must already be running. The mobile app is started by hand (npx expo start -c).

param([switch]$NoVoice)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Logs = Join-Path $Root 'logs\mira2'
$OwnedFile = Join-Path $Logs 'owned.json'
New-Item -ItemType Directory -Force $Logs | Out-Null

$owned = @()
# Windows PowerShell 5.1 returns a JSON array as one object: unroll it.
if (Test-Path $OwnedFile) { $owned = @((Get-Content $OwnedFile -Raw | ConvertFrom-Json) | ForEach-Object { $_ }) }

function Save-Owned { ConvertTo-Json -InputObject @($script:owned) -Depth 3 | Set-Content -Encoding utf8 $OwnedFile }

function Test-Port([int]$Port) {
  [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
}

function Wait-Healthy([string]$Name, [scriptblock]$Check, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try { if (& $Check) { Write-Host ("  {0,-10} healthy" -f $Name) -ForegroundColor Green; return $true } } catch { }
    Start-Sleep -Milliseconds 700
  }
  Write-Host ("  {0,-10} NOT healthy after {1} s - see logs\mira2\{0}.log" -f $Name, $Seconds) -ForegroundColor Red
  return $false
}

function Get-Status([string]$Url, [hashtable]$Headers = @{}) {
  try { return (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri $Url -Headers $Headers).StatusCode }
  catch [System.Net.WebException] { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode } ; return 0 }
}

function Start-Owned([string]$Name, [int]$Port, [string]$File, [string[]]$ArgList, [string]$Dir, [hashtable]$Env = @{}) {
  if ($Port -and (Test-Port $Port)) {
    Write-Host ("  {0,-10} already running on {1} (not started here, will not be stopped)" -f $Name, $Port)
    return
  }
  $saved = @{}
  foreach ($k in $Env.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $Env[$k]) }
  try {
    $p = Start-Process -PassThru -WindowStyle Hidden -FilePath $File -ArgumentList $ArgList -WorkingDirectory $Dir `
      -RedirectStandardOutput (Join-Path $Logs "$Name.out.log") -RedirectStandardError (Join-Path $Logs "$Name.log")
  } finally {
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
  }
  Start-Sleep -Milliseconds 1500
  if ($p.HasExited) {
    # e.g. the port was taken by another program in the meantime: nothing of ours is running.
    Write-Host ("  {0,-10} exited at once - see logs\mira2\{0}.log" -f $Name) -ForegroundColor Red
    return
  }
  # The start time is kept so that stop-mira2 never stops a different program that reused the PID.
  $script:owned = @($script:owned | Where-Object { $_.name -ne $Name }) +
    @([pscustomobject]@{ name = $Name; pid = $p.Id; port = $Port; started = $p.StartTime.ToString('o') })
  Save-Owned
  Write-Host ("  {0,-10} started (pid {1})" -f $Name, $p.Id)
}

$Agent = @{ 'X-MIRA-Agent' = '1' }
$Ai = Join-Path $Root 'models\assistant'
$VoicePy = Join-Path $Root 'voice-service\.venv\Scripts\python.exe'
$PosePy = Join-Path $Root 'pose-service\.venv\Scripts\python.exe'
if (-not (Test-Path $PosePy)) { $PosePy = (Get-Command py).Source; $PoseArgs = @('-3.12') } else { $PoseArgs = @() }

Write-Host 'MIRA 2.0 - starting'

# 1. Supabase (Docker). `supabase start` returns when the stack is up.
if ((Get-Status 'http://127.0.0.1:55321/auth/v1/health') -eq 200) {
  Write-Host '  supabase   already running (not started here, will not be stopped)'
} else {
  Write-Host '  supabase   starting (Docker Desktop must be running)...'
  & cmd.exe /c "cd /d `"$Root`" && npx supabase start > `"$Logs\supabase.log`" 2>&1"
  if ($LASTEXITCODE -ne 0) { throw 'supabase start failed - see logs\mira2\supabase.log' }
  $owned = @($owned | Where-Object { $_.name -ne 'supabase' }) + @([pscustomobject]@{ name = 'supabase'; pid = 0; port = 55321 })
  Save-Owned
}
Wait-Healthy 'supabase' { (Get-Status 'http://127.0.0.1:55321/auth/v1/health') -eq 200 } 60 | Out-Null

# 2. Edge Functions. Running = the functions URL answers with anything but 502/503.
$fn = Get-Status 'http://127.0.0.1:55321/functions/v1/kiosk-session'
if ($fn -ne 0 -and $fn -ne 502 -and $fn -ne 503) {
  Write-Host '  functions  already running (not started here, will not be stopped)'
} else {
  Start-Owned 'functions' 0 'cmd.exe' @('/c', 'npx supabase functions serve --env-file supabase\functions\.env') $Root
  Wait-Healthy 'functions' { $s = Get-Status 'http://127.0.0.1:55321/functions/v1/kiosk-session'; $s -ne 0 -and $s -ne 502 -and $s -ne 503 } 90 | Out-Null
}

# 3-5. Voice models and assistant (same models as the robot; see docs\mira2\voice-assistant.md).
if (-not $NoVoice) {
  if (-not (Test-Path "$Ai\models\qwen2.5-0.5b-instruct-q4_k_m.gguf")) { throw 'voice models missing: run scripts\setup-voice.ps1 (or use -NoVoice)' }
  if (-not (Test-Path (Join-Path $Root 'voice-service\config.ini'))) { throw 'voice-service\config.ini missing: copy config.example.ini (see INSTALL.md)' }
  if (-not (Test-Path (Join-Path $Root 'assistant-service\config.ini'))) { throw 'assistant-service\config.ini missing: copy config.example.ini (see INSTALL.md)' }
  # whisper.cpp on the CPU (8 threads) keeps the GPU for the pose model.
  Start-Owned 'whisper' 8770 "$Ai\whisper.cpp\Release\whisper-server.exe" @('-m', "`"$Ai\models\ggml-small.en-q5_1.bin`"", '--host', '127.0.0.1', '--port', '8770', '-l', 'en', '-t', '8') $Root
  Wait-Healthy 'whisper' { (Get-Status 'http://127.0.0.1:8770/') -eq 200 } 60 | Out-Null
  # Opt-in Arabic speech: a second whisper-server with the multilingual model, only if it is installed.
  if (Test-Path "$Ai\models\ggml-small-q5_1.bin") {
    Start-Owned 'whisper-ar' 8771 "$Ai\whisper.cpp\Release\whisper-server.exe" @('-m', "`"$Ai\models\ggml-small-q5_1.bin`"", '--host', '127.0.0.1', '--port', '8771', '-l', 'ar', '-t', '8') $Root
    Wait-Healthy 'whisper-ar' { (Get-Status 'http://127.0.0.1:8771/') -eq 200 } 60 | Out-Null
  }
  # Same flags as the robot (jetson start.sh): all layers on the GPU, 1024 context, one slot.
  Start-Owned 'llama' 8769 "$Ai\llama.cpp\llama-server.exe" @('-m', "`"$Ai\models\qwen2.5-0.5b-instruct-q4_k_m.gguf`"", '--host', '127.0.0.1', '--port', '8769', '-ngl', '99', '-c', '1024', '--parallel', '1') $Root
  Wait-Healthy 'llama' { (Get-Status 'http://127.0.0.1:8769/health') -eq 200 } 60 | Out-Null
  Start-Owned 'assistant' 8768 $VoicePy @('-m', 'mira_assistant', 'serve', '--config', 'config.ini') (Join-Path $Root 'assistant-service')
  Wait-Healthy 'assistant' { (Get-Status 'http://127.0.0.1:8768/v1/health' $Agent) -eq 200 } 20 | Out-Null
}

# 6. Pose service (camera + AI). Also checked by its health URL, so a restart elsewhere is not doubled.
if ((Get-Status 'http://127.0.0.1:8766/v1/health' $Agent) -eq 200) {
  Write-Host '  pose       already running (not started here, will not be stopped)'
} else {
  Start-Owned 'pose' 8766 $PosePy ($PoseArgs + @('-m', 'pose_service', 'serve', '--config', 'config.ini')) (Join-Path $Root 'pose-service')
}
Wait-Healthy 'pose' { (Get-Status 'http://127.0.0.1:8766/v1/health' $Agent) -eq 200 } 120 | Out-Null

# 7. Voice service (microphone).
if (-not $NoVoice) {
  Start-Owned 'voice' 8767 $VoicePy @('-m', 'mira_voice', 'serve', '--config', 'config.ini') (Join-Path $Root 'voice-service')
  Wait-Healthy 'voice' { (Get-Status 'http://127.0.0.1:8767/v1/health' $Agent) -eq 200 } 30 | Out-Null
}

# 8. Dashboard. Voice and assistant are switched on for this process only (kiosk\.env is not changed).
$dashEnv = @{}
if (-not $NoVoice) { $dashEnv = @{ VITE_MIRA_VOICE_ENABLED = 'true'; VITE_MIRA_ASSISTANT_ENABLED = 'true' } }
Start-Owned 'dashboard' 5173 'cmd.exe' @('/c', 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort') (Join-Path $Root 'kiosk') $dashEnv
Wait-Healthy 'dashboard' { (Get-Status 'http://127.0.0.1:5173/') -eq 200 } 60 | Out-Null

Write-Host ''
Write-Host 'Open the dashboard:  http://127.0.0.1:5173   (not localhost)'
Write-Host 'Supabase Studio:     http://127.0.0.1:55323'
if (-not $NoVoice) { Write-Host 'Voice: say "MIRA, ..." - the mic / voice / language buttons are bottom left.' }
Write-Host 'Mobile app (by hand): cd mobile; npx expo start -c'
Write-Host 'Stop what this started: scripts\stop-mira2.cmd'
