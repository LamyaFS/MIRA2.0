"""Face identity: YuNet face detection + SFace embeddings (OpenCV FaceDetectorYN /
FaceRecognizerSF, opencv_zoo models with pinned SHA-256).

Faces are only used to tell the CURRENT participants apart: an embedding is compared
with the embeddings of this session's participants and nothing else. Images,
embeddings of people in view and face boxes stay in memory for the current frame;
nothing is logged or stored. Enrolment returns one averaged embedding to the kiosk.

All face thresholds are in FaceSettings (defaults below, [faces] in the config).
PROVISIONAL, not validated with MIRA users or cameras:
  match_threshold 0.363  SFace's published cosine threshold (opencv_zoo, LFW)
  match_margin    0.05   the best participant must beat the next one by this much
  detect_score    0.9    YuNet face score to use a face at all
  min_face_px     32     shorter face side (face-image pixels) to recognise
  enroll_min_face_px 64  ... and to enrol (SFace aligns faces to 112x112)
  enroll_consistency 0.6 every enrolment sample within this cosine of the average
  enroll_pair_consistency 0.5  ... and every two samples within this cosine of each other
  enroll_min_sharpness 15  variance of the Laplacian of the aligned 112x112 face (blur)

Enrolment (POST /v1/enroll/capture) only samples the person bound to the slot, through
the same track all along, and refuses rather than guesses: another face in or touching
that person's head area ("multiple_faces"), more than one person in view when the
dedicated enrolment screen asks for it ("multiple_people"), samples that disagree
("inconsistent_samples"), small, blurred or low-score faces ("low_quality"), no face
("no_face"). A successful capture is attached to the slot's in-memory templates at once.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np

from .kinect_yolo import sha256_file
from .sources import Observation, TrackedPerson

log = logging.getLogger("mira.pose.faces")

MODEL_VERSION = "opencv-sface-2021dec"
EMBEDDING_SIZE = 128
HEAD_KEYPOINTS = range(0, 5)  # COCO nose, eyes, ears
UPPER_BOX_FRACTION = 0.3  # without head keypoints: the face centre must be in the box's top 30 %
ENROLL_STEP_S = 0.2


@dataclass(frozen=True)
class FaceSettings:
    enabled: bool = False
    detector_model: str = ""
    detector_sha256: str = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
    recognizer_model: str = ""
    recognizer_sha256: str = "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79"
    match_threshold: float = 0.363
    match_margin: float = 0.05
    detect_score: float = 0.9
    min_face_px: int = 32
    enroll_min_face_px: int = 64
    enroll_samples: int = 5
    enroll_seconds: float = 4.0
    enroll_consistency: float = 0.6
    enroll_pair_consistency: float = 0.5
    enroll_min_sharpness: float = 15.0
    search_interval_s: float = 0.5  # someone with a face enrolment is not identified yet
    confirm_interval_s: float = 2.0  # everyone identified: re-check (catches track swaps)
    detect_width: int = 960  # faces are detected on a downscaled copy of wider images


@dataclass(frozen=True)
class Face:
    box: np.ndarray  # x, y, w, h (face-image pixels)
    row: np.ndarray  # YuNet output row (box, 5 landmarks, score) for alignment
    score: float

    @property
    def center(self) -> np.ndarray:
        return self.box[:2] + self.box[2:4] / 2

    @property
    def size(self) -> float:
        return float(min(self.box[2], self.box[3]))


def normalize(v: np.ndarray) -> np.ndarray:
    v = np.asarray(v, dtype=np.float32).reshape(-1)
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else v


class FaceEngine:
    def __init__(self, s: FaceSettings):
        for path, digest in ((s.detector_model, s.detector_sha256), (s.recognizer_model, s.recognizer_sha256)):
            if sha256_file(path) != digest:
                raise RuntimeError(f"face model SHA-256 mismatch: refusing to load {path}")
        import cv2  # noqa: PLC0415

        self._cv2 = cv2
        self._s = s
        self._detector = cv2.FaceDetectorYN.create(s.detector_model, "", (320, 320), s.detect_score, 0.3, 50)
        self._recognizer = cv2.FaceRecognizerSF.create(s.recognizer_model, "")
        self._lock = threading.Lock()  # OpenCV DNN objects are not shared between threads

    def detect(self, image: np.ndarray) -> list[Face]:
        h, w = image.shape[:2]
        scale = min(1.0, self._s.detect_width / w)
        small = image if scale == 1.0 else self._cv2.resize(image, (int(w * scale), int(h * scale)))
        small = np.ascontiguousarray(small)
        with self._lock:
            self._detector.setInputSize((small.shape[1], small.shape[0]))
            _, rows = self._detector.detect(small)
        if rows is None:
            return []
        faces = []
        for row in rows:
            row = row.astype(np.float32).copy()
            row[:14] /= scale  # back to full-image pixels for alignment
            faces.append(Face(row[:4].copy(), row, float(row[14])))
        return faces

    def embed(self, image: np.ndarray, face: Face) -> np.ndarray:
        return self.embed_measured(image, face)[0]

    def embed_measured(self, image: np.ndarray, face: Face) -> tuple[np.ndarray, float]:
        """(embedding, sharpness): sharpness = variance of the Laplacian of the aligned face."""
        with self._lock:
            aligned = self._recognizer.alignCrop(np.ascontiguousarray(image), face.row)
            embedding = normalize(self._recognizer.feature(aligned))
        gray = self._cv2.cvtColor(aligned, self._cv2.COLOR_BGR2GRAY)
        return embedding, float(self._cv2.Laplacian(gray, self._cv2.CV_64F).var())


# ---------------------------------------------------------------- association (pure, unit-tested)
@dataclass(frozen=True)
class HeadArea:
    head: np.ndarray | None  # mean of the head keypoints in face-image pixels
    box: np.ndarray | None  # person box in face-image pixels (x1, y1, x2, y2)


def head_area(person: TrackedPerson, to_face_px: Callable[[np.ndarray], np.ndarray], keypoint_conf: float) -> HeadArea:
    heads = [j for j in HEAD_KEYPOINTS if person.conf[j] >= keypoint_conf]
    head = None
    if heads:
        mapped = to_face_px(person.keypoints[heads])
        mapped = mapped[np.isfinite(mapped).all(axis=1)]
        head = mapped.mean(axis=0) if len(mapped) else None
    corners = to_face_px(np.asarray(person.box, dtype=np.float32).reshape(2, 2))
    box = corners.reshape(4) if np.isfinite(corners).all() else None
    return HeadArea(head, box)


def in_head_area(face: Face, area: HeadArea) -> bool:
    c = face.center
    if area.head is not None:
        return float(np.linalg.norm(c - area.head)) <= max(face.box[2], face.box[3])
    if area.box is not None:
        x1, y1, x2, y2 = area.box
        return x1 <= c[0] <= x2 and y1 <= c[1] <= y1 + UPPER_BOX_FRACTION * (y2 - y1)
    return False


def boxes_touch(a: Face, b: Face) -> bool:
    ax, ay, aw, ah = a.box
    bx, by, bw, bh = b.box
    return ax < bx + bw and bx < ax + aw and ay < by + bh and by < ay + ah


def associate(faces: list[Face], areas: dict[int, HeadArea]) -> dict[int, list[int]]:
    """track ID -> indices of the faces in that person's head area. A face in two
    people's head areas is ambiguous and belongs to nobody."""
    out: dict[int, list[int]] = {}
    for i, face in enumerate(faces):
        owners = [tid for tid, area in areas.items() if in_head_area(face, area)]
        if len(owners) == 1:
            out.setdefault(owners[0], []).append(i)
    return out


