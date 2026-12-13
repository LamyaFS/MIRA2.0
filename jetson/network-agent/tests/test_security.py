import os
import tempfile
import unittest
from pathlib import Path

from mira_network_agent.security import (
    BASE_LOCKOUT_SECONDS,
    LOCKOUT_FILE,
    MAX_SESSIONS,
    Authenticator,
    Lockout,
    PinStore,
    SessionManager,
    hash_pin,
    reset_lockout,
    verify_pin,
)
from mira_network_agent.validation import is_valid_pin, is_weak_pin


class FakeClock:
    def __init__(self, now: float = 1_000_000.0):
        self.now = now

    def __call__(self) -> float:
        return self.now


class PinHashTests(unittest.TestCase):
    def test_hash_is_salted_and_verifies(self):
        a, b = hash_pin("482719"), hash_pin("482719")
        self.assertNotEqual(a, b, "random salt")
        self.assertTrue(a.startswith("scrypt$"))
        self.assertNotIn("482719", a, "never stores the PIN")
        self.assertTrue(verify_pin("482719", a))
        self.assertFalse(verify_pin("482718", a))
        self.assertFalse(verify_pin("48271", a))

    def test_rejects_invalid_and_malformed(self):
        with self.assertRaises(ValueError):
            hash_pin("12ab56")
        for bad in ("", "plain", "scrypt$1$1$1$x$y", "md5$a$b$c$d$e", "scrypt$99999999$8$1$AAAA$AAAA"):
            self.assertFalse(verify_pin("482719", bad), bad)

    def test_pin_rules(self):
        self.assertTrue(is_valid_pin("482719") and is_valid_pin("48271936"))
        self.assertFalse(is_valid_pin("12345") or is_valid_pin("123456789") or is_valid_pin(482719))
        for weak in ("000000", "123456", "98765432", "111111"):
            self.assertTrue(is_weak_pin(weak), weak)
        self.assertFalse(is_weak_pin("482719"))


