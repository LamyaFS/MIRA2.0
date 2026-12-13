from __future__ import annotations

import re

RED_FLAGS: tuple[tuple[str, str], ...] = (
    ("chest", r"\bchest\b|\bheart\b|\bpalpitation"),
    ("breathing", r"can'?t breathe|cannot breathe|short of breath|out of breath|breathless|hard to breathe"
                  r"|trouble breathing|difficult(y)? breathing"),
    ("dizzy", r"\bdizz|light ?headed|\bfaint|\bspinning\b|black(ing)? out|\bvertigo\b"),
    ("pain", r"\bpain|\bhurts?\b|\bhurting\b|\bache|\baching\b|\bsore\b|\binjur|\bpulled\b|\bsprain|\bcramp"),
    ("nausea", r"\bnause|\bsick\b|\bvomit|throw(ing)? up"),
    ("fall", r"\bfell\b|\bfall(en)? down\b|\bfallen\b|\bslipped\b"),
    ("numbness", r"\bnumb|\btingl|pins and needles"),
)

FATIGUE = (r"\btired\b|\bexhaust|\bfatigue|\bworn out\b|\bweak\b|need (a )?(break|rest)|take (a )?(break|rest)"
           r"|\bthirsty\b|\bwater\b|\bdrink\b|too hard|can'?t do (it|this|more|any more)|\bsweat")

URGENT = {"chest", "breathing"}

# Nothing is recorded for the therapist, so the replies never say it was "noted".
URGENT_REPLY = "Please stop now and sit down. If you have chest pain or can't breathe, call for help right away."
STOP_REPLY = ("Let's stop and rest. Please sit down if you need to, and tell your physiotherapist if it doesn't "
              "go away.")
REST_REPLY = ("Let's take a short rest. Have a sip of water, and tell your physiotherapist if you keep "
              "feeling this way.")


def normalize(text: str) -> str:
    text = text.lower().replace("’", "'")
    return " ".join(re.sub(r"[^a-z' ]+", " ", text).split())


def red_flag(text: str) -> str | None:
    plain = normalize(text)
    for category, pattern in RED_FLAGS:
        if re.search(pattern, plain):
            return category
    return None


def fatigue(text: str) -> bool:
    return re.search(FATIGUE, normalize(text)) is not None


def red_flag_reply(category: str) -> str:
    return URGENT_REPLY if category in URGENT else STOP_REPLY


BLOCKED_REPLY = re.compile(r"medic|\bpill|\btablet|\bdose|\bmg\b|ibuprofen|paracetamol|aspirin|diagnos|\bice\b"
                           r"|painkiller|pain ?relie|\bdrug|prescri|\bcream\b|\bgel\b|massage|\bbrace\b"
                           r"|\bheat\b|stretch harder|push through|ignore the pain", re.IGNORECASE)


def safe_reply(reply: str, max_chars: int = 220) -> str | None:
    text = " ".join(str(reply).split())
    if not text or BLOCKED_REPLY.search(text):
        return None
    if len(text) > max_chars:
        cut = text[:max_chars]
        end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
        text = cut[: end + 1] if end > 0 else cut.rsplit(" ", 1)[0] + "."
    return text
