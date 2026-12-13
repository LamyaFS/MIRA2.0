from __future__ import annotations

import logging
import re

from .llm import Llm
from .safety import REST_REPLY, fatigue, red_flag, red_flag_reply, safe_reply

log = logging.getLogger("mira.assistant")

MAX_TEXT = 200
MAX_COMMANDS = 30
ID = re.compile(r"[a-z][a-z-]{1,39}")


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
    return {
        "text": _text(body.get("text"), MAX_TEXT, required=True),
        "screen": _text(body.get("screen"), 40) or "unknown",
        "exercise": _text(body.get("exercise"), 60),
        "set": _count(body.get("set")),
        "sets": _count(body.get("sets")),
        "reps": _count(body.get("reps")),
        "target": _count(body.get("target")),
        "lastScore": None if score is None else round(float(score), 1),
        "status": _text(body.get("status"), 160),
        "commands": parsed,
    }


NOT_CAUGHT = "Sorry, I didn't quite catch that. Could you say it again?"


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower())


def parrots(reply: str, said: str) -> bool:
    heard, answer = set(_words(said)), _words(reply)
    if not answer:
        return False
    return sum(word in heard for word in answer) / len(answer) >= 0.8


def answer(kind: str, command: str | None = None, reply: str | None = None, pause: bool = False,
           report: str | None = None) -> dict:
    return {"kind": kind, "command": command, "reply": reply, "pause": pause, "report": report}


# Safety and fatigue turns are answered with fixed replies and pause the
# exercise. Nothing the patient says is stored (no reports file).
class Assistant:
    def __init__(self, llm: Llm):
        self.llm = llm

    def turn(self, turn: dict) -> dict:
        text = turn["text"]
        category = red_flag(text)
        if category is not None:
            return answer("safety", reply=red_flag_reply(category), pause=True, report=category)
        if fatigue(text):
            return answer("rest", reply=REST_REPLY, pause=True, report="fatigue")
        result = self.llm.ask(text, turn)
        if result is None:
            return answer("none")
        command, reply = result
        if command != "none":
            return answer("command", command=command)
        reply = safe_reply(reply)
        if reply and parrots(reply, text):
            reply = NOT_CAUGHT
        return answer("reply", reply=reply) if reply else answer("none")
