"""Real-data regression (docs/mira2/model-audit.md): genuine KIMORE recordings through
MIRA2's own code paths. Skipped unless the dataset and the models are present:

  KIMORE_TEST_ROOT  the KIMORE "Testing" folder (15 held-out subjects, 74 recordings)
  MIRA_MODEL_PATH   kivo_stgcn_classifier_yolo12.pt            (activity model tests)
  MIRA15_ROOT       the MIRA15 release root                    (MIRA15 tests)

What this is: a check that MIRA2's preprocessing and model wiring reproduce the
ORIGINAL pipeline's recorded results on the same recordings. What it is not: a
measurement on YOLO + depth input from MIRA's camera (KIMORE skeletons come from the
Kinect SDK), and the MIRA15 numbers are in-sample (its deployed models were trained on
all KIMORE participants), so they are not accuracy.
"""

from __future__ import annotations

import hashlib
import os
import re
import sys
import unittest
import zipfile
from pathlib import Path

import numpy as np

from pose_service.model import load_model
from pose_service.preprocess import fill_gaps, frames_to_sequence, to_model_input
from pose_service.scoring import EXERCISES, BoutAnalyzer, FrameBuffer, ScoringSettings, activity_probabilities
from pose_service.sources import PoseFrame

TEST_ROOT = os.environ.get("KIMORE_TEST_ROOT")
MODEL_PATH = os.environ.get("MIRA_MODEL_PATH")
MIRA15_ROOT = os.environ.get("MIRA15_ROOT")
MODEL_SHA256 = "c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833"
FPS = 30.0  # KIMORE (Kinect v2 skeleton stream)
KEEP = [4, 8, 5, 9, 6, 10, 12, 16, 13, 17, 14, 18]  # notebook cell 2: Kinect joints in COCO 5..16 order

# Reference: the original evaluation (MIRA-backups/activity-eval-2026-11-15,
# results/window_eval.json "whole_recordings.train", produced with the notebook's own
# code, which reproduced the notebook's 97.30 %). Rows = true Es1..Es5, columns = predicted.
REFERENCE_CONFUSION = [[15, 0, 0, 0, 0],
                       [0, 15, 0, 0, 0],
                       [0, 0, 15, 0, 0],
                       [0, 0, 0, 14, 1],
                       [0, 1, 0, 0, 13]]


# ---------------------------------------------------------------- KIMORE reading (notebook cells 3 and 6)
def _child(parent: Path, name: str) -> Path | None:
    return next((p for p in parent.iterdir() if p.is_dir() and p.name.lower() == name.lower()), None)


def discover(root: Path) -> list[dict]:
    records = []
    for subject in sorted((p for p in root.iterdir() if p.is_dir()), key=lambda p: p.name):
        for n in range(1, 6):
            ex = _child(subject, f"Es{n}")
            raw = _child(ex, "raw") if ex is not None else None
            csv = next((f for f in raw.iterdir() if f.suffix.lower() == ".csv" and "jointposition" in f.name.lower()),
                       None) if raw is not None else None
            if csv is not None:
                records.append({"subject": subject.name, "exercise": n, "path": csv})
    return records


