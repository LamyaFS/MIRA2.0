"""Per-slot state (A/B/C) and the hub that routes tracked people to slots.

Every slot has its own context: frame buffer (bout analysis), repetition counters,
joint visibility and set state. Nothing mutable is shared between slots; the models
are shared (one instance each). Frames only reach a slot when its identity is
"identified" and its track is in view (identity.py); otherwise the slot gets an empty
frame (a gap), so no one else's movement is ever counted or analysed for it.

Without participants (the existing single-person kiosk) slot A follows one person as
before: the tracked person kept from the previous frame, else the largest box, with
`persons` = everyone the tracker sees (bouts then refuse "two_people" as before).

Stale data is never shown as live: when the camera service reports that the newest
frame is too old (camera stalled or recovering), every slot reports no visibility,
not ready and no idle time until fresh frames arrive.

Inactivity: while a set is active, each identified slot reports `idleSeconds`, the time
since its person last moved noticeably (any visible joint moving more than
idle_motion_fraction of the person's box height from where it was). PROVISIONAL
threshold, not validated with patients.

EXPERIMENTAL webcam mode (WebcamExperiment, pose_service/lifting.py): with the webcam active
and MotionBERT loaded, each slot also keeps its routed person's 2-D keypoints; bouts, set
verification and the E3/E4/E5 counters use the lifted 3-D estimate, and every such result is
labelled experimental. The Kinect and replay paths do not change.

Only booleans, counts and outcomes leave this module: no coordinates, images or embeddings.
"""

from __future__ import annotations

import logging
import threading
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np

from .identity import IdentityManager
from .lifting import (COCO_SWAP, EXPERIMENTAL_LABEL, LIFTED_REP_EXERCISES, LiftingBuffer, LiveLifter,
                      Pose2DHistory, lift_history)
from .model import JOINT_NAMES, YOLO_KEEP
from .reps import EXERCISES, RepCounters
from .scoring import BoutAnalyzer, FrameBuffer
from .sources import Observation, PoseFrame, TrackedPerson
from .verification import verify_set

log = logging.getLogger("mira.pose.slots")

VISIBILITY_SECONDS = 0.5
VISIBILITY_MIN_FRACTION = 0.5  # a joint is visible if seen in at least half of the last 0.5 s
REP_EXERCISES_2D = ("E1", "E2", "E5")  # E3/E4 measure rotation in depth
SET_MAX_SECONDS = 600.0
NOBODY: frozenset[int] = frozenset()
IDLE_MOTION_FRACTION = 0.06  # of the person's box height; provisional
ASSIGN_REFUSALS = {"no_person": "no_person", "ambiguous": "ambiguous"}


class HubError(Exception):
    """`status` + contract `code` for the HTTP reply."""

    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status = status
        self.code = code


class VisibilitySmoother:
    def __init__(self, seconds: float = VISIBILITY_SECONDS, min_fraction: float = VISIBILITY_MIN_FRACTION):
        self.seconds = seconds
        self.min_fraction = min_fraction
        self._frames: deque[tuple[float, frozenset[int]]] = deque()
        self._all_since: float | None = None
        self._t: float | None = None

    def observe(self, t: float, visible: frozenset[int]) -> None:
        self._t = t
        self._frames.append((t, visible))
        while t - self._frames[0][0] > self.seconds:
            self._frames.popleft()
        if all(self.joints().values()):
            self._all_since = t if self._all_since is None else self._all_since
        else:
            self._all_since = None

    def joints(self) -> dict[str, bool]:
        n = len(self._frames)
        return {name: n > 0 and sum(j in v for _, v in self._frames) / n >= self.min_fraction
                for name, j in zip(JOINT_NAMES, YOLO_KEEP)}

    def ready_for(self) -> float:
        """Seconds that all 12 joints have been visible (0 if not now)."""
        return 0.0 if self._all_since is None else round(self._t - self._all_since, 1)


