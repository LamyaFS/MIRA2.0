from __future__ import annotations

import configparser
import json
import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Config:
    model_path: str = ""
    phrases_file: str = ""
    device: str = "default"
    sample_rate: int = 16000
    grammar: bool = True
    min_confidence: float = 0.5
    listen_host: str = "127.0.0.1"
    listen_port: int = 8767
    allowed_origins: tuple[str, ...] = field(default=("http://127.0.0.1:8080", "http://127.0.0.1:5173"))
    whisper_url: str = ""
    command_confidence: float = 0.9
    min_audio_ms: int = 400
    min_rms: float = 200.0
    whisper_all: bool = False
    # MIRA 2.0, opt-in Arabic: a second whisper-server with the multilingual model (empty = no Arabic STT).
    whisper_ar_url: str = ""
    # MIRA 2.0 (laptop: speakers next to the microphone): audio heard while MIRA speaks, and for
    # this long after, is replaced by silence. The dashboard reports when it speaks.
    echo_tail_ms: int = 700

    def validate(self) -> "Config":
        if self.listen_host != "127.0.0.1":
            raise ConfigError("listen_host must be 127.0.0.1")
        if not (1024 <= self.listen_port <= 65535):
            raise ConfigError("listen_port must be 1024-65535")
        for origin in self.allowed_origins:
            if not re.fullmatch(r"http://(127\.0\.0\.1|localhost):\d{2,5}", origin):
                raise ConfigError(f"allowed origin must be a loopback http origin: {origin}")
        for name in ("model_path", "phrases_file"):
            value = getattr(self, name)
            if not (PurePosixPath(value).is_absolute() or PureWindowsPath(value).is_absolute()):
                raise ConfigError(f"{name} must be an absolute path")
        # ALSA names on the Jetson (plughw:CARD=microphone,DEV=0); on Windows "default" or part of the
        # input device's name as Windows shows it (e.g. "Microphone Array").
        if not re.fullmatch(r"[A-Za-z0-9_:,=.\-]([A-Za-z0-9_:,=.\- ()]{0,78}[A-Za-z0-9_:,=.\-)])?", self.device):
            raise ConfigError("device must be an ALSA device name such as default or plughw:CARD=microphone,DEV=0, "
                              "or (Windows) default or part of the microphone's name")
        if self.sample_rate not in (8000, 16000, 22050, 44100, 48000):
            raise ConfigError("sample_rate must be 8000, 16000, 22050, 44100 or 48000")
        if not (0.0 <= self.min_confidence <= 1.0):
            raise ConfigError("min_confidence must be 0-1")
        if self.whisper_url and not re.fullmatch(r"http://127\.0\.0\.1:\d{2,5}/[A-Za-z0-9/_-]*", self.whisper_url):
            raise ConfigError("whisper_url must be a loopback http URL such as http://127.0.0.1:8770/inference")
        if self.whisper_ar_url and not re.fullmatch(r"http://127\.0\.0\.1:\d{2,5}/[A-Za-z0-9/_-]*", self.whisper_ar_url):
            raise ConfigError("whisper_ar_url must be a loopback http URL such as http://127.0.0.1:8771/inference")
        if not (0.0 <= self.command_confidence <= 1.0):
            raise ConfigError("command_confidence must be 0-1")
        if not (100 <= self.min_audio_ms <= 5000):
            raise ConfigError("min_audio_ms must be 100-5000")
        if not (0.0 <= self.min_rms <= 10000.0):
            raise ConfigError("min_rms must be 0-10000")
        if not (0 <= self.echo_tail_ms <= 3000):
            raise ConfigError("echo_tail_ms must be 0-3000")
        return self


def load_config(path: str) -> Config:
    parser = configparser.ConfigParser(interpolation=None)
    if not Path(path).is_file():
        raise ConfigError(f"config file not found: {path}")
    try:
        parser.read(path, encoding="utf-8-sig")  # also accepts a BOM (Windows PowerShell 5.1)
    except configparser.Error as error:
        raise ConfigError(f"invalid config file: {error}") from error
    if not parser.has_section("voice"):
        raise ConfigError("missing [voice] section")
    sec = parser["voice"]
    known = {"model_path", "phrases_file", "device", "sample_rate", "grammar", "min_confidence", "listen_host",
             "listen_port", "allowed_origins", "whisper_url", "command_confidence", "min_audio_ms", "min_rms",
             "whisper_all", "echo_tail_ms", "whisper_ar_url"}
    unknown = set(sec) - known
    if unknown:
        raise ConfigError(f"[voice] unknown keys: {', '.join(sorted(unknown))}")
    d = Config()
    origins = sec.get("allowed_origins")
    try:
        return Config(
            model_path=sec.get("model_path", d.model_path).strip(),
            phrases_file=sec.get("phrases_file", d.phrases_file).strip(),
            device=sec.get("device", d.device).strip(),
            sample_rate=int(sec.get("sample_rate", d.sample_rate)),
            grammar=sec.getboolean("grammar", fallback=d.grammar),
            min_confidence=float(sec.get("min_confidence", d.min_confidence)),
            listen_host=sec.get("listen_host", d.listen_host).strip(),
            listen_port=int(sec.get("listen_port", d.listen_port)),
            allowed_origins=tuple(o.strip() for o in origins.split(",") if o.strip()) if origins else d.allowed_origins,
            whisper_url=sec.get("whisper_url", d.whisper_url).strip(),
            whisper_ar_url=sec.get("whisper_ar_url", d.whisper_ar_url).strip(),
            command_confidence=float(sec.get("command_confidence", d.command_confidence)),
            min_audio_ms=int(sec.get("min_audio_ms", d.min_audio_ms)),
            min_rms=float(sec.get("min_rms", d.min_rms)),
            whisper_all=sec.getboolean("whisper_all", fallback=d.whisper_all),
            echo_tail_ms=int(sec.get("echo_tail_ms", d.echo_tail_ms)),
        ).validate()
    except ValueError as error:
        raise ConfigError(f"invalid value: {error}") from error


def load_phrases(path: str) -> list[str]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ConfigError(f"cannot read phrases file: {error}") from error
    commands = data.get("commands") if isinstance(data, dict) else None
    if not isinstance(commands, dict) or not commands:
        raise ConfigError("phrases file must have a non-empty 'commands' object")
    phrases: list[str] = []
    for name, items in commands.items():
        if not isinstance(items, list) or not all(isinstance(p, str) and p.strip() for p in items):
            raise ConfigError(f"phrases for {name!r} must be a list of non-empty strings")
        for phrase in items:
            text = normalize(phrase)
            if text and text not in phrases:
                phrases.append(text)
    return phrases


def normalize(text: str) -> str:
    text = text.lower().replace("’", "'")
    text = re.sub(r"[^a-z' ]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()
