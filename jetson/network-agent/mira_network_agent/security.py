"""Admin PIN storage and verification, failed-attempt lockout, and admin
sessions.

- The PIN is stored only as an scrypt hash (random salt) in a root-owned file
  readable by the agent's group; verification uses a constant-time compare.
- Lockout state is persisted in the agent's state directory, so restarting the
  service does not reset it.
- Session tokens are random (256 bits), returned once, and kept in memory only
  as SHA-256 hashes; they expire after a fixed lifetime.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .validation import is_valid_pin

log = logging.getLogger("mira.network.security")
LOCKOUT_FILE = "lockout.json"

# scrypt parameters: ~16 MiB, well under a second on a Jetson Orin Nano.
SCRYPT_N = 2**14
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
_PREFIX = "scrypt"

MAX_FAILURES = 5
BASE_LOCKOUT_SECONDS = 300
MAX_LOCKOUT_SECONDS = 3600
MAX_SESSIONS = 4

Clock = Callable[[], float]


# ------------------------------------------------------------------ PIN hash

def hash_pin(pin: str, salt: bytes | None = None) -> str:
    if not is_valid_pin(pin):
        raise ValueError("PIN must be 6-8 digits")
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(pin.encode("ascii"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=SCRYPT_DKLEN)
    return "$".join([_PREFIX, str(SCRYPT_N), str(SCRYPT_R), str(SCRYPT_P), _b64(salt), _b64(digest)])


def verify_pin(pin: str, stored: str) -> bool:
    try:
        prefix, n, r, p, salt_b64, digest_b64 = stored.strip().split("$")
        if prefix != _PREFIX:
            return False
        salt, expected = _unb64(salt_b64), _unb64(digest_b64)
        n_i, r_i, p_i = int(n), int(r), int(p)
        if not (2**10 <= n_i <= 2**20 and 1 <= r_i <= 32 and 1 <= p_i <= 4):
            return False
    except (ValueError, TypeError):
        return False
    # Always do the expensive work, even for malformed input lengths.
    candidate = hashlib.scrypt(
        pin.encode("ascii", "replace") if isinstance(pin, str) else b"",
        salt=salt, n=n_i, r=r_i, p=p_i, dklen=len(expected) or SCRYPT_DKLEN,
    )
    return is_valid_pin(pin) and hmac.compare_digest(candidate, expected)


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class PinStore:
    """Reads the hashed PIN; writes it only from the root-run set-pin command."""

    def __init__(self, path: str):
        self.path = Path(path)

    def is_configured(self) -> bool:
        return self._read() is not None

    def verify(self, pin: str) -> bool:
        stored = self._read()
        return stored is not None and verify_pin(pin, stored)

    def _read(self) -> str | None:
        try:
            text = self.path.read_text(encoding="ascii").strip()
        except (OSError, UnicodeDecodeError):
            return None
        return text if text.startswith(_PREFIX + "$") else None

    def write(self, pin: str, group_id: int | None = None) -> None:
        """Atomically replace the PIN hash (mode 0640, root:<group>)."""
        record = hash_pin(pin) + "\n"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".admin-pin.", dir=str(self.path.parent))
        try:
            with os.fdopen(fd, "w", encoding="ascii") as handle:
                handle.write(record)
            os.chmod(tmp, 0o640)
            if group_id is not None and hasattr(os, "chown"):
                os.chown(tmp, 0, group_id)
            os.replace(tmp, self.path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


# ----------------------------------------------------------------- lockout

class Lockout:
    """Failed-PIN counter with escalating lockouts, persisted to disk."""

    def __init__(self, state_file: str, clock: Clock = time.time):
        self.state_file = Path(state_file)
        self.clock = clock
        self._lock = threading.Lock()
        self.failures, self.locked_until, self.lockouts = self._load()

    def _load(self) -> tuple[int, float, int]:
        try:
            data = json.loads(self.state_file.read_text(encoding="utf-8"))
            return int(data.get("failures", 0)), float(data.get("locked_until", 0)), int(data.get("lockouts", 0))
        except (OSError, ValueError, TypeError):
            return 0, 0.0, 0

    def _save(self) -> None:
        # Only the agent writes this file, in its own state directory
        # (systemd StateDirectory, owned by mira-net). The directory is never
        # created here, so no other user can end up owning it.
        tmp = self.state_file.with_suffix(".tmp")
        try:
            data = json.dumps({"failures": self.failures, "locked_until": self.locked_until, "lockouts": self.lockouts})
            fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(data)
            os.replace(tmp, self.state_file)
        except OSError:
            # Still enforced in memory, but it would not survive a restart.
            log.warning("could not save the PIN lockout state; it will not survive a restart")

    def retry_after(self) -> int:
        with self._lock:
            remaining = self.locked_until - self.clock()
            return max(0, int(remaining + 0.999))

    def record_failure(self) -> int:
        """Returns seconds locked (0 if not locked yet)."""
        with self._lock:
            self.failures += 1
            locked_for = 0
            if self.failures >= MAX_FAILURES:
                locked_for = min(BASE_LOCKOUT_SECONDS * (2**self.lockouts), MAX_LOCKOUT_SECONDS)
                self.locked_until = self.clock() + locked_for
                self.lockouts += 1
                self.failures = 0
            self._save()
            return locked_for

    def record_success(self) -> None:
        with self._lock:
            self.failures, self.locked_until, self.lockouts = 0, 0.0, 0
            self._save()


def reset_lockout(state_dir: str) -> bool:
    """Clear a lockout after an administrator sets a new PIN (run as root).

    Deletes the lockout file if it exists and never creates the directory or
    any file, so the state directory stays owned by the service user.
    Returns True if a lockout file was removed.
    """
    try:
        os.unlink(Path(state_dir) / LOCKOUT_FILE)
        return True
    except FileNotFoundError:
        return False


# ---------------------------------------------------------------- sessions

@dataclass
class Session:
    expires_at: float


class SessionManager:
    def __init__(self, ttl_seconds: int, clock: Clock = time.time):
        self.ttl = ttl_seconds
        self.clock = clock
        self._sessions: dict[str, Session] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _key(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8", "replace")).hexdigest()

    def issue(self) -> tuple[str, int]:
        token = secrets.token_urlsafe(32)
        with self._lock:
            self._purge()
            while len(self._sessions) >= MAX_SESSIONS:  # drop the oldest
                oldest = min(self._sessions, key=lambda k: self._sessions[k].expires_at)
                del self._sessions[oldest]
            self._sessions[self._key(token)] = Session(self.clock() + self.ttl)
        return token, self.ttl

    def valid(self, token: str | None) -> bool:
        if not token:
            return False
        with self._lock:
            self._purge()
            return self._key(token) in self._sessions

    def revoke(self, token: str | None) -> None:
        if token:
            with self._lock:
                self._sessions.pop(self._key(token), None)

    def _purge(self) -> None:
        now = self.clock()
        for key in [k for k, s in self._sessions.items() if s.expires_at <= now]:
            del self._sessions[key]


class Authenticator:
    """PIN unlock with lockout; results are codes the kiosk understands."""

    def __init__(self, pins: PinStore, lockout: Lockout, sessions: SessionManager):
        self.pins, self.lockout, self.sessions = pins, lockout, sessions
        self._lock = threading.Lock()

    def unlock(self, pin: object) -> dict:
        with self._lock:  # one PIN check at a time (no parallel guessing)
            if not self.pins.is_configured():
                return {"code": "not_configured"}
            wait = self.lockout.retry_after()
            if wait > 0:
                return {"code": "locked_out", "retryAfterSeconds": wait}
            if not isinstance(pin, str) or not is_valid_pin(pin) or not self.pins.verify(pin):
                locked_for = self.lockout.record_failure()
                if locked_for:
                    return {"code": "locked_out", "retryAfterSeconds": locked_for}
                return {"code": "wrong_pin"}
            self.lockout.record_success()
            token, ttl = self.sessions.issue()
            return {"token": token, "expiresInSeconds": ttl}
