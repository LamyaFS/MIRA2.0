"""Which tracked person is which participant (slots A/B/C).

Per slot:
  identity  unidentified  not confirmed since the participants were set (or after unassign)
            identified    bound to one track, confirmed by face or by staff (supervised)
            uncertain     was identified, then the link broke: needs reconfirmation
  tracking  ok (bound track in this frame) | lost (no bound track in view) | uncertain

Never silently transfer an identity:
  * A bound track missing for longer than TRACK_GRACE_SECONDS, or a NEW track appearing
    where the bound one was last seen while it is missing (box overlap >= nearby_iou,
    or appearing in the very frame the bound track vanished, close to it: a likely
    ID swap), makes the slot uncertain. A new person elsewhere in the image (someone in
    the background) never breaks an identified slot.
    Shorter gaps where ByteTrack itself returns the same ID keep the identity (the
    tracker's own association, its 30-frame buffer); the gap frames feed nothing.
  * An uncertain slot with face templates is re-identified automatically when that
    participant's face (and nobody else's) clearly matches a track (faces.match); without
    templates it waits for staff (assign). Staff reconfirmation refuses when two free
    people are about equally close to where the slot was last seen ("ambiguous").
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
from dataclasses import dataclass, field

import numpy as np

from .faces import match, normalize
from .sources import TrackedPerson

SLOTS = ("A", "B", "C")
TRACK_GRACE_SECONDS = 1.0  # ByteTrack's default buffer: 30 frames at 30 fps
NEARBY_IOU = 0.3
FORGET_TRACK_SECONDS = 5.0


@dataclass(frozen=True)
class IdentitySettings:
    """[identity] in the config. PROVISIONAL: chosen from geometry, not validated with
    MIRA users or cameras."""

    nearby_iou: float = NEARBY_IOU  # a new track overlapping the lost one this much breaks the slot
    swap_distance: float = 0.5  # ... or appearing the frame it vanished, centre within this x its box diagonal
    assign_ambiguity_ratio: float = 1.3  # staff assign: 2nd-nearest free person must be this much farther
    max_templates: int = 10  # face templates kept per slot (enrolment + captures in this session)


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
                 on_break: Callable[[str, str], None] | None = None, settings: IdentitySettings | None = None):
        self.settings = settings or IdentitySettings()
        self.match_threshold = match_threshold
        self.match_margin = match_margin
        self.grace_seconds = grace_seconds
        self.on_break = on_break
        self.slots: dict[str, SlotIdentity] = {}
        self._live: dict[int, TrackedPerson] = {}
        # The camera image is mirrored (mirror check "labels_swapped" -> [camera] swap_left_right).
        self.image_mirrored = False
        self._seen: dict[int, tuple[float, float]] = {}  # track ID -> (first, last) seen
        self._t = 0.0
        self._prev_t: float | None = None  # the previous frame's time (ID-swap rule)
        self._started = False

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
        self._prev_t, self._t, self._started = (self._t if self._started else None), t, True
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
        """While the bound track is missing: a new track where it was (overlapping its last
        box), or one that appeared in the very frame it vanished, close to it (ID swap)."""
        bound = self._bound_tracks()
        last = _centre(s.last_box)
        diagonal = float(np.hypot(s.last_box[2] - s.last_box[0], s.last_box[3] - s.last_box[1]))
        vanished_now = self._prev_t is not None and s.last_seen == self._prev_t
        for tid, p in self._live.items():
            first = self._seen[tid][0]
            if tid in bound or first < s.last_seen:
                continue
            if iou(p.box, s.last_box) >= self.settings.nearby_iou:
                return True
            if vanished_now and first == self._t and \
                    float(np.linalg.norm(_centre(p.box) - last)) <= self.settings.swap_distance * diagonal:
                return True
        return False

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

    def add_template(self, slot: str, track_id: int, embedding: np.ndarray) -> bool:
        """An enrolment captured now from the person bound to `slot` (same track all along)
        becomes one of the slot's face templates at once. Newest kept, max_templates."""
        s = self.slots.get(slot)
        if s is None or s.identity != "identified" or s.track_id != track_id:
            return False
        v = normalize(embedding)[None, :]
        s.embeddings = v if s.embeddings is None else np.concatenate([s.embeddings, v])[-self.settings.max_templates:]
        return True

    def template_count(self, slot: str) -> int:
        s = self.slots.get(slot)
        return 0 if s is None or s.embeddings is None else int(len(s.embeddings))

    # ------------------------------------------------------------ staff actions
    def assign(self, slot: str, image_size: tuple[int, int]) -> str:
        """Supervised (staff confirmed): "ok" | "no_person" | "ambiguous".

        An uncertain slot: the free person nearest where it was last seen. A slot never
        seen: by PLACE when the free people and the unconfirmed slots match one to one
        (A stands on the patients' left as they face MIRA, then B, then C; the dashboard
        says so), because two people side by side are about equally far from the image
        centre. Otherwise the free person nearest the image centre. Refused when the
        second candidate is not clearly farther (assign_ambiguity_ratio): staff then ask
        the others to step aside."""
        bound = self._bound_tracks()
        s = self.slots[slot]
        if s.identity == "identified":
            bound.discard(s.track_id)  # re-pointing a bound slot may pick its own person again
        free = [p for tid, p in self._live.items() if tid not in bound]
        if not free:
            return "no_person"
        others_waiting = any(k != slot and o.identity != "identified" for k, o in self.slots.items())
        if s.identity == "uncertain" and s.last_box is not None:
            # Two patients both unconfirmed may have swapped places: a position cannot tell them
            # apart, so with more than one free person staff first ask the others to step aside
            # (or the patients are re-identified by face).
            if others_waiting and len(free) > 1:
                return "ambiguous"
            reference = _centre(s.last_box)
        else:
            by_place = self._by_place(slot, free)
            if by_place is not None:
                self._bind(s, by_place, "supervised")
                return "ok"
            if len(self.slots) > 1 and len(free) > 1:
                # A group whose free people do not match the waiting slots one to one: someone
                # extra (a bystander) or someone missing. Never guess: ask the others to step aside.
                return "ambiguous"
            reference = np.array(image_size, dtype=float) / 2
        ranked = sorted(free, key=lambda p: float(np.linalg.norm(_centre(p.box) - reference)))
        if len(ranked) > 1:
            d1 = float(np.linalg.norm(_centre(ranked[0].box) - reference))
            d2 = float(np.linalg.norm(_centre(ranked[1].box) - reference))
            if d2 < self.settings.assign_ambiguity_ratio * d1:
                return "ambiguous"
        if s.identity == "identified":
            self._break(s, "reassigned")
        self._bind(s, ranked[0], "supervised")
        return "ok"

    def _by_place(self, slot: str, free: list[TrackedPerson]) -> TrackedPerson | None:
        """The free person standing in this slot's place, when the free people and the
        slots still waiting for a first confirmation match one to one (no bystander, nobody
        missing). Places run from the patients' left: in an un-mirrored camera image their
        left is the image's right (image_mirrored flips that)."""
        waiting = [k for k in SLOTS if k in self.slots
                   and self.slots[k].identity != "identified" and self.slots[k].last_box is None]
        if slot not in waiting or len(free) != len(waiting) or len(free) < 2:
            return None
        order = sorted(free, key=lambda p: float(_centre(p.box)[0]), reverse=not self.image_mirrored)
        return order[waiting.index(slot)]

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


def _centre(box: np.ndarray) -> np.ndarray:
    return (np.asarray(box[:2], dtype=float) + np.asarray(box[2:4], dtype=float)) / 2