class PinStoreTests(unittest.TestCase):
    def test_write_read_and_permissions(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = PinStore(str(Path(tmp) / "admin-pin"))
            self.assertFalse(store.is_configured())
            store.write("482719")
            self.assertTrue(store.is_configured())
            self.assertTrue(store.verify("482719"))
            self.assertFalse(store.verify("000000"))
            self.assertNotIn("482719", (Path(tmp) / "admin-pin").read_text())
            if os.name == "posix":
                self.assertEqual((Path(tmp) / "admin-pin").stat().st_mode & 0o777, 0o640)

    def test_corrupt_file_means_not_configured(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "admin-pin").write_text("garbage")
            self.assertFalse(PinStore(str(Path(tmp) / "admin-pin")).is_configured())


class LockoutAndSessionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.clock = FakeClock()
        self.pins = PinStore(str(Path(self.tmp.name) / "admin-pin"))
        self.pins.write("482719")
        self.state = str(Path(self.tmp.name) / "lockout.json")

    def tearDown(self):
        self.tmp.cleanup()

    def auth(self, ttl: int = 600) -> Authenticator:
        return Authenticator(self.pins, Lockout(self.state, self.clock), SessionManager(ttl, self.clock))

    def test_lockout_after_five_failures_and_escalation(self):
        auth = self.auth()
        for _ in range(4):
            self.assertEqual(auth.unlock("000001"), {"code": "wrong_pin"})
        locked = auth.unlock("000001")
        self.assertEqual(locked["code"], "locked_out")
        self.assertEqual(locked["retryAfterSeconds"], BASE_LOCKOUT_SECONDS)
        # Even the right PIN is refused while locked.
        self.assertEqual(auth.unlock("482719")["code"], "locked_out")
        self.clock.now += BASE_LOCKOUT_SECONDS + 1
        for _ in range(4):
            auth.unlock("000001")
        self.assertEqual(auth.unlock("000001")["retryAfterSeconds"], BASE_LOCKOUT_SECONDS * 2, "escalates")

    def test_lockout_survives_restart(self):
        auth = self.auth()
        for _ in range(5):
            auth.unlock("000001")
        restarted = self.auth()  # new objects, same state file
        self.assertEqual(restarted.unlock("482719")["code"], "locked_out")

    def test_success_resets_and_issues_expiring_session(self):
        auth = self.auth(ttl=600)
        auth.unlock("000001")
        result = auth.unlock("482719")
        self.assertIn("token", result)
        self.assertEqual(result["expiresInSeconds"], 600)
        self.assertTrue(auth.sessions.valid(result["token"]))
        self.clock.now += 601
        self.assertFalse(auth.sessions.valid(result["token"]), "expired")

    def test_not_configured_and_invalid_input(self):
        empty = Authenticator(PinStore(str(Path(self.tmp.name) / "none")), Lockout(self.state, self.clock), SessionManager(600, self.clock))
        self.assertEqual(empty.unlock("482719"), {"code": "not_configured"})
        auth = self.auth()
        for bad in (None, 482719, "", "abcdef"):
            self.assertEqual(auth.unlock(bad)["code"], "wrong_pin", repr(bad))
        # Malformed input counts as a failed attempt: the fifth one locks.
        self.assertEqual(auth.unlock("1" * 50)["code"], "locked_out")

    def test_sessions_revoke_and_limit(self):
        sessions = SessionManager(600, self.clock)
        tokens = [sessions.issue()[0] for _ in range(MAX_SESSIONS + 2)]
        self.assertFalse(sessions.valid(tokens[0]), "oldest dropped")
        self.assertTrue(sessions.valid(tokens[-1]))
        sessions.revoke(tokens[-1])
        self.assertFalse(sessions.valid(tokens[-1]))
        self.assertFalse(sessions.valid(None) or sessions.valid(""))


class LockoutStorageRegression(unittest.TestCase):
    """F1: lockout state must stay owned by the service user and persist."""

    def test_reset_never_creates_the_state_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "var-lib-agent"
            self.assertFalse(reset_lockout(str(missing)))
            self.assertFalse(missing.exists(), "set-pin must not create the agent's state directory")

    def test_reset_removes_only_the_lockout_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            Lockout(str(Path(tmp) / LOCKOUT_FILE), FakeClock()).record_failure()
            other = Path(tmp) / "keep.txt"
            other.write_text("x")
            self.assertTrue(reset_lockout(tmp))
            self.assertFalse((Path(tmp) / LOCKOUT_FILE).exists())
            self.assertTrue(other.exists())
            self.assertEqual(Lockout(str(Path(tmp) / LOCKOUT_FILE)).retry_after(), 0)

    def test_lockout_file_is_owner_only(self):
        if os.name != "posix":
            self.skipTest("POSIX permissions")
        with tempfile.TemporaryDirectory() as tmp:
            Lockout(str(Path(tmp) / LOCKOUT_FILE), FakeClock()).record_failure()
            self.assertEqual((Path(tmp) / LOCKOUT_FILE).stat().st_mode & 0o777, 0o600)

    def test_unwritable_state_warns_and_still_enforces(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "absent" / LOCKOUT_FILE  # parent never created
            lockout = Lockout(str(missing), FakeClock())
            with self.assertLogs("mira.network.security", level="WARNING") as logs:
                for _ in range(5):
                    lockout.record_failure()
            self.assertIn("will not survive a restart", " ".join(logs.output))
            self.assertGreater(lockout.retry_after(), 0, "still enforced in memory")
            self.assertFalse(missing.parent.exists(), "the agent does not create directories either")

    def test_lockout_persists_across_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            clock = FakeClock()
            first = Lockout(str(Path(tmp) / LOCKOUT_FILE), clock)
            for _ in range(5):
                first.record_failure()
            self.assertGreater(Lockout(str(Path(tmp) / LOCKOUT_FILE), clock).retry_after(), 0)

    def test_set_pin_never_writes_lockout_state(self):
        source = (Path(__file__).resolve().parents[1] / "mira_network_agent" / "__main__.py").read_text(encoding="utf-8")
        body = source[source.index("def cmd_set_pin"):source.index("def cmd_dev_set_pin")]
        self.assertIn("reset_lockout(config.state_dir)", body)
        self.assertNotIn("Lockout(", body, "root must not create or write the lockout file")
        self.assertNotIn("record_success", body)


if __name__ == "__main__":
    unittest.main()
