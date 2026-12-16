from __future__ import annotations

import argparse
import logging
import sys
import threading
import time
from collections.abc import Callable, Iterable

from .config import Config, ConfigError, load_config, load_phrases
from .events import EventLog, Utterance
from .recognizer import Gate, Recognizer, Unsure, default_chunks
from .transcriber import Transcriber, TranscribeWorker
from .server import VoiceServer

log = logging.getLogger("mira.voice")

RETRY_S = 3.0


class Listener:
    def __init__(self, config: Config, phrases: list[str] | None, events: EventLog,
                 make_recognizer: Callable[[], Recognizer] | None = None,
                 chunks: Callable[[], Iterable[bytes]] | None = None,
                 on_utterance: Callable[[Utterance], None] | None = None,
                 whisper: TranscribeWorker | None = None, gate: Gate | None = None):
        self.config = config
        self.gate = gate or Gate(config.echo_tail_ms)
        self.events = events
        self.whisper = whisper
        command_confidence = config.command_confidence if whisper is not None else None
        self._make = make_recognizer or (lambda: Recognizer(config.model_path, config.sample_rate, phrases,
                                                            config.min_confidence,
                                                            command_confidence=command_confidence,
                                                            whisper_all=config.whisper_all,
                                                            force_whisper=self._arabic))
        self._chunks = chunks or (lambda: default_chunks(config.device, config.sample_rate))
        self._on_utterance = on_utterance
        self._stop = threading.Event()
        self.listening = False
        self.last_error: str | None = None

    def _arabic(self) -> bool:
        # Arabic on the dashboard and an Arabic Whisper configured: Vosk (English) is skipped.
        return bool(self.config.whisper_ar_url) and self.gate.language == "ar"

    def run_once(self) -> None:
        recognizer = self._make()
        self.listening = True
        try:
            for result in recognizer.feed(self.gate.filter(self._chunks())):
                if self._stop.is_set():
                    return
                if isinstance(result, Unsure):
                    if self.whisper is not None:
                        self.whisper.submit(result.audio, result.fallback)
                    continue
                self.deliver(result)
        finally:
            self.listening = False

    def deliver(self, utterance: Utterance) -> None:
        self.events.add(utterance)
        if self._on_utterance:
            self._on_utterance(utterance)

    def run(self) -> None:
        while not self._stop.is_set():
            if not self.gate.mic_enabled:
                # Microphone switched off on the dashboard: nothing is captured until it is on again.
                self.gate.changed.clear()
                self.gate.changed.wait(1.0)
                continue
            try:
                self.run_once()
                self.last_error = None
            except Exception as error:  # noqa: BLE001
                self.last_error = str(error)[:200]
                log.warning("microphone: %s (retrying in %.0f s)", self.last_error, RETRY_S)
            if self.gate.mic_enabled:
                self._stop.wait(RETRY_S)

    def start(self) -> threading.Thread:
        thread = threading.Thread(target=self.run, name="voice-listener", daemon=True)
        thread.start()
        return thread

    def stop(self) -> None:
        self._stop.set()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="mira_voice")
    parser.add_argument("command", choices=["check", "listen", "serve"])
    parser.add_argument("--config", required=True)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s", stream=sys.stderr)
    try:
        config = load_config(args.config)
        phrases = load_phrases(config.phrases_file)
        Recognizer(config.model_path, config.sample_rate, phrases if config.grammar else None, config.min_confidence)
    except (ConfigError, OSError, RuntimeError, ImportError) as error:
        print(f"refusing to start: {error}", file=sys.stderr)
        return 2
    print(f"voice model OK, {len(phrases)} phrases, microphone {config.device}")
    if args.command == "check":
        return 0
    events = EventLog()
    grammar = phrases if config.grammar else None
    if args.command == "listen":
        test_whisper = None
        if config.whisper_url:
            test_whisper = TranscribeWorker(Transcriber(config.whisper_url, config.sample_rate, config.min_audio_ms,
                                                        config.min_rms, ar_url=config.whisper_ar_url,
                                                        language_of=lambda: listener.gate.language),
                                            lambda u: listener.deliver(u))
            test_whisper.start()
        listener = Listener(config, grammar, events,
                            on_utterance=lambda u: print(f"heard: {u.text!r} (confidence {u.confidence:.2f}, "
                                                         f"{u.source})", flush=True),
                            whisper=test_whisper)
        print("speak now (Ctrl+C to stop)", flush=True)
        try:
            listener.run()
        except KeyboardInterrupt:
            pass
        return 0
    whisper = None
    if config.whisper_url:
        whisper = TranscribeWorker(Transcriber(config.whisper_url, config.sample_rate, config.min_audio_ms,
                                               config.min_rms, ar_url=config.whisper_ar_url,
                                               language_of=lambda: listener.gate.language),
                                   lambda u: listener.deliver(u))
    listener = Listener(config, grammar, events,
                        # Never log what was said: only its size and source.
                        on_utterance=lambda u: log.info("heard %d words (%.2f, %s)", len(u.text.split()),
                                                        u.confidence, u.source),
                        whisper=whisper)
    if whisper is not None:
        whisper.start()
        log.info("unclear speech goes to whisper at %s", config.whisper_url)

    def health() -> dict:
        return {"ok": listener.listening or not listener.gate.mic_enabled, "listening": listener.listening,
                **listener.gate.state(), "device": config.device,
                "lastError": listener.last_error, "whisper": bool(whisper),
                "whisperError": whisper.last_error if whisper else None, "latest": events.latest(), "time": round(time.monotonic(), 3)}

    server = VoiceServer(config, events, health, gate=listener.gate)
    listener.start()
    log.info("voice commands on %s:%d", config.listen_host, config.listen_port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        listener.stop()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