@dataclass
class SetState:
    exercise: str
    attempt_key: str
    started: float | None
    depth: bool
    active: bool = True
    interrupted: bool = False
    frames: deque = field(default_factory=deque)
    # Experimental webcam mode: the set is verified from the lifted 2-D history (never `frames`).
    experimental: bool = False
    history: Pose2DHistory | None = None
    stopped: float | None = None

    def add(self, frame: PoseFrame) -> None:
        self.frames.append(frame)
        while frame.t - self.frames[0].t > SET_MAX_SECONDS:
            self.frames.popleft()


class MotionTracker:
    """Seconds since the person last moved noticeably (image keypoints, both cameras)."""

    def __init__(self, fraction: float = IDLE_MOTION_FRACTION):
        self.fraction = fraction
        self._ref: dict[int, np.ndarray] = {}
        self.last_move: float | None = None

    def reset(self) -> None:
        self._ref, self.last_move = {}, None

    def observe(self, t: float, person: TrackedPerson) -> None:
        height = float(person.box[3] - person.box[1])
        joints = {j: np.asarray(person.keypoints[j], dtype=float) for j in person.visible if 0 <= j < len(person.keypoints)}
        if self.last_move is None or height <= 0:
            self._ref, self.last_move = joints, t
            return
        common = [j for j in joints if j in self._ref]
        moved = any(float(np.linalg.norm(joints[j] - self._ref[j])) > self.fraction * height for j in common)
        if moved or not common:
            self._ref, self.last_move = joints, t

    def idle(self, now: float | None) -> float | None:
        if self.last_move is None or now is None:
            return None
        return round(max(0.0, now - self.last_move), 1)


class SlotContext:
    def __init__(self, slot: str, reps: RepCounters, analyzer: BoutAnalyzer):
        self.slot = slot
        self.reps = reps
        self.analyzer = analyzer
        self.frames = analyzer.buffer
        self.visibility = VisibilitySmoother()
        self.motion = MotionTracker()
        self.set: SetState | None = None
        self.history: Pose2DHistory | None = None  # experimental webcam mode only
        self.experimental_analyzer: BoutAnalyzer | None = None

    def observe(self, frame: PoseFrame, visible: frozenset[int], depth: bool,
                rep_codes: tuple[str, ...] | None = None) -> None:
        if depth:  # RGB-only frames never reach the activity model or the scorer
            self.frames.add(frame)
        self.reps.observe(frame, rep_codes)
        self.visibility.observe(frame.t, visible)
        if self.set is not None and self.set.active and depth:
            self.set.add(frame)


def make_context_factory(rules, flip_x: bool, scoring_settings, predictors, activity, mira15,
                         lock: threading.Lock) -> Callable[[str], SlotContext]:
    def make(slot: str) -> SlotContext:
        analyzer = BoutAnalyzer(FrameBuffer(), scoring_settings, predictors, activity, flip_x=flip_x, mira15=mira15,
                                lock=lock)
        return SlotContext(slot, RepCounters(rules, flip_x=flip_x), analyzer)
    return make


class WebcamExperiment:
    """EXPERIMENTAL webcam mode: MotionBERT lifting for bouts, sets and E3/E4/E5 counting.
    `enabled` is the staff switch (POST /v1/experimental); a new session turns it on again."""

    def __init__(self, lifter, settings, flip_x: bool, keypoint_conf: float, swap_left_right: bool,
                 scoring_settings, predictors, activity, mira15, lock: threading.Lock):
        self.lifter, self.settings, self.flip_x = lifter, settings, flip_x
        self.keypoint_conf, self.swap = keypoint_conf, swap_left_right
        self.scoring_settings, self.predictors, self.activity, self.mira15 = scoring_settings, predictors, activity, mira15
        self.lock = lock
        self.enabled = True
        self.worker: LiveLifter | None = None

    def keypoints(self, person: TrackedPerson) -> tuple[np.ndarray, np.ndarray]:
        xy = np.asarray(person.keypoints, np.float32)
        conf = np.asarray(person.conf, np.float32)
        conf = np.where(conf >= self.keypoint_conf, conf, 0.0).astype(np.float32)
        if self.swap:  # [camera] swap_left_right, as tracking.planar_joints
            xy, conf = xy[COCO_SWAP], conf[COCO_SWAP]
        return xy, conf

    def analyzer(self, history: Pose2DHistory) -> BoutAnalyzer:
        analyzer = BoutAnalyzer(LiftingBuffer(self.lifter, history, self.flip_x), self.scoring_settings,
                                self.predictors, self.activity, flip_x=self.flip_x, mira15=self.mira15,
                                lock=self.lock)
        analyzer.experimental = True
        return analyzer


