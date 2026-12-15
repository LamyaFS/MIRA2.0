# Stops ONLY what scripts\start-mira2.ps1 started (listed in logs\mira2\owned.json).
# Services that were already running when it started are never touched, and neither is the simulation.
#
#   scripts\stop-mira2.cmd                 (Supabase is left running: it holds the database)
#   scripts\stop-mira2.cmd -Supabase       (also `supabase stop`, if start-mira2 started it; data is kept)

param([switch]$Supabase)

$Root = Split-Path -Parent $PSScriptRoot
$OwnedFile = Join-Path $Root 'logs\mira2\owned.json'
if (-not (Test-Path $OwnedFile)) { Write-Host 'Nothing to stop (no logs\mira2\owned.json).'; exit 0 }
# Windows PowerShell 5.1 returns a JSON array as one object: unroll it.
$owned = @((Get-Content $OwnedFile -Raw | ConvertFrom-Json) | ForEach-Object { $_ })
$left = @()

# Reverse start order: dashboard first, Supabase last.
[array]::Reverse($owned)
foreach ($o in $owned) {
  if ($o.name -eq 'supabase') {
    if ($Supabase) {
      Write-Host '  supabase   stopping (data is kept)'
      & cmd.exe /c "cd /d `"$Root`" && npx supabase stop"
    } else {
      Write-Host '  supabase   left running (use -Supabase to stop it)'
      $left += $o
    }
    continue
  }
  $p = Get-Process -Id $o.pid -ErrorAction SilentlyContinue
  if (-not $p) { Write-Host ("  {0,-10} already stopped" -f $o.name); continue }
  # The PID must still be the process start-mira2 started (Windows reuses PIDs).
  if (-not $o.started -or [math]::Abs(($p.StartTime - [datetime]$o.started).TotalSeconds) -gt 2) {
    Write-Host ("  {0,-10} pid {1} is another program now - not stopped" -f $o.name, $o.pid); continue
  }
  # /T also ends the child processes (npm -> node, npx -> supabase CLI).
  & taskkill.exe /PID ([int]$o.pid) /T /F | Out-Null
  Write-Host ("  {0,-10} stopped (pid {1})" -f $o.name, $o.pid)
}

if ($left.Count -gt 0) { ConvertTo-Json -InputObject @($left) -Depth 3 | Set-Content -Encoding utf8 $OwnedFile }
else { Remove-Item -Force $OwnedFile }