def read_skeleton(path: Path) -> np.ndarray:
    """(T, 25, 4): x, y, z, tracking state; one skeleton per frame chosen by pelvis
    continuity, exactly as the notebook does. Missing values stay NaN."""
    frames, previous = [], None
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            fields = line.strip().split(",")
            while fields and not fields[-1].strip():
                fields.pop()
            if not fields:
                continue
            values = np.array([float(x) if x.strip() else np.nan for x in fields], np.float32)
            candidates = values.reshape(len(values) // 100, 25, 4)
            if len(candidates) == 1:
                skeleton = candidates[0]
            else:
                pelvis = previous[0, :3]
                skeleton = candidates[int(np.argmin([np.linalg.norm(c[0, :3] - pelvis) for c in candidates]))]
            frames.append(skeleton)
            previous = skeleton
    return np.stack(frames)


def fill_time(xyz: np.ndarray) -> np.ndarray:
    """pandas interpolate(axis=0, limit_direction='both') in numpy (the original evaluation's substitution)."""
    out = xyz.copy()
    flat = out.reshape(out.shape[0], -1)
    t = np.arange(flat.shape[0])
    for c in range(flat.shape[1]):
        ok = np.isfinite(flat[:, c])
        if not ok.all():
            flat[:, c] = np.interp(t, t[ok], flat[ok, c])
    return out


def ts_label(csv: Path, exercise: int) -> float:
    """Clinical TS from Label/ClinicalAssessment_*.xlsx (as the original scoring evaluation reads it)."""
    book = zipfile.ZipFile(next(csv.parent.parent.glob("Label/ClinicalAssessment*.xlsx")))
    values = [float(v) for v in re.findall(r"<v>([^<]*)</v>", book.read("xl/worksheets/sheet1.xml").decode())]
    return values[-15:][exercise - 1]  # TS1..5, PO1..5, CF1..5


def camera_frames(xyz12_kinect: np.ndarray) -> list[dict]:
    """KIMORE Kinect frame (Y up, the person's right at +X) -> what the service receives from
    the camera adapter: {COCO index: (x, y, z)} with Y DOWN (preprocess flips it back)."""
    return [{coco: (float(p[0]), float(-p[1]), float(p[2])) for coco, p in zip(range(5, 17), frame)}
            for frame in xyz12_kinect]


@unittest.skipUnless(TEST_ROOT and MODEL_PATH, "set KIMORE_TEST_ROOT and MIRA_MODEL_PATH")
class ActivityModelOnKimore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = load_model(MODEL_PATH, MODEL_SHA256)
        cls.records = discover(Path(TEST_ROOT))
        cls.sequences = [fill_time(read_skeleton(r["path"])[..., :3])[:, KEEP] for r in cls.records]

    def test_service_preprocessing_reproduces_the_original_evaluation(self):
        confusion = np.zeros((5, 5), int)
        for record, seq in zip(self.records, self.sequences):
            model_frame = fill_gaps(frames_to_sequence(camera_frames(seq), flip_x=False))
            np.testing.assert_allclose(model_frame, seq, atol=1e-6)  # joint order and axes round-trip
            probs = self.model.probabilities(to_model_input(model_frame, order="train"))[0]
            confusion[record["exercise"] - 1, int(np.argmax(probs))] += 1
        self.assertEqual(len(self.records), 74)
        self.assertEqual(confusion.tolist(), REFERENCE_CONFUSION)

    def test_bout_check_on_whole_recordings(self):
        """The service's exercise check (GET /v1/check) on each whole recording, through the
        frame buffer. A recording is one KIMORE performance of about 5 repetitions = one bout."""
        analyzer_activity = activity_probabilities(self.model)
        results = {}
        for record, seq in zip(self.records, self.sequences):
            buffer = FrameBuffer(seconds=400)
            for i, joints in enumerate(camera_frames(seq)):
                buffer.add(PoseFrame(i / FPS, 1, joints))
            analyzer = BoutAnalyzer(buffer, ScoringSettings(), None, analyzer_activity)
            out = analyzer.check(EXERCISES[record["exercise"] - 1], 0.0, (len(seq) - 1) / FPS)
            results[out["result"]] = results.get(out["result"], 0) + 1
        # 72 matches; the two misclassified recordings (E4 -> E5, E5 -> E2): one at >= 0.9
        # (not scored, as in the original scoring evaluation's gate: different_exercise 1).
        self.assertEqual(results.get("match"), 72)
        self.assertEqual(results.get("different_exercise"), 1)
        self.assertEqual(results.get("uncertain"), 1)


@unittest.skipUnless(TEST_ROOT and MIRA15_ROOT, "set KIMORE_TEST_ROOT and MIRA15_ROOT")
class Mira15OnKimore(unittest.TestCase):
    """The deployed MIRA15 ensemble through MIRA2's adapter (Mira15Scorer.score), fed with
    KIMORE Kinect skeletons converted by the release's own kinect_to_mira15. IN-SAMPLE:
    the deployed models (runs/all_seed145-147) were trained on all KIMORE participants."""

    @classmethod
    def setUpClass(cls):
        if MIRA15_ROOT not in sys.path:
            sys.path.insert(0, MIRA15_ROOT)
        from pose_service.mira15 import Mira15Scorer, Mira15Settings

        root = Path(MIRA15_ROOT)
        runs = Mira15Settings().run_dirs
        files = [p.relative_to(root).as_posix() for r in runs for p in sorted((root / r).glob("ex*/best.pt"))]
        pins = tuple((rel, hashlib.sha256((root / rel).read_bytes()).hexdigest()) for rel in files)
        cls.scorer = Mira15Scorer(Mira15Settings(enabled=True, root=MIRA15_ROOT, device="cpu",
                                                 checkpoint_sha256sums=pins))
        cls.records = discover(Path(TEST_ROOT))

    def test_adapter_scores_genuine_recordings_in_ts_units(self):
        from rehab15.kinect import KinectConversionConfig, kinect_to_mira15

        from pose_service.mira15 import Lifted

        errors, per_exercise = [], {n: [] for n in range(1, 6)}
        for record in self.records:
            raw = read_skeleton(record["path"])
            xyz, fourth = raw[..., :3].astype(np.float64), raw[..., 3]
            finite = fourth[np.isfinite(fourth)]
            state = np.nan_to_num(fourth, nan=0).astype(np.int64) if np.isin(finite, (0, 1, 2)).all() else None
            frame_valid = (np.all(np.isfinite(xyz), axis=(1, 2)) & ~np.all(np.abs(xyz) < 1e-9, axis=(1, 2))
                           & np.all(np.nan_to_num(xyz[..., 2]) > 0.05, axis=1))
            xyz15, valid15 = kinect_to_mira15(xyz, state, frame_valid, KinectConversionConfig())
            frames = [PoseFrame(i / FPS, 1, mira15=Lifted(xyz15[i], valid15[i])) for i in range(len(xyz15))]
            result = self.scorer.score(record["exercise"], frames)
            self.assertTrue(result["ok"], (record["subject"], record["exercise"], result.get("warnings")))
            self.assertEqual(result["n_models"], 3)
            self.assertTrue(np.isfinite(result["score"]))
            # The release returns the de-standardised output unclamped; the service clamps it to
            # 0-50 before it leaves (scoring.BoutAnalyzer._mira15), so compare the clamped value.
            ts = min(max(float(result["score"]), 0.0), 50.0)
            error = abs(ts - ts_label(record["path"], record["exercise"]))
            errors.append(error)
            per_exercise[record["exercise"]].append(error)
        mae = float(np.mean(errors))
        print(f"\nMIRA15 in-sample TS MAE on KIMORE Testing (NOT accuracy): {mae:.2f} over {len(errors)} "
              + ", ".join(f"E{n} {np.mean(v):.2f}" for n, v in per_exercise.items()))
        # A wrong joint order, axis, exercise index or score scaling gives errors near the
        # constant-guess level (model card: MAE 8.26). The release's own in-sample figure
        # for all_seed145 is MAE 1.49 (runs/all_seed145/joint/best.json, n = 359).
        self.assertLess(mae, 3.0)


if __name__ == "__main__":
    unittest.main()
