from __future__ import annotations

import logging
import re
import threading
import time
from collections import deque
from collections.abc import Callable

from .safety import ARABIC, fatigue, first_sentences, question_kind, red_flag, red_flag_reply, safe_reply, text_for

log = logging.getLogger("mira.assistant")

MAX_TEXT = 200
MAX_COMMANDS = 30
ID = re.compile(r"[a-z][a-z-]{1,39}")
KEY = re.compile(r"[A-Za-z0-9:,_-]{1,120}")
NAME = re.compile(r"[^\W\d_]{1,30}(?: [^\W\d_]{1,30})?")
EVENTS = {"set_start", "halfway", "last_rep", "set_done", "rest", "wrong_exercise", "position_lost",
          "identity_check", "inactivity", "exercise_done", "session_done"}


class RequestError(ValueError):
    pass


def _text(value, limit: int, required: bool = False) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str) or (required and not value.strip()):
        raise RequestError("expected text")
    return " ".join(value.split())[:limit]


def _count(value) -> int | None:
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 1000:
        raise RequestError("expected a count")
    return value


def _choice(value, allowed, default=None):
    if value is None:
        return default
    if value not in allowed:
        raise RequestError("unexpected value")
    return value


def parse_turn(body: dict) -> dict:
    if not isinstance(body, dict):
        raise RequestError("expected an object")
    commands = body.get("commands") or []
    if not isinstance(commands, list) or len(commands) > MAX_COMMANDS:
        raise RequestError("bad commands")
    parsed = []
    for item in commands:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not ID.fullmatch(item["id"]):
            raise RequestError("bad command")
        parsed.append({"id": item["id"], "does": _text(item.get("does") or item["id"], 80)})
    score = body.get("lastScore")
    if score is not None and (not isinstance(score, (int, float)) or isinstance(score, bool) or not 0 <= score <= 50):
        raise RequestError("bad score")
    mode = _choice(body.get("mode"), ("individual", "group"))
    name = _text(body.get("patientName"), 61)
    if name is not None and not NAME.fullmatch(name):
        name = None
    conversation = body.get("conversation")
    if conversation is not None and (not isinstance(conversation, str) or not KEY.fullmatch(conversation)):
        raise RequestError("bad conversation key")
    return {
        "text": _text(body.get("text"), MAX_TEXT, required=True),
        "screen": _text(body.get("screen"), 40) or "unknown",
        "exercise": _text(body.get("exercise"), 60),
        "exerciseDescription": _text(body.get("exerciseDescription"), 240),
        "set": _count(body.get("set")),
        "sets": _count(body.get("sets")),
        "reps": _count(body.get("reps")),
        "target": _count(body.get("target")),
        "restSeconds": _count(body.get("restSeconds")),
        "exercisesDone": _count(body.get("exercisesDone")),
        "exercisesTotal": _count(body.get("exercisesTotal")),
        "patients": _count(body.get("patients")),
        # A group screen is shared: no name and no score ever reach the model.
        "lastScore": None if score is None or mode == "group" else round(float(score), 1),
        "patientName": None if mode == "group" else name,
        "mode": mode,
        "language": _choice(body.get("language"), ("en", "ar"), None),
        "lastEvent": _choice(body.get("lastEvent"), EVENTS),
        "conversation": conversation,
        "status": _text(body.get("status"), 160),
        "commands": parsed,
    }


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9'؀-ۿ]+", text.lower())


def parrots(reply: str, said: str) -> bool:
    heard, answer = set(_words(said)), _words(reply)
    if not answer:
        return False
    return sum(word in heard for word in answer) / len(answer) >= 0.8


