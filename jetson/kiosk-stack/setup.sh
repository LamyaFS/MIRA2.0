#!/usr/bin/env bash
set -euo pipefail
BASE=/home/jetson/mira_dashboard
VOSK_NAME=vosk-model-small-en-us-0.15
VOSK_URL=https://alphacephei.com/vosk/models/$VOSK_NAME.zip
export LD_LIBRARY_PATH=$HOME/freenect2/lib:${LD_LIBRARY_PATH:-}
cd "$BASE"
mkdir -p logs results models

PY=""
for cand in python3 "$HOME/mira_venv/bin/python"; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c "import torch, ultralytics, pylibfreenect2, yaml, einops" 2>/dev/null; then
    PY=$(command -v "$cand")
    break
  fi
done
if [ -z "$PY" ]; then
  echo "no Python with torch, ultralytics, pylibfreenect2, yaml and einops found (tried python3 and ~/mira_venv)"
  exit 1
fi
echo "$PY" > config/python
echo "== python: $PY"
"$PY" -c "import torch; print('torch', torch.__version__, 'CUDA', torch.cuda.is_available())"

if ! "$PY" -c "import vosk" 2>/dev/null; then
  echo "== installing vosk"
  if [ "$PY" = "$(command -v python3)" ]; then
    "$PY" -m pip install --user vosk==0.3.45
  else
    "$PY" -m pip install vosk==0.3.45
  fi
fi

if [ ! -d "models/$VOSK_NAME" ]; then
  echo "== downloading the Vosk English model (about 40 MB)"
  curl -fL --retry 3 -o "/tmp/$VOSK_NAME.zip" "$VOSK_URL"
  "$PY" -c "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "/tmp/$VOSK_NAME.zip" models
  rm -f "/tmp/$VOSK_NAME.zip"
fi

mkdir -p /home/jetson/mira_kiosk_profile
cp config/firefox-user.js /home/jetson/mira_kiosk_profile/user.js

echo "== checking the pose service (recognition model + MIRA15 scorer)"
(cd pose-service && "$PY" -B -m pose_service check --config ../config/pose.ini)
echo "== checking the voice service"
(cd voice-service && "$PY" -B -m mira_voice check --config ../config/voice.ini)
echo "== setup done"
