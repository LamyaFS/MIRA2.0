#!/usr/bin/env bash
# Remove the MIRA network agent:   sudo bash deploy/uninstall.sh [--purge]
#
# Removes the service, unit, polkit rule, program files and lockout state.
# --purge also removes /etc/mira/network-agent.conf, the admin PIN hash and
# the mira-net user.
#
# It NEVER deletes Wi-Fi profiles: doing so could disconnect the robot. Profiles
# saved through MIRA are named "MIRA <network>"; they are listed at the end so
# an administrator can remove them deliberately, e.g. from a local console.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "uninstall: run with sudo" >&2; exit 1; }
PURGE=0; [ "${1:-}" = "--purge" ] && PURGE=1

systemctl disable --now mira-network-agent 2>/dev/null || true
rm -f /etc/systemd/system/mira-network-agent.service
systemctl daemon-reload
rm -f /etc/polkit-1/localauthority/50-local.d/50-mira-network-agent.pkla
rm -rf /opt/mira/network-agent /var/lib/mira-network-agent
rmdir /opt/mira 2>/dev/null || true

if [ "$PURGE" -eq 1 ]; then
  rm -f /etc/mira/network-agent.conf /etc/mira/admin-pin
  rmdir /etc/mira 2>/dev/null || true
  getent passwd mira-net >/dev/null && userdel mira-net || true
  echo "purged configuration, PIN hash and user"
fi

echo "MIRA network agent removed."
echo "Wi-Fi profiles saved through MIRA (left in place on purpose):"
nmcli -t -f NAME,TYPE connection show | awk -F: '$2=="802-11-wireless" && $1 ~ /^MIRA / {print "  " $1}' || true
