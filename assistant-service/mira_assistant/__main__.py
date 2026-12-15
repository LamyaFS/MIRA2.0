from __future__ import annotations

import argparse
import logging
import sys
import time

from .config import ConfigError, load_config
from .llm import Llm
from .logic import Assistant, Memory, parse_turn
from .server import AssistantServer

log = logging.getLogger("mira.assistant")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="mira_assistant")
    parser.add_argument("command", choices=["ask", "serve"])
    parser.add_argument("--config", required=True)
    parser.add_argument("--screen", default="exercise")
    parser.add_argument("text", nargs="?", default="")
    args = parser.parse_intermixed_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s", stream=sys.stderr)
    try:
        config = load_config(args.config)
    except (ConfigError, OSError) as error:
        print(f"refusing to start: {error}", file=sys.stderr)
        return 2
    llm = Llm(config.llm_url, config.timeout_s)
    assistant = Assistant(llm, Memory(config.memory_turns, config.memory_minutes), config.language)
    if args.command == "ask":
        turn = parse_turn({"text": args.text or "I feel a bit tired", "screen": args.screen,
                           "commands": [{"id": "add-one", "does": "add one repetition to the count"},
                                        {"id": "skip-exercise", "does": "skip this exercise"},
                                        {"id": "end-session", "does": "end the whole session"}]})
        start = time.monotonic()
        result = assistant.turn(turn)
        print(f"{time.monotonic() - start:.2f} s: {result}")
        return 0

    def health() -> dict:
        return {"ok": True, "llmError": llm.last_error, "language": config.language, "time": round(time.monotonic(), 3)}

    server = AssistantServer(config, assistant, health)
    log.info("assistant on %s:%d, llm %s", config.listen_host, config.listen_port, config.llm_url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
