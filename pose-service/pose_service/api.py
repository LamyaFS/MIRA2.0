"""The MIRA 2.0 control routes (docs/mira2/CONTRACT.md section 2): request bodies are
validated strictly here (known keys only, bounded sizes), then handed to the camera
service, the slot hub and the face runner. server.py does the HTTP checks.

Replies carry only states, counts, outcomes and (enrolment only) the averaged face
embedding the kiosk asked for. Nothing here is logged per request.
"""

from __future__ import annotations

import math
import re
import threading

from .scoring import CHECK_RESULTS, EXERCISES
from .slots import HubError

SLOTS = ("A", "B", "C")
CAMERAS = ("kinect_v2", "webcam")
EMBEDDING_SIZE = 128
MAX_EMBEDDINGS = 10  # per participant
MAX_BOUTS = 100
KEY = re.compile(r"[A-Za-z0-9._:-]{1,100}")
SESSION_KEY = re.compile(r"[\x21-\x7e]{1,200}")
VERIFY_WAIT_SECONDS = 15.0


def _bad() -> HubError:
    return HubError(400, "invalid_request")


def _keys(body: dict, required: set[str], optional: set[str] = frozenset()) -> None:
    if not required <= set(body) or set(body) - required - optional:
        raise _bad()


def _slot(value) -> str:
    if value not in SLOTS:
        raise _bad()
    return value


def _number(value) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise _bad()
    return float(value)


def _key(value, pattern=KEY) -> str:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise _bad()
    return value


def _embeddings(value) -> list | None:
    if value is None:
        return None
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_EMBEDDINGS:
        raise _bad()
    out = []
    for vector in value:
        if not isinstance(vector, list) or len(vector) != EMBEDDING_SIZE:
            raise _bad()
        numbers = [_number(v) for v in vector]
        if not any(numbers):
            raise _bad()
        out.append(numbers)
    return out


def _bouts(value) -> list[dict]:
    if not isinstance(value, list) or len(value) > MAX_BOUTS:
        raise _bad()
    out = []
    for bout in value:
        check = bout.get("check") if isinstance(bout, dict) else None
        if not isinstance(check, dict) or check.get("result") not in CHECK_RESULTS:
            raise _bad()
        detected, confidence = check.get("detected"), check.get("confidence")
        if detected is not None and detected not in EXERCISES:
            raise _bad()
        if confidence is not None and not 0.0 <= _number(confidence) <= 1.0:
            raise _bad()
        out.append({"check": {"result": check["result"], "detected": detected, "confidence": confidence}})
    return out


REPLAY_ACTIONS = ("select", "play", "pause", "restart")
RECORDING_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,39}(/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}){1,2}")


