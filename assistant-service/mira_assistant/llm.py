"""The local language model (llama.cpp `llama-server`, OpenAI-compatible, on 127.0.0.1), as in the
original MIRA: Qwen2.5-0.5B-Instruct with a JSON schema {command, reply}. MIRA 2.0 adds a
`concern` field (health concerns the keyword lists miss get the fixed safety reply), the reply
language (English or Arabic), group sessions (no names or scores on a shared screen) and a short
conversation memory. Nothing the patient says is logged."""

from __future__ import annotations

import json
import logging
import urllib.request
from collections.abc import Callable
from typing import NamedTuple

log = logging.getLogger("mira.assistant.llm")

CONCERNS = ["none", "pain", "dizzy", "breathing", "chest", "nausea", "fall", "numbness", "unwell"]

SYSTEM = (
    "You are MIRA, a friendly physiotherapy robot guiding a patient through prescribed exercises. "
    "The transcript may have speech recognition mistakes. "
    "Choose a command only when the patient clearly asks for that action, even in other words; then set "
    "command to its id and reply to \"\". Questions, chat, feelings and anything unclear are not commands: "
    "set command to \"none\" and always reply warmly in one short sentence (two at most). "
    "Never say you are doing something unless you chose its command. If no command can do what the patient "
    "asks, say so kindly and use the screen information to tell them what they can do. "
    "Never repeat the patient's words back. "
    "Never give medical or medication advice and never diagnose; for health concerns tell them to stop and "
    "talk to their physiotherapist. Never change, add or skip sets, repetitions or exercises, and never "
    "contradict the therapist's plan. Never invent scores or results; never mention scores at all unless the "
    "screen information gives one. If unsure, ask them to repeat. "
    "If the patient mentions pain, dizziness, breathing trouble, chest discomfort, nausea, a fall, numbness "
    "or feeling unwell, set concern to that kind; otherwise concern is \"none\"."
)

LANGUAGE_RULE = {
    "en": "Reply in English.",
    "ar": "Reply in simple Modern Standard Arabic, short and friendly, even if the patient mixes in English.",
}

GROUP_RULE = ("This is a GROUP session: several patients share the screen. Address people only as "
              "'Patient A', 'Patient B' or 'Patient C' if needed, never by name, and never mention any "
              "score or result.")

EXAMPLES = [
    ("Screen: exercise instructions\nExercise: Squat\nScreen commands (id: what it does):\n- ready: the patient is ready: start this exercise\n- play-video: play the demonstration video\n\nDecide the command or reply.\nPatient said: \"okay let's do this one\"",
     {"command": "ready", "reply": "", "concern": "none"}),
    ("Screen: robot idle screen\nOn screen: Today's session is complete. Well done!\nScreen commands: none\n\nDecide the command or reply.\nPatient said: \"can we start the session\"",
     {"command": "none", "reply": "Today's session is already done, well done! Your next one will be ready soon.", "concern": "none"}),
    ("Screen: session plan\nScreen commands (id: what it does):\n- continue-session: start or continue the exercise session\n\nDecide the command or reply.\nPatient said: \"okay now\"",
     {"command": "none", "reply": "Take your time. Just say start when you are ready.", "concern": "none"}),
]

REST_TASK = (
    "The patient says they feel tired or thirsty. Set command to \"none\" and reply kindly in at most two "
    "short sentences: suggest a short rest and a sip of water, and suggest telling their physiotherapist if "
    "it keeps happening."
)


class LlmAnswer(NamedTuple):
    command: str
    reply: str
    concern: str = "none"


def http_post_json(url: str, payload: dict, timeout: float) -> dict:
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
        return json.loads(response.read().decode("utf-8"))