def match(embedding: np.ndarray, participants: dict[str, np.ndarray], threshold: float, margin: float) -> str | None:
    """The participant slot whose embeddings match best, if clearly; else None."""
    scores = sorted(((float(np.max(e @ embedding)), slot) for slot, e in participants.items()), reverse=True)
    if not scores or scores[0][0] < threshold:
        return None
    if len(scores) > 1 and scores[0][0] - scores[1][0] < margin:
        return None
    return scores[0][1]


# ---------------------------------------------------------------- the runner (worker thread)
@dataclass
class Enrollment:
    slot: str
    track_id: int
    deadline: float
    require_single: bool = False
    samples: list = field(default_factory=list)
    saw_face: bool = False
    last_t: float = float("-inf")
    result: dict | None = None
    done: threading.Event = field(default_factory=threading.Event)


class FaceRunner:
    """Periodic face checks and enrolment captures, on the camera worker's frames."""

    def __init__(self, engine: FaceEngine | None, settings: FaceSettings, hub, keypoint_conf: float):
        self.engine = engine
        self.settings = settings
        self.hub = hub
        self.keypoint_conf = keypoint_conf
        self._last_check = float("-inf")
        self._pending: Enrollment | None = None
        self._lock = threading.Lock()

    def reset(self) -> None:
        self._last_check = float("-inf")
        with self._lock:
            pending, self._pending = self._pending, None
        if pending is not None:
            self._finish(pending, {"ok": False, "reason": "not_tracked"})

    def process(self, obs: Observation) -> None:
        if self.engine is None or obs.face_image is None or obs.to_face_px is None:
            return
        with self._lock:
            pending = self._pending
        if pending is not None:
            self._enroll_step(pending, obs)
        has_embeddings, searching = self.hub.face_needs()
        interval = self.settings.search_interval_s if searching else self.settings.confirm_interval_s
        if not has_embeddings or obs.t - self._last_check < interval or not obs.people:
            return
        self._last_check = obs.t
        faces, owned = self._faces(obs)
        for track_id, indices in owned.items():
            if len(indices) != 1:
                continue  # two faces in one head area: no decision
            face = faces[indices[0]]
            if face.size >= self.settings.min_face_px:
                self.hub.apply_face(track_id, self.engine.embed(obs.face_image, face))

    def _faces(self, obs: Observation) -> tuple[list[Face], dict[int, list[int]]]:
        faces = self.engine.detect(obs.face_image)
        areas = {p.track_id: head_area(p, obs.to_face_px, self.keypoint_conf) for p in obs.people}
        return faces, associate(faces, areas)

    # ------------------------------------------------------------ enrolment
    def enroll(self, slot: str, timeout_s: float | None = None, require_single: bool = False) -> dict:
        """Blocks the calling (HTTP) thread until the worker has the samples or gives up.
        On success the averaged embedding is also attached to the slot's templates
        ("attached": true), so this session recognises the person from now on."""
        if self.engine is None:
            return {"ok": False, "reason": "unavailable"}
        track_id = self.hub.track_of(slot)
        if track_id is None:
            return {"ok": False, "reason": "not_tracked"}
        if require_single and self.hub.persons > 1:
            return {"ok": False, "reason": "multiple_people"}
        seconds = timeout_s if timeout_s is not None else self.settings.enroll_seconds
        request = Enrollment(slot, track_id, deadline=time.monotonic() + seconds, require_single=require_single)
        with self._lock:
            if self._pending is not None:
                return {"ok": False, "reason": "busy"}
            self._pending = request
        if not request.done.wait(seconds + 2.0):
            self._finish(request, {"ok": False, "reason": "not_tracked"})  # no frames arrived at all
        result = dict(request.result)
        if result.get("ok"):
            attached = self.hub.add_template(slot, track_id, np.asarray(result["embedding"], dtype=np.float32))
            if not attached:  # the identity broke while summarising: refuse rather than guess
                return {"ok": False, "reason": "not_tracked"}
            result["attached"] = True
        return result

    def _enroll_step(self, e: Enrollment, obs: Observation) -> None:
        if time.monotonic() > e.deadline:
            return self._finish(e, {"ok": False, "reason": "low_quality" if e.saw_face else "no_face"})
        if obs.t - e.last_t < ENROLL_STEP_S:
            return
        e.last_t = obs.t
        # The slot keeps its track through short gaps; once the identity breaks it has none.
        if self.hub.track_of(e.slot) != e.track_id:
            return self._finish(e, {"ok": False, "reason": "not_tracked"})
        if e.require_single and obs.persons > 1:
            return self._finish(e, {"ok": False, "reason": "multiple_people"})
        me = next((p for p in obs.people if p.track_id == e.track_id), None)
        if me is None:
            return
        faces = self.engine.detect(obs.face_image)
        areas = {p.track_id: head_area(p, obs.to_face_px, self.keypoint_conf) for p in obs.people}
        mine = [i for i, f in enumerate(faces) if in_head_area(f, areas[e.track_id])]
        if len(mine) > 1:
            return self._finish(e, {"ok": False, "reason": "multiple_faces"})
        if not mine:
            return
        face = faces[mine[0]]
        others_area = any(in_head_area(face, a) for tid, a in areas.items() if tid != e.track_id)
        touching = any(boxes_touch(face, f) for i, f in enumerate(faces) if i != mine[0])
        if others_area or touching:  # someone else's face is right there: never sample it
            return self._finish(e, {"ok": False, "reason": "multiple_faces"})
        e.saw_face = True
        if face.score < self.settings.detect_score or face.size < self.settings.enroll_min_face_px:
            return
        measured = getattr(self.engine, "embed_measured", None)
        embedding, sharpness = measured(obs.face_image, face) if measured else (self.engine.embed(obs.face_image, face), None)
        if sharpness is not None and sharpness < self.settings.enroll_min_sharpness:
            return  # blurred (moving): not a sample
        e.samples.append((embedding, face.size, face.score))
        if len(e.samples) >= self.settings.enroll_samples:
            self._finish(e, summarize_enrollment(e.samples, self.settings.enroll_consistency,
                                                 self.settings.enroll_pair_consistency))

    def _finish(self, e: Enrollment, result: dict) -> None:
        with self._lock:
            if self._pending is e:
                self._pending = None
        if e.result is None:
            e.result = result
            e.done.set()


def summarize_enrollment(samples: list[tuple[np.ndarray, float, float]], consistency: float,
                         pair_consistency: float | None = None) -> dict:
    """Average the L2-normalised samples; refuse ("inconsistent_samples") if any sample is
    far from the average or from another sample (e.g. the face changed between samples)."""
    embeddings = np.stack([normalize(s[0]) for s in samples])
    mean = normalize(embeddings.mean(axis=0))
    if float(np.min(embeddings @ mean)) < consistency:
        return {"ok": False, "reason": "inconsistent_samples"}
    if pair_consistency is not None and float(np.min(embeddings @ embeddings.T)) < pair_consistency:
        return {"ok": False, "reason": "inconsistent_samples"}
    return {"ok": True, "embedding": [round(float(v), 6) for v in mean],
            "quality": {"samples": len(samples), "faceSize": int(np.median([s[1] for s in samples])),
                        "score": round(float(np.mean([s[2] for s in samples])), 3)},
            "modelVersion": MODEL_VERSION}
