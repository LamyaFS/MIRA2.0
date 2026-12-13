#!/usr/bin/env bash
# MIRA Jetson check block - READ-ONLY. Prints facts; changes nothing.
#   bash ~/mira-kit/jetson-checks.sh 2>&1 | tee ~/mira-kit/jetson-checks.txt
# Optional: DASH=/path/to/dashboard bash ~/mira-kit/jetson-checks.sh ...
set -u

section() { printf '\n===== %s =====\n' "$1"; }

section "1. dashboard folder"
if [ -z "${DASH:-}" ]; then
  found=$(find "$HOME" -name Kinect_Model_Test_Lab.py -not -path '*/.*' 2>/dev/null | head -n 1)
  DASH=${found%/Kinect_Model_Test_Lab.py}
fi
echo "DASH=${DASH:-NOT FOUND}"
PY="${DASH:-/nonexistent}/.venv/bin/python"

section "2. system"
cat /etc/nv_tegra_release 2>/dev/null | head -n 1
lsb_release -ds 2>/dev/null; uname -m; python3 --version
free -h | head -n 2; df -h / | tail -n 1

section "3. versions (dashboard .venv)"
if [ -x "$PY" ]; then
  LD_LIBRARY_PATH="$HOME/freenect2/lib:${LD_LIBRARY_PATH:-}" "$PY" -c \
    "import sys,torch,numpy,ultralytics,pylibfreenect2;print('python',sys.version.split()[0],'| torch',torch.__version__,'cuda',torch.cuda.is_available(),'| numpy',numpy.__version__,'| ultralytics',ultralytics.__version__,'| exe',sys.executable)" 2>&1 | tail -n 3
else
  echo "no .venv python at $PY"
fi

section "4. YOLO weights (yolo11n-pose.pt)"
find "$HOME" -name "yolo11n-pose.pt" -not -path '*/.cache/*' 2>/dev/null -exec sha256sum {} \;
find "$HOME/.cache" -name "yolo11n-pose.pt" 2>/dev/null -exec sha256sum {} \;

section "5. dashboard YOLO config"
if [ -f "$DASH/config/kinect_yolo.json" ]; then
  sha256sum "$DASH/config/kinect_yolo.json"
  grep -E '"(verified|yolo_model|imgsz|device|person_conf|keypoint_conf|depth_patch_px|depth_min_m|depth_max_m|packet_pipeline|flip_x|flip_y|swap_left_right_labels)"' "$DASH/config/kinect_yolo.json"
fi

section "6. activity model on the Jetson (expect c74227d2...)"
sha256sum "$DASH/models/kivo_stgcn_classifier_yolo12.pt" 2>&1

section "7. libfreenect2 + USB rules"
ls "$HOME/freenect2/lib" 2>&1 | head -n 10
ls /etc/udev/rules.d 2>/dev/null | grep -iE "kinect|freenect" || echo "no kinect/freenect udev rule found"
lsusb 2>/dev/null | grep -iE "microsoft|xbox|045e" || echo "Kinect not listed by lsusb (unplugged or no power?)"

section "8. running now / started at boot"
ps -eo pid,user,args | grep -iE "kinect|yolo|dashboard|protonect|pose_service|http.server" | grep -v grep || echo "none running"
systemctl list-unit-files 2>/dev/null | grep -iE "mira|kinect|dashboard|yolo" || echo "no matching units"
ls "$HOME/.config/autostart" 2>/dev/null || echo "no autostart folder"
crontab -l 2>/dev/null || echo "no crontab"

section "9. ports (8080, 8765, 8766 must be free or MIRA's)"
ss -ltn 2>/dev/null | grep -E ":(8080|8765|8766)\b" || echo "8080/8765/8766 free"

section "10. network agent"
systemctl is-enabled mira-network-agent 2>&1; systemctl is-active mira-network-agent 2>&1

section "11. browser + desktop session"
which chromium-browser chromium google-chrome 2>/dev/null || echo "no chromium/chrome in PATH"
snap list 2>/dev/null | grep -i chrom
loginctl list-sessions --no-legend 2>/dev/null

section "12. speech (spoken reminder)"
dpkg -l 2>/dev/null | grep -E "speech-dispatcher|espeak" | awk '{print $2, $3}' || true

section "13. groups"
id

section "14. internet + Supabase reachable"
curl -s -o /dev/null -w "supabase.co HTTPS: %{http_code}\n" -m 8 https://supabase.co || echo "no HTTPS connection"

echo; echo "Done (read-only)."
