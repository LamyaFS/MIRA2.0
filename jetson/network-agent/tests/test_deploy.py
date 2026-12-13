"""Regression tests for the deployment files (systemd unit, polkit rule,
install/uninstall scripts, example config). They lock in the reviewed
properties: least privilege, no accidental Wi-Fi changes, crash limits."""

import re
import unittest
from pathlib import Path

from mira_network_agent.config import load_config

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"


def unit_entries() -> list[tuple[str, str, str]]:
    """(section, key, value) for every setting; repeated keys allowed."""
    entries, section = [], ""
    for raw in (DEPLOY / "mira-network-agent.service").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("["):
            section = line.strip("[]")
            continue
        key, _, value = line.partition("=")
        entries.append((section, key.strip(), value.strip()))
    return entries


def values(section: str, key: str) -> list[str]:
    return [v for s, k, v in unit_entries() if s == section and k == key]


def script_commands(name: str) -> str:
    """Script text without comments and without echo/printf/heredoc text."""
    text = (DEPLOY / name).read_text(encoding="utf-8")
    text = re.sub(r"cat <<'NEXT'.*?\nNEXT", "", text, flags=re.S)
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("#") or re.match(r"(echo|printf)\b", stripped):
            continue
        lines.append(line)
    return "\n".join(lines)


class SystemdUnit(unittest.TestCase):
    def test_never_pulls_in_or_controls_networkmanager(self):
        for key in ("Wants", "Requires", "BindsTo", "PartOf", "Requisite", "Upholds"):
            self.assertEqual(values("Unit", key), [], f"no {key}= in [Unit]")
        self.assertIn("NetworkManager.service", " ".join(values("Unit", "After")), "ordering only")
        for key in ("ExecStartPre", "ExecStartPost", "ExecStop", "ExecReload"):
            self.assertEqual(values("Service", key), [], f"no {key}: nothing else runs at start/stop")

    def test_start_rate_limit(self):
        self.assertEqual(values("Unit", "StartLimitIntervalSec"), ["60"])
        self.assertEqual(values("Unit", "StartLimitBurst"), ["5"])
        self.assertEqual(values("Service", "Restart"), ["on-failure"])

    def test_isolated_python_without_bytecode(self):
        (exec_start,) = values("Service", "ExecStart")
        self.assertTrue(exec_start.startswith("/usr/bin/python3 -I -B /opt/mira/network-agent/run.py serve "), exec_start)
        self.assertEqual((ROOT / "run.py").read_text(encoding="utf-8").splitlines()[0], "#!/usr/bin/python3 -IB",
                         "shebang flags must be combined (Linux passes one argument)")

    def test_least_privilege(self):
        expect = {
            "User": "mira-net", "Group": "mira-net", "NoNewPrivileges": "yes", "CapabilityBoundingSet": "",
            "AmbientCapabilities": "", "ProtectSystem": "strict", "ProtectHome": "yes", "PrivateTmp": "yes",
            "StateDirectory": "mira-network-agent", "StateDirectoryMode": "0700", "UMask": "0077",
            "IPAddressDeny": "any", "IPAddressAllow": "localhost", "RestrictAddressFamilies": "AF_UNIX AF_INET",
            "ReadOnlyPaths": "/etc/mira",
        }
        for key, value in expect.items():
            self.assertEqual(values("Service", key), [value], key)
        self.assertNotIn("root", values("Service", "User"))


class Polkit(unittest.TestCase):
    def test_exact_scope(self):
        text = (DEPLOY / "50-mira-network-agent.pkla").read_text(encoding="utf-8")
        settings = dict(line.split("=", 1) for line in text.splitlines() if "=" in line and not line.startswith("#"))
        self.assertEqual(settings["Identity"], "unix-user:mira-net")
        self.assertEqual(
            sorted(settings["Action"].split(";")),
            sorted([
                "org.freedesktop.NetworkManager.network-control",
                "org.freedesktop.NetworkManager.wifi.scan",
                "org.freedesktop.NetworkManager.settings.modify.system",
            ]),
        )
        self.assertNotIn("*", settings["Action"], "no wildcards")
        self.assertEqual((settings["ResultAny"], settings["ResultInactive"], settings["ResultActive"]), ("yes", "yes", "yes"))


class Scripts(unittest.TestCase):
    def test_install_never_starts_or_touches_networking(self):
        commands = script_commands("install.sh")
        self.assertNotRegex(commands, r"systemctl\s+(start|enable|restart|reload-or-restart)\b")
        self.assertNotRegex(commands, r"\bnmcli\b|\bbusctl\b|\bdbus-send\b|\bgdbus\b|NetworkManager\.service")
        self.assertNotRegex(commands, r"/var/lib/mira-network-agent", "state dir is created by systemd as mira-net")
        self.assertRegex(commands, r"install -o root -g root -m 0644 \"\$SRC\"/mira_network_agent/\*\.py")
        self.assertRegex(commands, r"install -o root -g mira-net -m 0640 \"\$SRC/deploy/network-agent\.conf\.example\" \"\$CONF\"")
        self.assertRegex(commands, r"install -d -o root -g mira-net -m 0750 /etc/mira")

    def test_uninstall_only_lists_wifi_profiles(self):
        commands = script_commands("uninstall.sh")
        for line in commands.splitlines():
            if "nmcli" in line:
                self.assertRegex(line, r"nmcli -t -f NAME,TYPE connection show", line)
                self.assertNotRegex(line, r"\b(delete|down|modify|up|disconnect|radio|networking)\b", line)

    def test_example_config_loads_and_is_loopback(self):
        config = load_config(str(DEPLOY / "network-agent.conf.example"))
        self.assertEqual((config.listen_host, config.listen_port, config.interface), ("127.0.0.1", 8765, "wlP1p1s0"))
        self.assertEqual(config.allowed_origin, "http://127.0.0.1:8080")


if __name__ == "__main__":
    unittest.main()
