"""Performance of MotionBERT-Lite on this laptop while the real MIRA2 services run.

OFFLINE: nothing is wired into the pose service; this script only (a) runs MotionBERT on
random 2-D input of the right shape (timing does not depend on the values), (b) reads the
pose service's own log lines, and (c) sends a few tiny requests to the local llama-server.

    pose-service\\.venv\\Scripts\\python evaluation\\webcam3d\\benchmark.py

Writes evaluation/webcam3d/results/benchmark.json.
"""
from __future__ import annotations

import json
import os
import re
import statistics
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import lifter as mb  # noqa: E402

# The running pose service's log: the most recently written logs/mira2/pose*.log (another
# workflow may start it as pose-replay.log); override with POSE_LOG.
POSE_LOG = Path(os.environ["POSE_LOG"]) if os.environ.get("POSE_LOG") else max(
    (ROOT / "logs" / "mira2").glob("pose*.log"), key=lambda p: p.stat().st_mtime)
LLAMA = "http://127.0.0.1:8769/v1/chat/completions"
CAMERA_LINE = re.compile(r"camera: ([\d.]+) frames/s, YOLO\+track (\d+) ms/frame")
LOAD_SECONDS = 45


def gpu_used_mib() -> int | None:
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=10).stdout
        return int(out.strip().splitlines()[0])
    except Exception:  # noqa: BLE001
        return None


def log_lines() -> int:
    return len(POSE_LOG.read_text(encoding="utf-8", errors="replace").splitlines())


def camera_stats(start: int, end: int | None = None) -> dict:
    lines = POSE_LOG.read_text(encoding="utf-8", errors="replace").splitlines()[start:end]
    fps, ms = [], []
    for line in lines:
        m = CAMERA_LINE.search(line)
        if m:
            fps.append(float(m.group(1)))
            ms.append(float(m.group(2)))
    if not fps:
        return {"n_lines": 0}
    return {"n_lines": len(fps), "fps_median": statistics.median(fps), "fps_min": min(fps),
            "yolo_track_ms_median": statistics.median(ms), "yolo_track_ms_max": max(ms)}


def llama_latency(n: int = 5) -> dict:
    body = json.dumps({"messages": [{"role": "user", "content": "Reply with the single word: ok"}],
                       "max_tokens": 4, "temperature": 0}).encode()
    times, errors = [], 0
    for _ in range(n):
        req = urllib.request.Request(LLAMA, data=body, headers={"Content-Type": "application/json"})
        t = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                r.read()
            times.append((time.perf_counter() - t) * 1000)
        except Exception:  # noqa: BLE001
            errors += 1
    if not times:
        return {"errors": errors}
    return {"n": len(times), "errors": errors, "ms_median": round(statistics.median(times), 1),
            "ms_max": round(max(times), 1)}


def time_lift(model: mb.MotionBERTLifter, people: int, clip: int, flip: bool, reps: int = 20) -> dict:
    """One inference = `people` clips of `clip` frames in one batch (+ the flipped copy if flip)."""
    x = torch.rand(people, clip, 17, 3, device="cuda") * 2 - 1
    x[..., 2] = 1.0

    def run():
        with torch.no_grad():
            y = model.model(x)
            if flip:
                y = y + mb.flip_data(model.model(mb.flip_data(x)))
        torch.cuda.synchronize()

    for _ in range(3):
        run()
    torch.cuda.reset_peak_memory_stats()
    ts = []
    for _ in range(reps):
        t = time.perf_counter()
        run()
        ts.append((time.perf_counter() - t) * 1000)
    ms = statistics.median(ts)
    return {"people": people, "clip_frames": clip, "flip_tta": flip, "ms_per_inference": round(ms, 2),
            "ms_amortised_per_frame_per_person": round(ms / clip / people, 3),
            "torch_peak_mib": round(torch.cuda.max_memory_allocated() / 2**20, 1)}


def main() -> None:
    out: dict = {"pose_log": POSE_LOG.name, "what": "MotionBERT-Lite timing on random input of the real shape; pose-service and llama-server "
                         "figures read from their own log / API while they run", "device": torch.cuda.get_device_name(0)}
    out["gpu_used_mib_before_load"] = gpu_used_mib()

    # -- before: pose log + llama with no extra load
    start = log_lines()
    out["llama_before"] = llama_latency()
    time.sleep(LOAD_SECONDS)
    out["pose_before"] = camera_stats(start)

    lifters = {c: mb.MotionBERTLifter(clip_len=c) for c in (243,)}
    model = lifters[243]
    out["gpu_used_mib_after_load"] = gpu_used_mib()
    out["timing"] = [time_lift(model, p, c, f) for c in (243, 81, 27) for p in (1, 2, 3) for f in (True, False)]

    # -- during: continuous worst-case load (3 people, 243-frame clips, flip TTA, back to back)
    stop = threading.Event()
    count = [0]

    def load():
        x = torch.rand(3, 243, 17, 3, device="cuda") * 2 - 1
        while not stop.is_set():
            with torch.no_grad():
                model.model(x)
                model.model(mb.flip_data(x))
            torch.cuda.synchronize()
            count[0] += 1

    th = threading.Thread(target=load, daemon=True)
    start = log_lines()
    t0 = time.perf_counter()
    th.start()
    time.sleep(3)
    out["gpu_used_mib_during_load"] = gpu_used_mib()
    out["llama_during"] = llama_latency()
    time.sleep(max(0.0, LOAD_SECONDS - (time.perf_counter() - t0)))
    stop.set()
    th.join()
    out["pose_during"] = camera_stats(start)
    out["load"] = {"seconds": round(time.perf_counter() - t0, 1), "inferences": count[0],
                   "note": "continuous back-to-back 3-person 243-frame inferences with flip TTA; a real "
                           "deployment would need one per clip, i.e. far less load"}

    # -- after: recovery
    start = log_lines()
    time.sleep(20)
    out["pose_after"] = camera_stats(start)
    out["llama_after"] = llama_latency(3)
    (HERE / "results" / "benchmark.json").write_text(json.dumps(out, indent=2))
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
