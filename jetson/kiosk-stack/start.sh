#!/usr/bin/env bash
set -euo pipefail
BASE=/home/jetson/mira_dashboard
export LD_LIBRARY_PATH=$HOME/freenect2/lib:${LD_LIBRARY_PATH:-}
cd "$BASE"
PY=$(cat config/python)
mkdir -p logs results
bash "$BASE/stop.sh" >/dev/null 2>&1 || true
sleep 1

set -a
. "$BASE/config/assistant.env"
set +a
AI=$BASE/assistant

pose_health() {
  curl -s -m 3 -H "X-MIRA-Agent: 1" http://127.0.0.1:8766/v1/health || true
}

echo "starting the pose service (camera + YOLO + recognition + MIRA15)..."
(cd pose-service && nohup "$PY" -B -m pose_service serve --config ../config/pose.ini > ../logs/pose.log 2>&1 &)
for _ in $(seq 1 120); do
  if pose_health | grep -q '"fps":[0-9]'; then
    echo "pose service running"
    break
  fi
  if ! pgrep -f "pose_service serve" >/dev/null; then
    echo "pose service stopped - see logs/pose.log"
    break
  fi
  sleep 1
done

if [ "${ASSISTANT_ENABLED:-false}" = true ]; then
  echo "starting whisper and the llm..."
  nohup "$AI/whisper.cpp/build/bin/whisper-server" -m "$AI/models/$WHISPER_MODEL" --host 127.0.0.1 --port 8770 -l en > logs/whisper.log 2>&1 &
  for _ in $(seq 1 60); do
    curl -s -m 2 -o /dev/null http://127.0.0.1:8770/ && break
    sleep 1
  done
  GGML_CUDA_ENABLE_UNIFIED_MEMORY=1 nohup "$AI/llama.cpp/build/bin/llama-server" -m "$AI/models/$LLM_MODEL" --host 127.0.0.1 --port 8769 -ngl "${LLM_GPU_LAYERS:-99}" -c 1024 --parallel 1 > logs/llama.log 2>&1 &
  for _ in $(seq 1 90); do
    curl -sf -m 2 http://127.0.0.1:8769/health >/dev/null && break
    sleep 1
  done
  (cd assistant-service && nohup "$PY" -B -m mira_assistant serve --config ../config/assistant.ini > ../logs/assistant.log 2>&1 &)
  VOICE_CONFIG=../config/voice.ini
else
  grep -v '^whisper_url' config/voice.ini | sed 's/^grammar = false/grammar = true/' > config/voice-no-whisper.ini
  VOICE_CONFIG=../config/voice-no-whisper.ini
fi

(cd voice-service && nohup "$PY" -B -m mira_voice serve --config "$VOICE_CONFIG" > ../logs/voice.log 2>&1 &)
nohup python3 -m http.server 8080 --bind 127.0.0.1 --directory "$BASE/kiosk_dist" > logs/http.log 2>&1 &

SINK=${KIOSK_SINK:-alsa_output.platform-3510000.hda.HiFi__hw_HDA_3__sink}
if pactl list short sinks 2>/dev/null | grep -q "$SINK"; then
  pactl set-default-sink "$SINK"
  pactl set-sink-mute "$SINK" 0
  systemctl --user restart speech-dispatcher 2>/dev/null || true
else
  echo "audio: $SINK not found (monitor off or unplugged?)"
fi

sleep 2
DISPLAY=${KIOSK_DISPLAY:-:1} MOZ_USE_XINPUT2=1 nohup firefox --kiosk --no-remote --profile /home/jetson/mira_kiosk_profile \
  http://127.0.0.1:8080 > logs/firefox.log 2>&1 &
sleep 2
bash "$BASE/status.sh"
