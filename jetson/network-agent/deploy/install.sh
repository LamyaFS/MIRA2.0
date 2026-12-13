#!/usr/bin/env bash
# Install the MIRA network agent on the Jetson. Run from the copied
# network-agent directory:   sudo bash deploy/install.sh
#
# What it does (and nothing else):
#   1. read-only prerequisite checks (stops on any surprise)
#   2. creates the system user/group "mira-net" (no login, no home)
#   3. copies the agent to /opt/mira/network-agent (root-owned, read-only)
#   4. installs /etc/mira/network-agent.conf if it does not exist yet
#   5. installs the polkit .pkla rule and the systemd unit, reloads systemd
# It does NOT start or enable the service, set the PIN, or touch any
# NetworkManager setting or connection.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST=/opt/mira/network-agent
CONF=/etc/mira/network-agent.conf
PKLA=/etc/polkit-1/localauthority/50-local.d/50-mira-network-agent.pkla
UNIT=/etc/systemd/system/mira-network-agent.service

fail() { echo "install: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "run with sudo"

echo "== 1. Prerequisite checks (read-only)"
python3 -c 'import sys; assert sys.version_info >= (3, 10)' || fail "python3 >= 3.10 required"
python3 -c 'import dbus, gi' 2>/dev/null || fail "python3-dbus / python3-gi missing"
systemctl is-active --quiet NetworkManager || fail "NetworkManager is not active"
PK_VERSION="$(pkaction --version | awk '{print $NF}')"
case "$PK_VERSION" in
  0.105*) echo "polkit $PK_VERSION: .pkla format (expected on Ubuntu 22.04)";;
  *) fail "polkit $PK_VERSION: this installer ships a .pkla rule for polkit 0.105 only; review before continuing";;
esac
if ss -ltnH '( sport = :8765 )' | grep -q .; then
  systemctl is-active --quiet mira-network-agent || fail "port 8765 is already in use"
fi
[ -f "$SRC/run.py" ] && [ -d "$SRC/mira_network_agent" ] || fail "run from the network-agent directory"

echo "== 2. Service user"
if ! getent passwd mira-net >/dev/null; then
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin mira-net
  echo "created user mira-net"
else
  echo "user mira-net already exists"
fi

echo "== 3. Agent files -> $DEST (root-owned, not writable by the service)"
install -d -o root -g root -m 0755 /opt/mira "$DEST" "$DEST/mira_network_agent" "$DEST/mira_network_agent/adapters"
install -o root -g root -m 0755 "$SRC/run.py" "$DEST/run.py"
install -o root -g root -m 0644 "$SRC/README.md" "$DEST/README.md"
install -o root -g root -m 0644 "$SRC"/mira_network_agent/*.py "$DEST/mira_network_agent/"
install -o root -g root -m 0644 "$SRC"/mira_network_agent/adapters/*.py "$DEST/mira_network_agent/adapters/"

echo "== 4. Configuration"
install -d -o root -g mira-net -m 0750 /etc/mira
if [ ! -f "$CONF" ]; then
  install -o root -g mira-net -m 0640 "$SRC/deploy/network-agent.conf.example" "$CONF"
  echo "installed $CONF (review the interface name and origin)"
else
  echo "$CONF exists: left unchanged"
fi

echo "== 5. polkit rule and systemd unit"
install -o root -g root -m 0644 "$SRC/deploy/50-mira-network-agent.pkla" "$PKLA"
install -o root -g root -m 0644 "$SRC/deploy/mira-network-agent.service" "$UNIT"
systemctl daemon-reload

cat <<'NEXT'

Installed. The service is NOT running yet. Next steps (see README.md):
  sudo /usr/bin/python3 -I -B /opt/mira/network-agent/run.py set-pin
  sudo -u mira-net /usr/bin/python3 -I -B /opt/mira/network-agent/run.py check
  sudo systemctl start mira-network-agent
NEXT
