"""Input rules. These match the kiosk (kiosk/src/network/types.ts) exactly."""

from __future__ import annotations

import re

PIN_MIN = 6
PIN_MAX = 8
WPA_MIN = 8
WPA_MAX = 63

_PIN_RE = re.compile(rf"^\d{{{PIN_MIN},{PIN_MAX}}}$")
_HEX64_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_PRINTABLE_RE = re.compile(r"^[\x20-\x7e]*$")
_ATTEMPT_ID_RE = re.compile(r"^[0-9a-f]{32}$")


def is_valid_pin(pin: object) -> bool:
    return isinstance(pin, str) and bool(_PIN_RE.match(pin))


def is_weak_pin(pin: str) -> bool:
    """Reject trivially guessable PINs at setup time (all-same, simple runs)."""
    if len(set(pin)) == 1:
        return True
    digits = [int(c) for c in pin]
    steps = {b - a for a, b in zip(digits, digits[1:])}
    return steps == {1} or steps == {-1}


def is_valid_ssid(ssid: object) -> bool:
    if not isinstance(ssid, str):
        return False
    size = len(ssid.encode("utf-8"))
    return 1 <= size <= 32 and "\x00" not in ssid


def is_valid_wifi_password(password: object) -> bool:
    if not isinstance(password, str):
        return False
    if _HEX64_RE.match(password):
        return True
    return bool(_PRINTABLE_RE.match(password)) and WPA_MIN <= len(password) <= WPA_MAX


def is_valid_attempt_id(value: str) -> bool:
    return bool(_ATTEMPT_ID_RE.match(value))
