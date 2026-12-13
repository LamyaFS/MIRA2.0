"""Agent configuration (INI file; Python 3.10 has no tomllib)."""

from __future__ import annotations

import configparser
from dataclasses import dataclass
from pathlib import Path

DEFAULT_CONFIG_PATH = "/etc/mira/network-agent.conf"


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Config:
    interface: str = "wlP1p1s0"
    listen_host: str = "127.0.0.1"
    listen_port: int = 8765
    allowed_origin: str = "http://127.0.0.1:8080"
    pin_file: str = "/etc/mira/admin-pin"
    state_dir: str = "/var/lib/mira-network-agent"
    session_ttl_seconds: int = 600
    connect_timeout_seconds: int = 45
    scan_interval_seconds: int = 10

    def validate(self) -> "Config":
        # Loopback only: refuse to start on any other address.
        if self.listen_host != "127.0.0.1":
            raise ConfigError("listen_host must be 127.0.0.1")
        if not (1024 <= self.listen_port <= 65535):
            raise ConfigError("listen_port must be 1024-65535")
        if not (self.allowed_origin.startswith("http://127.0.0.1:") or self.allowed_origin.startswith("http://localhost:")):
            raise ConfigError("allowed_origin must be a loopback http origin")
        if not self.interface or "/" in self.interface or len(self.interface) > 15:
            raise ConfigError("interface name is invalid")
        if not (60 <= self.session_ttl_seconds <= 900):
            raise ConfigError("session_ttl_seconds must be 60-900")
        if not (15 <= self.connect_timeout_seconds <= 120):
            raise ConfigError("connect_timeout_seconds must be 15-120")
        return self


def load_config(path: str = DEFAULT_CONFIG_PATH) -> Config:
    parser = configparser.ConfigParser(interpolation=None)
    if not Path(path).is_file():
        raise ConfigError(f"config file not found: {path}")
    parser.read(path, encoding="utf-8")
    section = parser["agent"] if parser.has_section("agent") else {}
    defaults = Config()
    try:
        return Config(
            interface=section.get("interface", defaults.interface).strip(),
            listen_host=section.get("listen_host", defaults.listen_host).strip(),
            listen_port=int(section.get("listen_port", defaults.listen_port)),
            allowed_origin=section.get("allowed_origin", defaults.allowed_origin).strip().rstrip("/"),
            pin_file=section.get("pin_file", defaults.pin_file).strip(),
            state_dir=section.get("state_dir", defaults.state_dir).strip(),
            session_ttl_seconds=int(section.get("session_ttl_seconds", defaults.session_ttl_seconds)),
            connect_timeout_seconds=int(section.get("connect_timeout_seconds", defaults.connect_timeout_seconds)),
            scan_interval_seconds=int(section.get("scan_interval_seconds", defaults.scan_interval_seconds)),
        ).validate()
    except ValueError as error:
        raise ConfigError(f"invalid number in config: {error}") from None