PROMISE = re.compile(r"\b(i'll|i will|i'm going to|let's|let me|i'm ready to)\b.{0,25}\b(start|begin|do|stop|end|wait|skip|go|continue|play)\b|\bsay start\b", re.I)
# Command guard (original design, docs/mira_app_engineering.md 4.3; laptop-tested there, never installed
# on the robot). The 0.5B model picks a screen command for many plain questions ("how many reps do I have
# left" became add-one in 7 of 10 test questions, on the original code too). A command is accepted only
# when the sentence has one of its cue words; otherwise the model is asked again with no commands.
_CUE_WORDS = {
    "start": r"start|begin|go|ready",
    "continue-session": r"continue|start|begin|go on|carry on|resume",
    "finish-session": r"finish|done|complete|end",
    "end-session": r"end|stop|quit|finish",
    "ready": r"ready|start|begin|go|resume|continue",
    "back-to-plan": r"back|plan",
    "skip-exercise": r"skip|next",
    "play-audio": r"read|audio|listen|instructions?|explain",
    "stop-audio": r"stop|quiet|enough",
    "play-video": r"video|show|watch|play|demonstrat\w*",
    "pause-video": r"pause|stop|hold",
    "replay-video": r"replay|again|restart|video",
    "cancel-countdown": r"cancel|wait|stop|not yet|hold",
    "add-one": r"add|count|missed|plus|one more|didn'?t count|forgot",
    "remove-one": r"remove|minus|take (?:away|off)|one less|too many|didn'?t do|subtract",
    "complete-set": r"finish|done|complete|end|stop",
    "complete-exercise": r"finish|done|complete|end",
    "skip-rest": r"skip|next|ready|start|continue|go",
    "next": r"next|continue|go on|move on",
    "finish": r"finish|done|close|end|ok(?:ay)?",
    "yes": r"yes|yeah|yep|sure|ok(?:ay)?|correct|right|please",
    "no": r"no|nope|not|don'?t|cancel",
    "resume": r"fine|better|ok(?:ay)?|good|ready|resume|continue|go on|start",
}
COMMAND_CUES = {cid: re.compile(rf"\b(?:{words})\b", re.I) for cid, words in _CUE_WORDS.items()}


def has_cue(command: str, text: str) -> bool:
    cue = COMMAND_CUES.get(command)
    return cue is None or bool(cue.search(text))


# Kept for older callers and tests.
NOT_CAUGHT = text_for("not_caught", "en")
CANNOT = text_for("cannot", "en")


def answer(kind: str, command: str | None = None, reply: str | None = None, pause: bool = False,
           report: str | None = None, alert: bool = False, language: str = "en", offline: bool = False) -> dict:
    return {"kind": kind, "command": command, "reply": reply, "pause": pause, "report": report,
            "alert": alert, "language": language, "offline": offline}


# MIRA 2.0: progress questions are answered from the dashboard's numbers, never by the language model
# (the 0.5B model said "4 of 10 left" when 6 were left).
PROGRESS = re.compile(r"\bhow many\b.{0,30}\b(left|more|remaining|to go|done|did i|have i done|finished)\b|"
                      r"\b(what|which) set\b|\bhow much (is )?(left|more)\b|\bam i (nearly|almost) (done|there|finished)\b",
                      re.I)
PROGRESS_AR = re.compile(r"كم (باقي|تبقى|بقي|متبقي|عدد|تكرار|مره|مجموعه)|باقي كم")


EXPLAIN = re.compile(r"\bhow (do|should|can) i (do|perform|make)\b|\bhow (is|does) (this|it|the exercise) (done|go|work)\b|"
                     r"\b(explain|describe)\b.{0,20}\b(exercise|this|it)\b|\bwhat (do|should) i (do|have to do)\b", re.I)
EXPLAIN_AR = re.compile(r"كيف (اسوي|اسويه|اسويها|اعمل|اعملها|اسوى)|اشرح|وش اسوي|ايش اسوي")


def progress_reply(turn: dict, language: str) -> str | None:
    reps, target, set_no, sets = turn.get("reps"), turn.get("target"), turn.get("set"), turn.get("sets")
    rest = turn.get("restSeconds")
    if rest:
        return (f"Rest for {rest} more seconds." if language == "en" else f"استرح {rest} ثانية أخرى.")
    if reps is None or not target:
        if turn.get("mode") == "group":
            # Shared screen: each patient's count is shown by their letter, never read out by name.
            return ("Your count is on the screen next to your letter." if language == "en"
                    else "عدد تكراراتك ظاهر على الشاشة بجانب حرفك.")
        return None
    left = max(target - reps, 0)
    if language == "ar":
        text = f"أنهيت {reps} من {target} تكرارات، باقي {left}."
        return text + (f" هذه المجموعة {set_no} من {sets}." if set_no and sets else "")
    text = (f"You have done {reps} of {target}, so {left} to go." if left else f"That's all {target}, well done.")
    return text + (f" This is set {set_no} of {sets}." if set_no and sets else "")


