#!/usr/bin/env bash
pkill -f mira_kiosk_profile || true
pkill -f "pose_service serve" || true
pkill -f "mira_voice serve" || true
pkill -f "http.server 8080" || true
pkill -f "mira_assistant serve" || true
pkill -f "llama-server .*--port 8769" || true
pkill -f "whisper-server .*--port 8770" || true
echo "stopped"