def _frame(t: float, person: TrackedPerson | None, persons: int) -> PoseFrame:
    if person is None:
        return PoseFrame(t, persons)
    return PoseFrame(t, persons, dict(person.joints), person.lifted)


class SlotHub:
    def __init__(self, make_context: Callable[[str], SlotContext], identity: IdentityManager, legacy=None,
                 activity: Callable[[np.ndarray], np.ndarray] | None = None, flip_x: bool = False,
                 idle_motion_fraction: float = IDLE_MOTION_FRACTION):
        self.lock = threading.RLock()
        # Camera liveness ({"cameraLive", "frameAgeMs", "cameraState"}), set by the camera
        # service; None (tests, no service) = always live.
        self.liveness: Callable[[], dict] | None = None
        self.idle_motion_fraction = idle_motion_fraction
        self.make_context = make_context
        self.identity = identity
        identity.on_break = self._on_break
        self.legacy = legacy  # slot A's single-person feed (GET /v1/prediction), or None
        self.activity = activity
        self.flip_x = flip_x
        self.contexts: dict[str, SlotContext] = {"A": make_context("A")}
        self.session_key: str | None = None
        self.source: str | None = None
        self.depth = True
        self.persons = 0
        self.latest_t: float | None = None
        self._image_size = (512, 424)
        self._legacy_track: int | None = None
        self.recorder = None  # recorder.SessionRecorder ([recorder] enabled) or None
        self.experiment: WebcamExperiment | None = None  # None: MotionBERT off or not loaded

    # ------------------------------------------------------------ experimental webcam mode
    def experimental_active(self) -> bool:
        e = self.experiment
        return e is not None and e.enabled and self.source == "webcam" and not self.depth

    def start_experiment(self, experiment: WebcamExperiment) -> None:
        """Attach the experiment and start its lifting thread (never the camera thread)."""
        self.experiment = experiment
        experiment.worker = LiveLifter(experiment.lifter, self._lifting_jobs, experiment.settings.window_frames,
                                       self.flip_x)
        experiment.worker.start()

    def set_experimental(self, enabled: bool) -> None:
        with self.lock:
            if self.experiment is not None:
                self.experiment.enabled = bool(enabled)

    def _lifting_jobs(self) -> list:
        with self.lock:
            if not self.experimental_active():
                return []
            jobs = []
            for ctx in self.contexts.values():
                if ctx.history is None:
                    continue

                def feed(frames, ctx=ctx):
                    with self.lock:
                        for f in frames:
                            ctx.reps.observe(f, LIFTED_REP_EXERCISES)
                jobs.append((ctx.history, feed))
            return jobs

    def _observe_2d(self, ctx: SlotContext, t: float, person: TrackedPerson | None) -> None:
        if ctx.history is None:
            ctx.history = Pose2DHistory()
        if person is None:
            ctx.history.add(t, None, None)
        else:
            ctx.history.add(t, *self.experiment.keypoints(person))

    # ------------------------------------------------------------ worker thread
    def update(self, obs: Observation) -> None:
        with self.lock:
            self.persons, self.latest_t, self._image_size = obs.persons, obs.t, obs.image_size
            self.source, self.depth = obs.source, obs.depth
            routed = self.identity.update(obs.t, obs.people)
            experimental = self.experimental_active()
            # Experimental webcam mode: E3/E4/E5 (LIFTED_REP_EXERCISES) are counted by the lifting thread, not from pixels.
            codes = tuple(c for c in EXERCISES if c not in LIFTED_REP_EXERCISES) if experimental else None
            if self.identity.slots:
                frame_a = None
                for slot, ctx in self.contexts.items():
                    person = routed.get(slot)
                    frame = _frame(obs.t, person, 1 if person is not None else 0)
                    ctx.observe(frame, person.visible if person is not None else NOBODY, obs.depth, codes)
                    if experimental:
                        self._observe_2d(ctx, obs.t, person)
                    self._track_motion(slot, ctx, obs.t, person)
                    frame_a = frame if slot == "A" else frame_a
                recorded = {slot: routed.get(slot) for slot in self.contexts}
            else:
                person = self._primary(obs.people)
                frame_a = _frame(obs.t, person, obs.persons)
                self.contexts["A"].observe(frame_a, person.visible if person is not None else NOBODY, obs.depth,
                                           codes)
                if experimental:
                    # more than one person: a gap (bouts refuse "two_people" on the Kinect path too)
                    self._observe_2d(self.contexts["A"], obs.t, person if obs.persons <= 1 else None)
                recorded = {"A": person}
            if self.recorder is not None:  # routed participants only: never a bystander
                self.recorder.observe(obs, recorded, self.session_key)
            if self.legacy is not None:
                self.legacy.observe(frame_a, obs.depth, self.contexts["A"].reps.snapshot(), self._summary())

    def _track_motion(self, slot: str, ctx: SlotContext, t: float, person: TrackedPerson | None) -> None:
        state = self.identity.slots.get(slot)
        if ctx.set is None or not ctx.set.active or state is None or state.identity != "identified":
            ctx.motion.reset()
        elif person is not None:
            ctx.motion.fraction = self.idle_motion_fraction
            ctx.motion.observe(t, person)

    def _primary(self, people: tuple[TrackedPerson, ...]) -> TrackedPerson | None:
        """Single-person mode: keep the same track, else the largest person."""
        if not people:
            self._legacy_track = None
            return None
        person = next((p for p in people if p.track_id == self._legacy_track), None)
        if person is None:
            person = max(people, key=lambda p: float((p.box[2] - p.box[0]) * (p.box[3] - p.box[1])))
            self._legacy_track = person.track_id
        return person

    def _on_break(self, slot: str, why: str) -> None:
        ctx = self.contexts.get(slot)
        if ctx is not None and ctx.set is not None and ctx.set.active:
            ctx.set.interrupted = True
        log.info("slot %s: identity link broken (%s); reconfirmation needed", slot, why)

    def reset(self, source: str | None, depth: bool) -> None:
        """Camera switch or camera failure: tracks, identities, buffers, counters and
        visibility start again. Set records stay for /v1/verify; a running one is
        marked interrupted (the person's identity is no longer continuous)."""
        with self.lock:
            self.identity.reset_tracks()
            old, self.contexts = self.contexts, {slot: self.make_context(slot) for slot in self.contexts}
            for slot, ctx in old.items():
                if ctx.set is not None:
                    ctx.set.interrupted = ctx.set.interrupted or ctx.set.active
                    self.contexts[slot].set = ctx.set
            self.source, self.depth, self.persons, self.latest_t = source, depth, 0, None
            self._legacy_track = None
            if self.legacy is not None:
                self.legacy.reset()

    # ------------------------------------------------------------ participants
    def set_participants(self, session_key: str | None, participants: dict[str, list | None]) -> None:
        with self.lock:
            active = {s for s, c in self.contexts.items() if c.set is not None and c.set.active}
            if active and participants and session_key is not None and session_key == self.session_key:
                # The same session registering again (dashboard reloaded): the sets it
                # opened before can never be stopped (their attempt keys are gone).
                for s in active:
                    self.contexts[s].set.active = False
                    self.contexts[s].set.interrupted = True
                active = set()
            if active and (session_key != self.session_key or not active <= set(participants)):
                raise HubError(409, "set_active")
            if session_key != self.session_key and self.experiment is not None:
                self.experiment.enabled = True  # the staff switch lasts one session; default ON
            if session_key != self.session_key or not participants:
                self.identity.set_participants({})
                self.contexts = {"A": self.make_context("A")}
                self._legacy_track = None
            self.identity.set_participants(participants)
            for slot in participants:
                self.contexts.setdefault(slot, self.make_context(slot))
            for slot in [s for s in self.contexts if s != "A" and s not in participants]:
                del self.contexts[slot]
            self.session_key = session_key if participants else None

    def assign(self, slot: str) -> None:
        """Staff confirmation; works during the slot's active set too (only frames from
        now on feed it; the set stays marked interrupted)."""
        with self.lock:
            self._participant(slot)
            outcome = self.identity.assign(slot, self._image_size)
            if outcome != "ok":
                raise HubError(409, ASSIGN_REFUSALS[outcome])

    def unassign(self, slot: str) -> None:
        with self.lock:
            self._participant(slot)
            self.identity.unassign(slot)

    def is_participant(self, slot: str) -> bool:
        with self.lock:
            return slot in self.identity.slots

    def _participant(self, slot: str) -> SlotContext:
        """The slot's context for sets and verification. Without participants
        (individual session) slot A is the single person, as in _slot_status."""
        if slot in self.identity.slots or (slot == "A" and not self.identity.slots):
            return self.contexts[slot]
        raise HubError(404, "unknown_slot")

    # ------------------------------------------------------------ face runner
    def face_needs(self) -> tuple[bool, bool]:
        with self.lock:
            return self.identity.face_needs()

    def apply_face(self, track_id: int, embedding: np.ndarray) -> None:
        with self.lock:
            self.identity.apply_face(track_id, embedding)

    def track_of(self, slot: str) -> int | None:
        with self.lock:
            return self.identity.track_of(slot)

    def add_template(self, slot: str, track_id: int, embedding: np.ndarray) -> bool:
        with self.lock:
            return self.identity.add_template(slot, track_id, embedding)

    # ------------------------------------------------------------ sets
    def any_set_active(self) -> bool:
        with self.lock:
            return any(c.set is not None and c.set.active for c in self.contexts.values())

    def start_set(self, slot: str, exercise: str, attempt_key: str) -> None:
        with self.lock:
            ctx = self._participant(slot)
            if ctx.set is not None and ctx.set.active:
                if ctx.set.attempt_key == attempt_key:
                    return
                raise HubError(409, "set_active")
            experimental = self.experimental_active()
            if experimental and ctx.history is None:
                ctx.history = Pose2DHistory()
            ctx.set = SetState(exercise, attempt_key, self.latest_t, self.depth, experimental=experimental,
                               history=ctx.history if experimental else None)
            ctx.motion.reset()
            if self.recorder is not None:
                self.recorder.event(self.latest_t, slot, "set_start", exercise)

    def stop_set(self, slot: str, attempt_key: str) -> None:
        with self.lock:
            ctx = self._participant(slot)
            if ctx.set is None or ctx.set.attempt_key != attempt_key:
                raise HubError(409, "unknown_attempt")
            ctx.set.active = False
            ctx.set.stopped = self.latest_t
            if self.recorder is not None:
                self.recorder.event(self.latest_t, slot, "set_stop", ctx.set.exercise)

    def verify(self, slot: str, exercise: str, attempt_key: str, t_from: float | None, t_to: float | None,
               bouts: list[dict]) -> dict:
        with self.lock:
            ctx = self._participant(slot)
            s = ctx.set
            if s is None or s.attempt_key != attempt_key:
                raise HubError(409, "unknown_attempt")
            if s.exercise != exercise:
                raise HubError(400, "invalid_request")
            depth, interrupted = s.depth, s.interrupted
            if s.experimental:
                experiment, history = self.experiment, s.history
                start = max((x for x in (s.started, t_from) if x is not None), default=None)
                end = min((x for x in (s.stopped, t_to) if x is not None), default=self.latest_t)
            else:
                frames = [f for f in s.frames if (t_from is None or f.t >= t_from) and (t_to is None or f.t <= t_to)]
        if s.experimental:
            frames = []
            if experiment is not None and history is not None and start is not None and end is not None and end > start:
                with experiment.lock:  # one model run at a time (shared with the bout analyses)
                    frames = lift_history(experiment.lifter, history, start, end, self.flip_x)
            result = verify_set(exercise, frames, depth=True, interrupted=interrupted, bouts=bouts,
                                activity=self.activity, flip_x=self.flip_x)
            return {"v": 1, "attemptKey": attempt_key, **result, "experimental": True, "label": EXPERIMENTAL_LABEL}
        result = verify_set(exercise, frames, depth=depth, interrupted=interrupted, bouts=bouts,
                            activity=self.activity, flip_x=self.flip_x)
        return {"v": 1, "attemptKey": attempt_key, **result}

    def analyzer_for(self, slot: str) -> BoutAnalyzer | None:
        with self.lock:
            ctx = self.contexts.get(slot)
            if ctx is None:
                return None
            if self.experimental_active():
                if ctx.history is None:
                    ctx.history = Pose2DHistory()
                if ctx.experimental_analyzer is None or ctx.experimental_analyzer.buffer.history is not ctx.history:
                    ctx.experimental_analyzer = self.experiment.analyzer(ctx.history)
                return ctx.experimental_analyzer
            return ctx.analyzer

    # ------------------------------------------------------------ status
    def rep_exercises(self) -> tuple[str, ...]:
        return EXERCISES if self.depth or self.experimental_active() else REP_EXERCISES_2D

    def _live(self) -> dict:
        if self.liveness is None:
            return {"cameraLive": True, "frameAgeMs": None, "cameraState": None, "lowFrameRate": False}
        return self.liveness()

    def _slot_status(self, slot: str, live: bool = True) -> dict:
        ctx = self.contexts[slot]
        state = self.identity.slots.get(slot)
        # slot A without participants: always; never from stale frames
        shown = (state is None or state.identity == "identified") and live
        counts = {code: c.count for code, c in ctx.reps.counters.items()}
        supported = self.rep_exercises()
        return {
            "visibility": ctx.visibility.joints() if shown else None,
            "visibleAll": shown and all(ctx.visibility.joints().values()),
            "readyForSeconds": ctx.visibility.ready_for() if shown else 0.0,
            "reps": {code: (n if code in supported else None) for code, n in counts.items()},
            "repsEpoch": ctx.reps.epoch,
        }

    def _summary(self) -> dict:
        slots = list(self.identity.slots) or ["A"]
        out = {}
        for slot in slots:
            st = self._slot_status(slot)  # the feed is written on fresh frames only
            out[slot] = {"reps": st["reps"], "visibility": st["visibility"]}
        return out

    def status(self) -> dict:
        live = self._live()
        with self.lock:
            slots = []
            for slot in sorted(self.identity.slots):
                state, ctx = self.identity.slots[slot], self.contexts[slot]
                active = ctx.set is not None and ctx.set.active
                idle = ctx.motion.idle(self.latest_t) if active and state.identity == "identified" and \
                    live["cameraLive"] else None
                slots.append({"slot": slot, "identity": state.identity, "method": state.method,
                              "tracking": state.tracking, **self._slot_status(slot, live["cameraLive"]),
                              "setActive": active, "idleSeconds": idle,
                              "faceTemplates": self.identity.template_count(slot)})
            return {"v": 1, "sessionKey": self.session_key, "cameraSource": self.source,
                    "persons": self.persons if live["cameraLive"] else 0, **live, "slots": slots}
