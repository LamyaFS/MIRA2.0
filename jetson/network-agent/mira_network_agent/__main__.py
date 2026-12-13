"""Command line:

  serve          --config /etc/mira/network-agent.conf   (systemd service)
  set-pin        --config /etc/mira/network-agent.conf   (run with sudo)
  check          --config /etc/mira/network-agent.conf   (read-only diagnostics)
  serve-dev-mock --port 8765                              (laptop development only)
"""

from __future__ import annotations

import argparse
import getpass
import logging
import os
import sys
from pathlib import Path

from .config import DEFAULT_CONFIG_PATH, Config, ConfigError, load_config
from .security import LOCKOUT_FILE, Authenticator, Lockout, PinStore, SessionManager, reset_lockout
from .service import WifiService
from .validation import is_valid_pin, is_weak_pin

log = logging.getLogger("mira.network")


def _setup_logging() -> None:
    # journald adds timestamps; never log request bodies (see server.py).
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s", stream=sys.stderr)


def _build(config: Config, adapter) -> tuple[Authenticator, WifiService]:
    auth = Authenticator(
        PinStore(config.pin_file),
        Lockout(str(Path(config.state_dir) / LOCKOUT_FILE)),
        SessionManager(config.session_ttl_seconds),
    )
    wifi = WifiService(adapter, connect_timeout=config.connect_timeout_seconds, scan_interval=config.scan_interval_seconds)
    return auth, wifi


def cmd_serve(args: argparse.Namespace) -> int:
    from .adapters.networkmanager import NetworkManagerAdapter
    from .adapters.nm_dbus import DbusNMBus
    from .server import AgentServer

    config = load_config(args.config)
    adapter = NetworkManagerAdapter(DbusNMBus(), config.interface)
    auth, wifi = _build(config, adapter)
    server = AgentServer(config, auth, wifi)
    log.info("listening on %s:%d (interface %s)", config.listen_host, config.listen_port, config.interface)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


def cmd_serve_dev_mock(args: argparse.Namespace) -> int:
    """Development only: in-memory networks, never touches real Wi-Fi."""
    if os.environ.get("INVOCATION_ID") or (hasattr(os, "geteuid") and os.geteuid() == 0):
        print("serve-dev-mock is for development only (refusing under systemd or as root).", file=sys.stderr)
        return 2
    from .adapters.mock import MockAdapter
    from .server import AgentServer

    state = Path(args.state_dir)
    config = Config(listen_port=args.port, pin_file=str(state / "admin-pin"), state_dir=str(state), allowed_origin=args.origin).validate()
    if not PinStore(config.pin_file).is_configured():
        print(f"No development PIN yet: python -m mira_network_agent dev-set-pin --state-dir {state}", file=sys.stderr)
    auth, wifi = _build(config, MockAdapter())
    server = AgentServer(config, auth, wifi)
    log.warning("DEVELOPMENT MOCK agent on 127.0.0.1:%d - simulated networks only", config.listen_port)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


def _prompt_new_pin() -> str | None:
    first = getpass.getpass("New admin PIN (6-8 digits): ")
    if not is_valid_pin(first):
        print("The PIN must be 6 to 8 digits.", file=sys.stderr)
        return None
    if is_weak_pin(first):
        print("That PIN is too easy to guess (repeated or sequential digits).", file=sys.stderr)
        return None
    if getpass.getpass("Repeat the PIN: ") != first:
        print("The PINs do not match.", file=sys.stderr)
        return None
    return first


def cmd_set_pin(args: argparse.Namespace) -> int:
    if not hasattr(os, "geteuid") or os.geteuid() != 0:
        print("Run with sudo: the PIN file is owned by root.", file=sys.stderr)
        return 2
    import grp

    config = load_config(args.config)
    pin = _prompt_new_pin()
    if pin is None:
        return 1
    PinStore(config.pin_file).write(pin, group_id=grp.getgrnam(args.group).gr_gid)
    # Clear any lockout by deleting the agent's file; never create it as root.
    cleared = reset_lockout(config.state_dir)
    print(f"Admin PIN updated ({config.pin_file}).{' Lockout cleared.' if cleared else ''}")
    print("Restart the agent to end existing admin sessions and apply the cleared lockout:")
    print("  sudo systemctl restart mira-network-agent")
    return 0


def cmd_dev_set_pin(args: argparse.Namespace) -> int:
    pin = _prompt_new_pin()
    if pin is None:
        return 1
    PinStore(str(Path(args.state_dir) / "admin-pin")).write(pin)
    print("Development PIN saved (hash only).")
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    """Read-only: config, PIN presence, NetworkManager device (no changes)."""
    config = load_config(args.config)
    print(f"config: OK (interface {config.interface}, 127.0.0.1:{config.listen_port}, origin {config.allowed_origin})")
    print(f"admin PIN: {'configured' if PinStore(config.pin_file).is_configured() else 'NOT configured'}")
    try:
        from .adapters.networkmanager import NetworkManagerAdapter
        from .adapters.nm_dbus import DbusNMBus

        status = NetworkManagerAdapter(DbusNMBus(), config.interface).status()
        print(f"NetworkManager: radio {status.radio}, state {status.state}, connectivity {status.connectivity}")
    except Exception as error:  # read-only diagnostics
        print(f"NetworkManager: not reachable ({type(error).__name__})")
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="mira-network-agent")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("serve", "set-pin", "check"):
        p = sub.add_parser(name)
        p.add_argument("--config", default=DEFAULT_CONFIG_PATH)
        if name == "set-pin":
            p.add_argument("--group", default="mira-net")
    dev = sub.add_parser("serve-dev-mock")
    dev.add_argument("--port", type=int, default=8765)
    dev.add_argument("--origin", default="http://127.0.0.1:5173")
    dev.add_argument("--state-dir", default=str(Path.home() / ".mira-network-agent-dev"))
    devpin = sub.add_parser("dev-set-pin")
    devpin.add_argument("--state-dir", default=str(Path.home() / ".mira-network-agent-dev"))
    args = parser.parse_args(argv)
    _setup_logging()
    handlers = {
        "serve": cmd_serve, "set-pin": cmd_set_pin, "check": cmd_check,
        "serve-dev-mock": cmd_serve_dev_mock, "dev-set-pin": cmd_dev_set_pin,
    }
    try:
        return handlers[args.command](args)
    except ConfigError as error:
        print(f"configuration error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