def describe(context: dict) -> str:
    """The screen information for the model. A group screen is shared: no name, no score."""
    group = context.get("mode") == "group"
    lines = [f"Screen: {context.get('screen') or 'unknown'}"]
    if group:
        lines.append(f"Session: group of {context.get('patients') or 'several'} patients")
    elif context.get("mode") == "individual":
        name = context.get("patientName")
        lines.append(f"Session: individual, patient {name}" if name else "Session: individual")
    if context.get("status"):
        lines.append(f"On screen: {context['status']}")
    if context.get("exercise"):
        lines.append(f"Exercise: {context['exercise']}")
    if context.get("exerciseDescription"):
        lines.append(f"How it is done: {context['exerciseDescription']}")
    if context.get("set") and context.get("sets"):
        lines.append(f"Set {context['set']} of {context['sets']}")
    if context.get("reps") is not None and context.get("target"):
        lines.append(f"Repetitions in this set: {context['reps']} of {context['target']}")
    if context.get("restSeconds"):
        lines.append(f"Rest: {context['restSeconds']} seconds left")
    if context.get("exercisesTotal"):
        lines.append(f"Exercises done: {context.get('exercisesDone') or 0} of {context['exercisesTotal']}")
    if context.get("lastEvent"):
        lines.append(f"Just happened: {context['lastEvent'].replace('_', ' ')}")
    if context.get("lastScore") is not None and not group:
        lines.append(f"Last AI movement score: {context['lastScore']} out of 50")
    commands = context.get("commands") or []
    if commands:
        lines.append("Screen commands (id: what it does):")
        lines.extend(f"- {c['id']}: {c['does']}" for c in commands)
    else:
        lines.append("Screen commands: none")
    return "\n".join(lines)


def schema(command_ids: list[str]) -> dict:
    return {
        "type": "object",
        "properties": {
            "command": {"type": "string", "enum": ["none", *command_ids]},
            "reply": {"type": "string"},
            "concern": {"type": "string", "enum": CONCERNS},
        },
        "required": ["command", "reply", "concern"],
        "additionalProperties": False,
    }


def system_prompt(context: dict) -> str:
    parts = [SYSTEM, LANGUAGE_RULE.get(context.get("language") or "en", LANGUAGE_RULE["en"])]
    if context.get("mode") == "group":
        parts.append(GROUP_RULE)
    return " ".join(parts)


def user_prompt(text: str, context: dict, rest: bool) -> str:
    task = REST_TASK if rest else "Decide the command or reply."
    shown = {**context, "commands": [] if rest else context.get("commands")}
    return f"{describe(shown)}\n\n{task}\nPatient said: \"{text}\""


def history_messages(context: dict) -> list[dict]:
    out = []
    for said, replied in context.get("history") or []:
        out.append({"role": "user", "content": f"Patient said: \"{said}\""})
        out.append({"role": "assistant", "content": json.dumps({"command": "none", "reply": replied, "concern": "none"})})
    return out


def parse_answer(content: str, ids: list[str]) -> LlmAnswer:
    answer = json.loads(content)
    command, reply = str(answer.get("command") or "none"), str(answer.get("reply") or "")
    concern = str(answer.get("concern") or "none")
    if command != "none" and command not in ids:
        command = "none"
    if concern not in CONCERNS:
        concern = "none"
    return LlmAnswer(command, reply, concern)


class Llm:
    def __init__(self, url: str, timeout_s: float,
                 post: Callable[[str, dict, float], dict] = http_post_json):
        self.url = url
        self.timeout_s = timeout_s
        self._post = post
        self.last_error: str | None = None

    def ask(self, text: str, context: dict, rest: bool = False) -> LlmAnswer | None:
        ids = [] if rest else [c["id"] for c in context.get("commands") or []]
        payload = {
            "messages": [
                {"role": "system", "content": system_prompt(context)},
                *[m for said, out in EXAMPLES for m in ({"role": "user", "content": said},
                                                         {"role": "assistant", "content": json.dumps(out)})],
                *history_messages(context),
                {"role": "user", "content": user_prompt(text, context, rest)},
            ],
            "temperature": 0.2,
            "max_tokens": 72,
            "cache_prompt": True,
            "response_format": {"type": "json_schema", "json_schema": {"name": "mira_turn", "schema": schema(ids)}},
        }
        try:
            data = self._post(self.url, payload, self.timeout_s)
            result = parse_answer(data["choices"][0]["message"]["content"], ids)
        except Exception as error:  # noqa: BLE001
            self.last_error = str(error)[:200]
            log.warning("llm: %s", self.last_error)
            return None
        self.last_error = None
        return result