class Memory:
    """Short conversation memory per session (in memory only, never on disk): the last few
    patient/MIRA exchanges, forgotten after `minutes` of silence or when the session ends."""

    def __init__(self, turns: int = 4, minutes: float = 10.0, clock: Callable[[], float] = time.monotonic):
        self.turns, self.seconds, self._clock = turns, minutes * 60.0, clock
        self._lock = threading.Lock()
        self._items: dict[str, tuple[float, deque]] = {}

    def get(self, key: str | None) -> list[tuple[str, str]]:
        if not key or self.turns == 0:
            return []
        now = self._clock()
        with self._lock:
            for k in [k for k, (at, _) in self._items.items() if now - at > self.seconds]:
                del self._items[k]
            item = self._items.get(key)
            return list(item[1]) if item else []

    def add(self, key: str | None, said: str, replied: str) -> None:
        if not key or self.turns == 0:
            return
        with self._lock:
            _, items = self._items.get(key, (0.0, deque(maxlen=self.turns)))
            items.append((said, replied))
            self._items[key] = (self._clock(), items)
            while len(self._items) > 20:  # a handful of sessions at most
                del self._items[min(self._items, key=lambda k: self._items[k][0])]

    def forget(self, key: str | None) -> None:
        with self._lock:
            self._items.pop(key or "", None)


def detect_language(text: str, preferred: str | None, default: str) -> str:
    if ARABIC.search(text):
        return "ar"
    return preferred or default


# Safety and fatigue turns are answered with fixed replies, pause the exercise and raise a staff
# alert (safety). Nothing the patient says is stored on disk (no reports file).
class Assistant:
    def __init__(self, llm, memory: Memory | None = None, language: str = "en"):
        self.llm = llm
        self.memory = memory or Memory()
        self.language = language

    def turn(self, turn: dict) -> dict:
        text = turn["text"]
        language = detect_language(text, turn.get("language"), self.language)
        category = red_flag(text)
        if category is not None:
            return answer("safety", reply=red_flag_reply(category, language), pause=True, report=category,
                          alert=True, language=language)
        if fatigue(text):
            return answer("rest", reply=text_for("rest", language), pause=True, report="fatigue", language=language)
        if PROGRESS.search(text) or (ARABIC.search(text) and PROGRESS_AR.search(text)):
            reply = progress_reply(turn, language)
            if reply:
                return answer("reply", reply=reply, language=language)
        kind = question_kind(text)
        if kind is not None:
            return answer("reply", reply=text_for(kind, language), language=language)
        if turn.get("exerciseDescription") and (EXPLAIN.search(text) or (ARABIC.search(text) and EXPLAIN_AR.search(text))):
            # How to do the exercise: the therapist-approved description, word for word.
            return answer("reply", reply=first_sentences(turn["exerciseDescription"]), language=language)
        context = {**turn, "language": language, "history": self.memory.get(turn.get("conversation"))}
        result = self.llm.ask(text, context)
        if result is None:
            # The language model is down or too slow: a short fixed reply (MIRA 2.0 dashboards send a
            # conversation key) instead of silence; exact voice commands keep working without it.
            if turn.get("conversation"):
                return answer("reply", reply=text_for("offline", language), language=language, offline=True)
            return answer("none", language=language)
        if result[0] != "none" and not has_cue(result[0], text):
            log.info("command guard: %s has no cue word; asking again without commands", result[0])
            result = self.llm.ask(text, {**context, "commands": []}) or ("none", "", "none")
        command, reply = result[0], result[1]
        concern = result[2] if len(result) > 2 else "none"
        if concern != "none":
            # The model noticed a health concern the keyword lists missed: same fixed reply and alert.
            return answer("safety", reply=red_flag_reply(concern, language), pause=True, report=concern,
                          alert=True, language=language)
        if command != "none":
            return answer("command", command=command, language=language)
        reply = safe_reply(reply, allowed_score=turn.get("lastScore"))
        if reply and parrots(reply, text):
            reply = text_for("not_caught", language)
        elif reply and PROMISE.search(reply) and not turn["commands"]:
            reply = turn["status"] or text_for("cannot", language)
        if reply:
            self.memory.add(turn.get("conversation"), text, reply)
            return answer("reply", reply=reply, language=language)
        return answer("none", language=language)
