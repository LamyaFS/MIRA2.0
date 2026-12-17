# Builds the MIRA 2.0 submission package (Windows).
#
#   powershell -ExecutionPolicy Bypass -File scripts\package-submission.ps1 [-Out C:\Projects\MIRA2-submission]
#
# Produces, in -Out:
#   MIRA2-source.zip   committed source only (git archive of HEAD): no .env, config.ini,
#                      seed.env, models, recordings, logs, node_modules or virtual envs
#                      (all git-ignored, so they cannot be included by accident)
#   MIRA2-models.zip   the model checkpoints the pose service needs (pinned by SHA-256
#                      in pose-service\config.windows.example.ini)
#   SHA256SUMS.txt     hashes of both archives
#   README-SUBMISSION.md
#
# Not packaged on purpose:
#   * voice/assistant models and binaries (Qwen2.5, whisper.cpp, llama.cpp, Vosk): third-party,
#     downloaded and SHA-256 checked by scripts\setup-voice.ps1;
#   * models\scoring (old KIMORE scorers, switched off) and MIRA15 runs\all_seed* (not in the
#     deployed 8-model ensemble);
#   * KIMORE data, recordings, face templates, logs, any credential or secret.

param([string]$Out = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'MIRA2-submission'))

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'   # bsdtar: writes .zip with -a

if (git -C $Root status --porcelain --untracked-files=no) { throw 'Commit your changes first: the source archive is built from HEAD.' }
New-Item -ItemType Directory -Force $Out | Out-Null
$Head = (git -C $Root rev-parse --short HEAD).Trim()

# 1. Source (HEAD only).
$Src = Join-Path $Out 'MIRA2-source.zip'
Remove-Item -Force -ErrorAction SilentlyContinue $Src
git -C $Root archive --format=zip --prefix=MIRA2/ -o $Src HEAD
Write-Host "source  $Src ($Head)"

# 2. Models (only what the pose service loads).
$Stage = Join-Path $Out '_stage'
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Stage
$M = Join-Path $Stage 'MIRA2\models'
New-Item -ItemType Directory -Force $M | Out-Null
$Models = Join-Path $Root 'models'
Copy-Item (Join-Path $Models 'kivo_stgcn_classifier_yolo12.pt'), (Join-Path $Models 'yolo11s-pose.pt') $M
Copy-Item -Recurse (Join-Path $Models 'face') $M
# MIRA15 release: code + the 8 ensemble runs (ms_fold0-4, ms_all_seed145-147).
robocopy (Join-Path $Models 'MIRA15') (Join-Path $M 'MIRA15') /E /NFL /NDL /NJH /NJS /NP `
  /XD __pycache__ .git all_seed145 all_seed146 all_seed147 /XF *.pyc yolo11n-pose.pt yolo11s-pose.pt | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy MIRA15 failed ($LASTEXITCODE)" }
# MotionBERT-Lite (EXPERIMENTAL webcam mode): pinned code (Apache-2.0, LICENSE kept) + checkpoint.
robocopy (Join-Path $Models 'motionbert') (Join-Path $M 'motionbert') /E /NFL /NDL /NJH /NJS /NP /XD .git __pycache__ /XF *.pyc | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy motionbert failed ($LASTEXITCODE)" }
$global:LASTEXITCODE = 0

# Every pinned checkpoint must be present and match its config hash.
$ini = Get-Content (Join-Path $Root 'pose-service\config.windows.example.ini')
$pins = $ini | Where-Object { $_ -match '^\s+([0-9a-f]{64})\s+(runs/\S+)$' } | ForEach-Object {
  $null = $_ -match '^\s+([0-9a-f]{64})\s+(runs/\S+)$'; @{ Sha = $Matches[1]; Rel = $Matches[2] } }
foreach ($p in $pins) {
  $f = Join-Path $M ('MIRA15\MIRA15\' + $p.Rel.Replace('/', '\'))
  if (-not (Test-Path $f) -or (Get-FileHash -Algorithm SHA256 $f).Hash.ToLower() -ne $p.Sha) { throw "MIRA15 pin mismatch: $($p.Rel)" }
}
Write-Host "models  $($pins.Count) MIRA15 checkpoints verified against the config pins"

# Licence notices and per-file checksums travel with the checkpoints.
Copy-Item (Join-Path $Root 'docs\mira2\third-party-models.md') (Join-Path $M 'THIRD_PARTY_NOTICES.md')
Push-Location (Join-Path $Stage 'MIRA2')
$sums = Get-ChildItem -Recurse -File models | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object FullName | ForEach-Object {
  $rel = (Resolve-Path -Relative $_.FullName).TrimStart('.', '\').Replace('\', '/')
  '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLower(), $rel }
Pop-Location
[IO.File]::WriteAllLines((Join-Path $M 'SHA256SUMS.txt'), [string[]]$sums)
[IO.File]::WriteAllLines((Join-Path $Root 'docs\mira2\model-checksums.txt'), [string[]]$sums)
Write-Host "models  $($sums.Count) files listed in models\SHA256SUMS.txt (copy: docs\mira2\model-checksums.txt)"

$Mod = Join-Path $Out 'MIRA2-models.zip'
Remove-Item -Force -ErrorAction SilentlyContinue $Mod
Push-Location $Stage
& $Tar -a -c -f $Mod MIRA2
Pop-Location
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
Remove-Item -Recurse -Force $Stage
Write-Host "models  $Mod"

# 3. Hashes and the package README.
Copy-Item (Join-Path $Root 'docs\mira2\submission-package.md') (Join-Path $Out 'README-SUBMISSION.md')
Get-ChildItem $Out -Filter *.zip | ForEach-Object {
  '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLower(), $_.Name
} | Out-File -Encoding ascii (Join-Path $Out 'SHA256SUMS.txt')
Get-ChildItem $Out | Format-Table Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } } -AutoSize
