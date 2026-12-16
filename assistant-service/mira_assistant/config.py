from __future__ import annotations

import configparser
import re
from dataclasses import dataclass, field
from pathlib import Path

LANGUAGES = ("en", "ar")


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Config:
    """[assistant]: the service and the local llama.cpp server (OpenAI-compatible, loopback only).
    MIRA 2.0 adds only `language` (en / ar) and a short in-memory conversation memory."""

    llm_url: str = "http://127.0.0.1:8769/v1/chat/completions"
    timeout_s: float = 12.0
    listen_host: str = "127.0.0.1"
    listen_port: int = 8768
    allowed_origins: tuple[str, ...] = field(default=("http://127.0.0.1:8080", "http://127.0.0.1:5173"))
    language: str = "en"
    memory_turns: int = 4
    memory_minutes: float = 10.0

    def validate(self) -> "Config":
        if self.listen_host != "127.0.0.1":
            raise ConfigError("listen_host must be 127.0.0.1")
        if not (1024 <= self.listen_port <= 65535):
            raise ConfigError("listen_port must be 1024-65535")
        if not re.fullmatch(r"http://127\.0\.0\.1:\d{2,5}/[A-Za-z0-9/_.-]*", self.llm_url):
            raise ConfigError("llm_url must be a loopback http URL")
        if not (1.0 <= self.timeout_s <= 60.0):
            raise ConfigError("timeout_s must be 1-60")
        for origin in self.allowed_origins:
            if not re.fullmatch(r"http://(127\.0\.0\.1|localhost):\d{2,5}", origin):
                raise ConfigError(f"allowed origin must be a loopback http origin: {origin}")
        if self.language not in LANGUAGES:
            raise ConfigError("language must be en or ar")
        if not (0 <= self.memory_turns <= 10):
            raise ConfigError("memory_turns must be 0-10")
        if not (1.0 <= self.memory_minutes <= 120.0):
            raise ConfigError("memory_minutes must be 1-120")
        return self


ASSISTANT_KEYS = {"llm_url", "timeout_s", "listen_host", "listen_port", "allowed_origins", "language", "memory_turns",
                  "memory_minutes"}


def load_config(path: str) -> Config:
    parser = configparser.ConfigParser(interpolation=None)
    if not Path(path).is_file():
        raise ConfigError(f"config file not found: {path}")
    try:
        parser.read(path, encoding="utf-8-sig")  # also accepts a BOM (Windows PowerShell 5.1)
    except configparser.Error as error:
        raise ConfigError(f"invalid config file: {error}") from error
    if not parser.has_section("assistant"):
        raise ConfigError("missing [assistant] section")
    sec = parser["assistant"]
    unknown = set(sec) - ASSISTANT_KEYS
    if unknown:
        raise ConfigError(f"[assistant] unknown keys: {', '.join(sorted(unknown))}")
    d = Config()
    origins = sec.get("allowed_origins")
    try:
        return Config(
            llm_url=sec.get("llm_url", d.llm_url).strip(),
            timeout_s=float(sec.get("timeout_s", d.timeout_s)),
            listen_host=sec.get("listen_host", d.listen_host).strip(),
            listen_port=int(sec.get("listen_port", d.listen_port)),
            allowed_origins=tuple(o.strip() for o in origins.split(",") if o.strip()) if origins else d.allowed_origins,
            language=sec.get("language", d.language).strip(),
            memory_turns=int(sec.get("memory_turns", d.memory_turns)),
            memory_minutes=float(sec.get("memory_minutes", d.memory_minutes)),
        ).validate()
    except ValueError as error:
        raise ConfigError(f"invalid value: {error}") from error
