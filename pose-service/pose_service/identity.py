"""Which tracked person is which participant (slots A/B/C).

Per slot:
  identity  unidentified  not confirmed since the participants were set (or after unassign)
            identified    bound to one track, confirmed by face or by staff (supervised)
            uncertain     was identified, then the link broke: needs reconfirmation
  tracking  ok (bound track in this frame) | lost (no bound track in view) | uncertain

Never silently transfer an identity:
  * A bound track missing for longer than TRACK_GRACE_SECONDS, or a NEW track appearing
    where the bound one was last seen while it is missing, makes the slot uncertain.
    Shorter gaps where ByteTrack itself returns the same ID keep the identity (the
    tracker's own association, its 30-frame buffer); the gap frames feed nothing.
  * A face binds a track only to a participant whose embeddings match it clearly
    (faces.match). A face matching ANOTHER participant than the bound slot breaks the
    binding; a face matching nobody does not (faces turn away) but confirms nothing.
  * Two live tracks matching the same participant: that slot becomes uncertain.
  * People not bound to a slot (unknown, not enrolled, not a participant) feed nothing;
    only their track ID's first/last-seen time is kept, and dropped when the track ends.
Every break of an identified slot is reported (on_break) so an active set is marked
as interrupted.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from .faces import match, normalize
from .sources import TrackedPerson

SLOTS = ("A", "B", "C")
TRACK_GRACE_SECONDS = 1.0  # ByteTrack's default buffer: 30 frames at 30 fps
NEARBY_IOU = 0.3
FORGET_TRACK_SECONDS = 5.0


@dataclass
class SlotIdentity:
    slot: str
    embeddings: np.ndarray | None  # (n, 128) L2-normalised; None = supervised assignment only
    identity: str = "unidentified"
    method: str | None = None  # face | supervised
    track_id: int | None = None
    last_box: np.ndarray | None = None
    last_seen: float | None = None
    in_view: bool = False

    @property
    def tracking(self) -> str:
        if self.identity == "uncertain":
            return "uncertain"
        return "ok" if self.identity == "identified" and self.in_view else "lost"


def iou(a: np.ndarray, b: np.ndarray) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return float(inter / union) if union > 0 else 0.0


class IdentityManager:
    def __init__(self, match_threshold: float, match_margin: float, grace_seconds: float = TRACK_GRACE_SECONDS,
                 on_break: Callable[[str, str], None] | None = None):
        self.match_threshold = match_threshold
        self.match_margin = match_margin
        self.grace_seconds = grace_seconds
        self.on_break = on_break
        self.slots: dict[str, SlotIdentity] = {}
        self._live: dict[int, TrackedPerson] = {}
        self._seen: dict[int, tuple[float, float]] = {}  # track ID -> (first, last) seen
        self._t = 0.0

    # ------------------------------------------------------------ participants
    def set_participants(self, embeddings: dict[str, np.ndarray | None]) -> None:
        """Keeps the state of slots that stay; new slots start unidentified."""
        kept = {s: self.slots[s] for s in embeddings if s in self.slots}
        self.slots = {}
        for slot, e in embeddings.items():
            state = kept.get(slot) or SlotIdentity(slot, None)
            state.embeddings = None if e is None else np.stack([normalize(v) for v in e])
            self.slots[slot] = state

    def reset_tracks(self) -> None:
        """Camera switch: every binding goes; participants and embeddings stay."""
        for s in self.slots.values():
            s.identity, s.method, s.track_id, s.last_box, s.last_seen, s.in_view = "unidentified", None, None, None, None, False
        self._live.clear()
        self._seen.clear()

    # ------------------------------------------------------------ per frame
    def update(self, t: float, people: tuple[TrackedPerson, ...]) -> dict[str, TrackedPerson | None]:
        """The person feeding each slot in this frame (None: nothing to feed)."""
        self._t = t
        self._live = {p.track_id: p for p in people}
        for tid in self._live:
            first = self._seen.get(tid, (t, t))[0]
            self._seen[tid] = (first, t)
        self._seen = {tid: seen for tid, seen in self._seen.items() if t - seen[1] <= FORGET_TRACK_SECONDS}

        out: dict[str, TrackedPerson | None] = {}
        for s in self.slots.values():
            s.in_view = False
            out[s.slot] = None
            if s.identity != "identified":
                continue
            person = self._live.get(s.track_id)
            if person is not None:
                s.last_box, s.last_seen, s.in_view = person.box, t, True
                out[s.slot] = person
            elif t - s.last_seen > self.grace_seconds:
                self._break(s, "track_lost")
            elif self._new_track_near(s):
                self._break(s, "new_track_nearby")
        return out

    def _new_track_near(self, s: SlotIdentity) -> bool:
        bound = self._bound_tracks()
        return any(tid not in bound and self._seen[tid][0] >= s.last_seen and iou(p.box, s.last_box) >= NEARBY_IOU
                   for tid, p in self._live.items())

    def _bound_tracks(self) -> set[int]:
        return {s.track_id for s in self.slots.values() if s.identity == "identified"}

    def _bind(self, s: SlotIdentity, person: TrackedPerson, method: str) -> None:
        s.identity, s.method, s.track_id = "identified", method, person.track_id
        s.last_box, s.last_seen, s.in_view = person.box, self._t, True

    def _break(self, s: SlotIdentity, why: str, identity: str = "uncertain") -> None:
        was_identified = s.identity == "identified"
        s.identity, s.method, s.track_id, s.in_view = identity, None, None, False
        if was_identified and self.on_break is not None:
            self.on_break(s.slot, why)

    # ------------------------------------------------------------ face results
    def apply_face(self, track_id: int, embedding: np.ndarray) -> None:
        person = self._live.get(track_id)
        if person is None:
            return
        enrolled = {slot: s.embeddings for slot, s in self.slots.items() if s.embeddings is not None}
        found = match(normalize(embedding), enrolled, self.match_threshold, self.match_margin)
        bound = next((s for s in self.slots.values() if s.identity == "identified" and s.track_id == track_id), None)
        if bound is not None:
            if found is not None and found != bound.slot:
                self._break(bound, "face_mismatch")
            return
        if found is None:
            return  # unknown person: nothing kept
        target = self.slots[found]
        if target.identity == "identified":
            if target.track_id in self._live:
                return self._break(target, "face_duplicate")  # two people match one participant
            self._break(target, "track_changed")  # same person, new track: still an interruption
        self._bind(target, person, "face")

    # ------------------------------------------------------------ staff actions
    def assign(self, slot: str, image_size: tuple[int, int]) -> bool:
        """Supervised: the unassigned person nearest the image centre goes to `slot`."""
        bound = self._bound_tracks()
        free = [p for tid, p in self._live.items() if tid not in bound]
        if not free:
            return False
        centre = np.array(image_size, dtype=float) / 2
        person = min(free, key=lambda p: float(np.linalg.norm((p.box[:2] + p.box[2:]) / 2 - centre)))
        s = self.slots[slot]
        if s.identity == "identified":
            self._break(s, "reassigned")
        self._bind(s, person, "supervised")
        return True

    def unassign(self, slot: str) -> None:
        self._break(self.slots[slot], "unassigned", identity="unidentified")

    # ------------------------------------------------------------ queries
    def track_of(self, slot: str) -> int | None:
        s = self.slots.get(slot)
        return s.track_id if s is not None and s.identity == "identified" else None

    def face_needs(self) -> tuple[bool, bool]:
        """(anyone has a face enrolment, someone enrolled is not identified yet)."""
        enrolled = [s for s in self.slots.values() if s.embeddings is not None]
        return bool(enrolled), any(s.identity != "identified" for s in enrolled)
