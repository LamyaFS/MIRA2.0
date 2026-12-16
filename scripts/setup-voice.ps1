# MIRA 2.0 voice/assistant setup for a Windows laptop.
#
# Downloads the SAME models the original MIRA uses on the Jetson
# (jetson/start.sh): Qwen2.5-0.5B-Instruct Q4_K_M, whisper.cpp
# ggml-small.en-q5_1 and Vosk small-en-us 0.15. It also downloads prebuilt
# Windows binaries of llama.cpp (same tag as the robot, b4600) and
# whisper.cpp (v1.7.6, the nearest release with Windows binaries).
# Every file is pinned by SHA-256. Everything goes under models/, which
# is git-ignored. Run again at any time: files already verified are skipped.
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup-voice.ps1

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Models = Join-Path $Root 'models'
$Ai = Join-Path $Models 'assistant'
$Dl = Join-Path $Ai 'dl'
New-Item -ItemType Directory -Force $Dl, (Join-Path $Ai 'models') | Out-Null

$Files = @(
  @{ Url = 'https://github.com/ggerganov/llama.cpp/releases/download/b4600/llama-b4600-bin-win-vulkan-x64.zip'
     Out = "$Dl\llama-b4600-bin-win-vulkan-x64.zip"
     Sha = '2147fee4546c39f93e64e36f4c257ddf2f4852c61e7b9b413fc49f032d8f2978'; Unzip = "$Ai\llama.cpp" },
  @{ Url = 'https://github.com/ggerganov/whisper.cpp/releases/download/v1.7.6/whisper-blas-bin-x64.zip'
     Out = "$Dl\whisper-blas-bin-x64.zip"
     Sha = 'adde1afb6e915ae522fffeef117ca178e2561d39487c164f1a7c3899d41b4a1d'; Unzip = "$Ai\whisper.cpp" },
  @{ Url = 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip'
     Out = "$Dl\vosk-model-small-en-us-0.15.zip"
     Sha = '30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498'; Unzip = $Models },
  @{ Url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin'
     Out = "$Ai\models\ggml-small.en-q5_1.bin"
     Sha = 'bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30' },
  # MIRA 2.0, opt-in Arabic speech: the multilingual sibling of small.en (English path unchanged).
  @{ Url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin'
     Out = "$Ai\models\ggml-small-q5_1.bin"
     Sha = 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb' },
  @{ Url = 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf'
     Out = "$Ai\models\qwen2.5-0.5b-instruct-q4_k_m.gguf"
     Sha = '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db' }
)

function Test-Sha($Path, $Sha) {
  (Test-Path $Path) -and ((Get-FileHash -Algorithm SHA256 $Path).Hash.ToLower() -eq $Sha)
}

foreach ($f in $Files) {
  $name = Split-Path -Leaf $f.Out
  if (Test-Sha $f.Out $f.Sha) {
    Write-Host "ok        $name"
  } else {
    Write-Host "download  $name"
    & curl.exe -L --fail --retry 3 -o $f.Out $f.Url
    if ($LASTEXITCODE -ne 0) { throw "download failed: $name" }
    if (-not (Test-Sha $f.Out $f.Sha)) {
      Remove-Item -Force $f.Out
      throw "SHA-256 mismatch for $name (file removed)"
    }
  }
  if ($f.Unzip) { Expand-Archive -Force $f.Out $f.Unzip }
}

Write-Host ''
Write-Host 'Voice models ready under models\ (git-ignored).'
Write-Host 'Python packages for the voice service:'
Write-Host '  py -3.12 -m venv voice-service\.venv'
Write-Host '  voice-service\.venv\Scripts\pip install numpy sounddevice vosk'
