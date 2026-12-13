from __future__ import annotations

import json
import logging
import urllib.request
from collections.abc import Callable

log = logging.getLogger("mira.assistant.llm")

SYSTEM = (
    "You are MIRA, a friendly physiotherapy robot guiding a patient through prescribed exercises. "
    "The transcript may have speech recognition mistakes. "
    "Choose a command only when the patient clearly asks for that action, even in other words; then set "
    "command to its id and reply to \"\". Questions, chat, feelings and anything unclear are not commands: "
    "set command to \"none\" and always reply warmly in one short sentence. "
    "Never say you are doing something unless you chose its command. If no command can do what the patient "
    "asks, say so kindly and use the screen information to tell them what they can do. "
    "Never repeat the patient's words back. "
    "Never give medical or medication advice; for health concerns tell them to stop and talk to their "
    "physiotherapist. Never invent scores or results. If unsure, ask them to repeat."
)

EXAMPLES = [
    ("Screen: exercise instructions\nExercise: Squat\nScreen commands (id: what it does):\n- ready: the patient is ready: start this exercise\n- play-video: play the demonstration video\n\nDecide the command or reply.\nPatient said: \"okay let's do this one\"",
     {"command": "ready", "reply": ""}),
    ("Screen: robot idle screen\nOn screen: Today's session is complete. Well done!\nScreen commands: none\n\nDecide the command or reply.\nPatient said: \"can we start the session\"",
     {"command": "none", "reply": "Today's session is already done, well done! Your next one will be ready soon."}),
    ("Screen: session plan\nScreen commands (id: what it does):\n- continue-session: start or continue the exercise session\n\nDecide the command or reply.\nPatient said: \"okay now\"",
     {"command": "none", "reply": "Take your time. Just say start when you are ready."}),
]

REST_TASK = (
    "The patient says they feel tired or thirsty. Set command to \"none\" and reply kindly in at most two "
    "short sentences: suggest a short rest and a sip of water, and suggest telling their physiotherapist if "
    "it keeps happening."
)


def http_post_json(url: str, payload: dict, timeout: float) -> dict:
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
        return json.loads(response.read().decode("utf-8"))


def describe(context: dict) -> str:
    lines = [f"Screen: {context.get('screen') or 'unknown'}"]
    if context.get("status"):
        lines.append(f"On screen: {context['status']}")
    if context.get("exercise"):
        lines.append(f"Exercise: {context['exercise']}")
    if context.get("set") and context.get("sets"):
        lines.append(f"Set {context['set']} of {context['sets']}")
    if context.get("reps") is not None and context.get("target"):
        lines.append(f"Repetitions in this set: {context['reps']} of {context['target']}")
    if context.get("lastScore") is not None:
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
            "reply": {"type": "string", "maxLength": 240},
        },
        "required": ["command", "reply"],
    }


class Llm:
    def __init__(self, url: str, timeout_s: float,
                 post: Callable[[str, dict, float], dict] = http_post_json):
        self.url = url
        self.timeout_s = timeout_s
        self._post = post
        self.last_error: str | None = None

    def ask(self, text: str, context: dict, rest: bool = False) -> tuple[str, str] | None:
        ids = [] if rest else [c["id"] for c in context.get("commands") or []]
        task = REST_TASK if rest else "Decide the command or reply."
        payload = {
            "messages": [
                {"role": "system", "content": SYSTEM},
                *[m for said, out in EXAMPLES for m in ({"role": "user", "content": said},
                                                         {"role": "assistant", "content": json.dumps(out)})],
                {"role": "user", "content": f"{describe({**context, 'commands': [] if rest else context.get('commands')})}"
                                            f"\n\n{task}\nPatient said: \"{text}\""},
            ],
            "temperature": 0.2,
            "max_tokens": 60,
            "cache_prompt": True,
            "response_format": {"type": "json_schema", "json_schema": {"name": "mira_turn", "schema": schema(ids)}},
        }
        try:
            data = self._post(self.url, payload, self.timeout_s)
            content = data["choices"][0]["message"]["content"]
            answer = json.loads(content)
            command, reply = str(answer.get("command") or "none"), str(answer.get("reply") or "")
        except Exception as error:  # noqa: BLE001
            self.last_error = str(error)[:200]
            log.warning("llm: %s", self.last_error)
            return None
        self.last_error = None
        if command != "none" and command not in ids:
            command = "none"
        return command, reply