class Control:
    def __init__(self, cameras, hub, faces=None, lock: threading.Lock | None = None, deck=None):
        self.deck = deck  # replay.ReplayDeck (testing) or None: [replay] / [recorder] not configured
        self.cameras = cameras  # service.CameraService
        self.hub = hub  # slots.SlotHub
        self.faces = faces  # faces.FaceRunner or None (no face models)
        self.lock = lock or threading.Lock()  # shared with every slot's BoutAnalyzer: one model run at a time

    def analyzer_for(self, slot: str):
        return self.hub.analyzer_for(slot)

    def get(self, path: str) -> dict | None:
        if path == "/v1/cameras":
            return self.cameras.cameras()
        if path == "/v1/participants":
            return self.hub.status()
        if path == "/v1/replay":
            return self._replay_view()
        if path == "/v1/experimental":
            return self.experimental_view()
        return None

    def experimental_view(self) -> dict:
        """EXPERIMENTAL webcam mode: state + the offline evaluation's per-exercise reliability
        (aggregates only, evaluation/webcam3d/results/summary.json)."""
        from .lifting import reliability  # noqa: PLC0415

        e = self.hub.experiment
        return {**reliability(), "loaded": e is not None, "enabled": bool(e is not None and e.enabled),
                "active": self.hub.experimental_active(),
                "liftMs": e.worker.stats.get("liftMs") if e is not None and e.worker is not None else None}

    def _replay_view(self) -> dict:
        if self.deck is None or not self.deck.sources():
            return {"v": 1, "configured": False, "recordings": [], "status": None}
        status = self.deck.status(self.cameras.active)
        status["slotRecordings"] = self._slot_recordings(status) if status["active"] else {}
        return {"v": 1, "configured": True, "recordings": self.deck.catalogue(), "status": status}

    def _slot_recordings(self, status: dict) -> dict:
        """Which recording each slot is following (for the test label of its sets).
        KIMORE group replay: recording n is track n (replay.py)."""
        ids = status["recordings"]
        if len(ids) == 1:
            return {slot: ids[0] for slot in SLOTS}
        out = {}
        for slot in SLOTS:
            track = self.hub.track_of(slot)
            if track is not None and 1 <= track <= len(ids):
                out[slot] = ids[track - 1]
        return out

    def _replay(self, body: dict) -> tuple[int, dict]:
        from .replay import ReplayError  # noqa: PLC0415

        _keys(body, {"action"}, {"recording", "loop"})
        action, loop = body["action"], body.get("loop")
        if action not in REPLAY_ACTIONS or (loop is not None and not isinstance(loop, bool)):
            raise _bad()
        if self.deck is None or not self.deck.sources():
            raise HubError(409, "replay_unavailable")
        if action == "select":
            ids = body.get("recording")
            ids = [ids] if isinstance(ids, str) else ids
            if not isinstance(ids, list) or not all(isinstance(i, str) and RECORDING_ID.fullmatch(i) for i in ids):
                raise _bad()
            if self.hub.any_set_active():  # the camera-switch rule, before the selection changes
                raise HubError(409, "set_active")
            try:
                source = self.deck.choose(ids, True if loop is None else loop)
            except ReplayError as error:
                raise HubError(error.status, error.code) from error
            self.cameras.select(source)
            return 200, self._replay_view()
        if "recording" in body:
            raise _bad()
        if self.cameras.active not in self.deck.sources():
            raise HubError(409, "replay_not_active")
        self.deck.transport.command(action, loop)
        return 200, self._replay_view()

    def post(self, path: str, body: dict) -> tuple[int, dict]:
        """(status, reply); HubError for refusals."""
        if path == "/v1/camera":
            _keys(body, {"source"})
            if body["source"] not in CAMERAS:
                raise _bad()
            return 200, self.cameras.select(body["source"])
        if path == "/v1/participants":
            return self._participants(body)
        if path == "/v1/replay":
            return self._replay(body)
        if path == "/v1/assign":
            _keys(body, {"slot", "method"})
            if body["method"] != "supervised":
                raise _bad()
            self.hub.assign(_slot(body["slot"]))
            return 200, self.hub.status()
        if path == "/v1/unassign":
            _keys(body, {"slot"})
            self.hub.unassign(_slot(body["slot"]))
            return 200, self.hub.status()
        if path == "/v1/enroll/capture":
            _keys(body, {"slot"}, {"requireSinglePerson"})
            slot = _slot(body["slot"])
            single = body.get("requireSinglePerson", False)
            if not isinstance(single, bool):
                raise _bad()
            if not self.hub.is_participant(slot):
                raise HubError(404, "unknown_slot")
            if self.faces is None:
                return 200, {"ok": False, "reason": "unavailable"}
            result = self.faces.enroll(slot, require_single=single)
            if result.get("reason") == "busy":
                raise HubError(409, "busy")
            return 200, result
        if path == "/v1/set/start":
            _keys(body, {"slot", "exercise", "attemptKey"})
            if body["exercise"] not in EXERCISES:
                raise _bad()
            self.hub.start_set(_slot(body["slot"]), body["exercise"], _key(body["attemptKey"]))
            return 200, {"ok": True}
        if path == "/v1/set/stop":
            _keys(body, {"slot", "attemptKey"})
            self.hub.stop_set(_slot(body["slot"]), _key(body["attemptKey"]))
            return 200, {"ok": True}
        if path == "/v1/verify":
            return self._verify(body)
        if path == "/v1/experimental":
            # Staff switch (kiosk, admin PIN): the experimental webcam mode for this session.
            _keys(body, {"enabled"})
            if not isinstance(body["enabled"], bool):
                raise _bad()
            if self.hub.experiment is None:
                raise HubError(409, "experimental_unavailable")
            if self.hub.any_set_active():
                raise HubError(409, "set_active")
            self.hub.set_experimental(body["enabled"])
            return 200, self.experimental_view()
        raise HubError(404, "not_found")

    def _participants(self, body: dict) -> tuple[int, dict]:
        _keys(body, {"participants"}, {"sessionKey"})
        participants = body["participants"]
        if not isinstance(participants, list) or len(participants) > len(SLOTS):
            raise _bad()
        parsed: dict[str, list | None] = {}
        for p in participants:
            if not isinstance(p, dict):
                raise _bad()
            _keys(p, {"slot"}, {"embeddings"})
            slot = _slot(p["slot"])
            if slot in parsed:
                raise _bad()
            parsed[slot] = _embeddings(p.get("embeddings"))
        session_key = None
        if parsed:  # clearing ({"participants": []}) needs no session key
            session_key = _key(body.get("sessionKey"), SESSION_KEY)
        self.hub.set_participants(session_key, parsed)
        return 200, self.hub.status()

    def _verify(self, body: dict) -> tuple[int, dict]:
        _keys(body, {"slot", "exercise", "attemptKey"}, {"from", "to", "bouts"})
        if body["exercise"] not in EXERCISES:
            raise _bad()
        t_from = None if body.get("from") is None else _number(body["from"])
        t_to = None if body.get("to") is None else _number(body["to"])
        if t_from is not None and t_to is not None and t_to <= t_from:
            raise _bad()
        bouts = _bouts(body.get("bouts", []))
        if not self.lock.acquire(timeout=VERIFY_WAIT_SECONDS):
            raise HubError(429, "busy")
        try:
            return 200, self.hub.verify(_slot(body["slot"]), body["exercise"], _key(body["attemptKey"]),
                                        t_from, t_to, bouts)
        finally:
            self.lock.release()
