"""Reading genuine KIMORE recordings (testing only: the replay source, docs/mira2/replay.md).

The same reading as the real-data regression (tests/test_model_audit_kimore.py, which
reproduces the original evaluation): JointPosition*.csv with 25 Kinect v2 joints x
(x, y, z, tracking state) per skeleton, several skeletons per row possible (the one
closest to the previous pelvis is kept). Nothing here changes the data: missing values
stay NaN and the tracking state is passed on as the joint's visibility.

The clinical TS label (Label/ClinicalAssessment_*.xlsx) is read only for the evaluation
view; it is never presented as a patient's score.
"""

from __future__ import annotations

import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

FPS = 30.0  # Kinect v2 skeleton stream (used when TimeStamp*.csv is empty or missing)
# Kinect v2 joints in COCO 5..16 order (notebook cell 2; the regression's KEEP).
KEEP = (4, 8, 5, 9, 6, 10, 12, 16, 13, 17, 14, 18)
GROUPS = {"B": "back pain", "E": "expert", "NE": "non-expert", "P": "Parkinson's", "S": "stroke"}
_ID = re.compile(r"[A-Za-z0-9_]{1,40}")


@dataclass(frozen=True)
class KimoreRecording:
    id: str  # e.g. "TESTING/E_ID1/Es3"
    split: str
    subject: str
    group: str
    exercise: int  # 1..5
    path: Path  # JointPosition*.csv


def _child(parent: Path, name: str) -> Path | None:
    try:
        return next((p for p in parent.iterdir() if p.is_dir() and p.name.lower() == name.lower()), None)
    except OSError:
        return None


def discover(root: Path) -> list[KimoreRecording]:
    """Every Es1..Es5 recording under `root` (a KIMORE split folder such as TESTING)."""
    root = Path(root)
    if not root.is_dir():
        return []
    out = []
    for subject in sorted((p for p in root.iterdir() if p.is_dir() and _ID.fullmatch(p.name)), key=lambda p: p.name):
        for n in range(1, 6):
            ex = _child(subject, f"Es{n}")
            raw = _child(ex, "raw") if ex is not None else None
            if raw is None:
                continue
            csv = next((f for f in sorted(raw.iterdir())
                        if f.suffix.lower() == ".csv" and "jointposition" in f.name.lower()), None)
            if csv is None:
                continue
            group = subject.name.split("_", 1)[0]
            out.append(KimoreRecording(f"{root.name}/{subject.name}/Es{n}", root.name, subject.name, group, n, csv))
    return out


def read_skeleton(path: Path) -> np.ndarray:
    """(T, 25, 4): x, y, z, tracking state; one skeleton per frame chosen by pelvis
    continuity. Missing values stay NaN."""
    frames, previous = [], None
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            fields = line.strip().split(",")
            while fields and not fields[-1].strip():
                fields.pop()
            if not fields:
                continue
            values = np.array([float(x) if x.strip() else np.nan for x in fields], np.float32)
            if len(values) % 100:
                continue
            candidates = values.reshape(len(values) // 100, 25, 4)
            if len(candidates) == 1 or previous is None:
                skeleton = candidates[0]
            else:
                pelvis = previous[0, :3]
                skeleton = candidates[int(np.argmin([np.linalg.norm(c[0, :3] - pelvis) for c in candidates]))]
            frames.append(skeleton)
            previous = skeleton
    if not frames:
        raise ValueError(f"no skeleton frames in {path.name}")
    return np.stack(frames)


def timestamps(csv: Path, n: int) -> np.ndarray:
    """Seconds from the recording's start. TimeStamp*.csv when it holds n readable values,
    otherwise the Kinect skeleton rate (30 frames/s). The copies on this laptop hold only
    empty lines, so 30 frames/s is what is used there."""
    stamp = next((f for f in sorted(csv.parent.iterdir())
                  if f.suffix.lower() == ".csv" and "timestamp" in f.name.lower()), None)
    if stamp is not None:
        values = []
        try:
            for line in stamp.read_text(encoding="utf-8-sig", errors="replace").splitlines():
                field = line.strip().split(",")[0].strip()
                if field:
                    values.append(float(field))
        except ValueError:
            values = []
        t = np.asarray(values, float)
        if len(t) == n and n > 1 and np.all(np.diff(t) > 0):
            t = t - t[0]
            # Kinect timestamps are usually in 100 ns ticks or milliseconds: scale to ~30 fps.
            step = float(np.median(np.diff(t)))
            scale = next((s for s in (1.0, 1e-3, 1e-7) if 0.01 <= step * s <= 0.1), None)
            if scale is not None:
                return t * scale
    return np.arange(n) / FPS


def ts_label(csv: Path, exercise: int) -> float | None:
    """Clinical TS (Label/ClinicalAssessment_*.xlsx), for the evaluation view only."""
    try:
        book_path = next(csv.parent.parent.glob("Label/ClinicalAssessment*.xlsx"), None)
        if book_path is None:
            return None
        with zipfile.ZipFile(book_path) as book:
            text = book.read("xl/worksheets/sheet1.xml").decode()
        values = [float(v) for v in re.findall(r"<v>([^<]*)</v>", text)]
        return values[-15:][exercise - 1] if len(values) >= 15 else None
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return None


def has_label(csv: Path) -> bool:
    return next(csv.parent.parent.glob("Label/ClinicalAssessment*.xlsx"), None) is not None
