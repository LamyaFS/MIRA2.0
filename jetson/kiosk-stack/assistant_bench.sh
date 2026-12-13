#!/usr/bin/env bash
set -uo pipefail
BASE=/home/jetson/mira_dashboard
DIR=$BASE/assistant
SIZE=${1:-1.5b}
LLM=$DIR/models/qwen2.5-$SIZE-instruct-q4_k_m.gguf
ASR=$DIR/models/ggml-${2:-small}.en.bin
PY=$(cat "$BASE/config/python")
TMP=$(mktemp -d)
trap 'kill $LP $WP 2>/dev/null; rm -rf "$TMP"' EXIT

echo "== memory before"; free -m | sed -n 2p
"$DIR/llama.cpp/build/bin/llama-server" -m "$LLM" --host 127.0.0.1 --port 8779 -ngl 99 -c 2048 > "$TMP/llama.log" 2>&1 &
LP=$!
"$DIR/whisper.cpp/build/bin/whisper-server" -m "$ASR" --host 127.0.0.1 --port 8780 > "$TMP/whisper.log" 2>&1 &
WP=$!
for _ in $(seq 1 90); do
  curl -sf http://127.0.0.1:8779/health >/dev/null && curl -s -o /dev/null http://127.0.0.1:8780/ && break
  sleep 1
done
echo "== memory with both loaded"; free -m | sed -n 2p

BODY='{"messages":[{"role":"system","content":"You are MIRA, a friendly physiotherapy robot. Answer in one short sentence."},{"role":"user","content":"I feel a bit tired"}],"max_tokens":40,"temperature":0.3}'
for i in 1 2 3; do
  START=$(date +%s.%N)
  OUT=$(curl -s http://127.0.0.1:8779/v1/chat/completions -H 'Content-Type: application/json' -d "$BODY")
  END=$(date +%s.%N)
  echo "== llm run $i: $("$PY" -c "print(round($END - $START, 2))") s: $(echo "$OUT" | "$PY" -c 'import json,sys; print(json.load(sys.stdin)["choices"][0]["message"]["content"])')"
done

"$PY" - "$TMP/test.wav" <<'EOF'
import sys, wave
import numpy as np
src = wave.open("/usr/share/sounds/alsa/Front_Center.wav")
rate, width, ch = src.getframerate(), src.getsampwidth(), src.getnchannels()
x = np.frombuffer(src.readframes(src.getnframes()), dtype=np.int16).reshape(-1, ch).mean(axis=1)
y = np.interp(np.arange(0, len(x), rate / 16000), np.arange(len(x)), x).astype(np.int16)
out = wave.open(sys.argv[1], "wb"); out.setnchannels(1); out.setsampwidth(2); out.setframerate(16000); out.writeframes(y.tobytes())
EOF
for i in 1 2; do
  START=$(date +%s.%N)
  OUT=$(curl -s http://127.0.0.1:8780/inference -F file=@"$TMP/test.wav" -F response_format=json -F temperature=0)
  END=$(date +%s.%N)
  echo "== whisper run $i: $("$PY" -c "print(round($END - $START, 2))") s: $OUT"
done
echo "== memory at the end"; free -m | sed -n 2p
