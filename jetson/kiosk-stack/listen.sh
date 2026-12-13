#!/usr/bin/env bash
set -euo pipefail
BASE=/home/jetson/mira_dashboard
cd "$BASE"
PY=$(cat config/python)
if [ "${1:-}" = "--list" ]; then
  arecord -L | grep -E "^(plughw|default|pulse)" || true
  exit 0
fi
pkill -f "mira_voice serve" || true
CONFIG=config/voice.ini
if [ -n "${1:-}" ]; then
  CONFIG=/tmp/mira_voice_test.ini
  sed "s|^device = .*|device = $1|" config/voice.ini > "$CONFIG"
fi
cd voice-service
exec "$PY" -B -m mira_voice listen --config "../$CONFIG"
