# MIRA network agent (Jetson)

A small local service that lets the kiosk's **admin Wi-Fi screen** manage the
robot's Wi-Fi through **NetworkManager (D-Bus)**. The kiosk never changes Wi-Fi
itself. Nothing here talks to Supabase or any remote server.

- Listens on **127.0.0.1:8765 only**; serves only the local kiosk origin.
- Every Wi-Fi operation needs an **admin session** from the **admin PIN**.
- PIN stored only as an **scrypt hash**; PINs and Wi-Fi passwords are **never
  logged or written to disk by the agent** (NetworkManager saves the password of
  a successfully joined network in its own root-only profile so the robot
  reconnects after reboot — that is NetworkManager's standard storage).
- Runs as unprivileged user **`mira-net`**; polkit grants it only three
  NetworkManager actions.
- Python 3.10+ standard library + the preinstalled `python3-dbus`/`python3-gi`.
  **No packages to install.**

Target: Jetson Linux R36.4.7, Ubuntu 22.04.5, Wi-Fi interface `wlP1p1s0`.

---

## 1. API (matches `kiosk/src/network/httpAgent.ts`)

All requests: `Host: 127.0.0.1:8765`, header `X-MIRA-Agent: 1`, and (except
`/v1/health`) `Origin: http://127.0.0.1:8080`. Admin endpoints also need
`Authorization: Bearer <token>`. JSON bodies only, max 2 KB, no query strings.

| Method | Path | Body | Success | Errors (`{code}`) |
|---|---|---|---|---|
| GET | `/v1/health` | — | 200 `{ok:true, pinConfigured}` | 403 |
| POST | `/v1/auth/unlock` | `{pin}` | 200 `{token, expiresInSeconds}` | 401 `wrong_pin`, 423 `locked_out` + `retryAfterSeconds`, 409 `not_configured` |
| POST | `/v1/auth/lock` | — | 204 | 401 `session_expired` |
| GET | `/v1/wifi/status` | — | 200 `{radio, state, ssid, signal, security, connectivity}` | 401, 503 `agent_unavailable` |
| POST | `/v1/wifi/scan` | — | 204 | 429 `rate_limited` + `retryAfterSeconds` |
| GET | `/v1/wifi/networks` | — | 200 `{networks:[{ssid, signal, security, inUse, saved}]}` | 401, 503 |
| POST | `/v1/wifi/connect` | `{ssid, password?}` | 202 `{attemptId}` | 400 `invalid_request`, 409 `busy` |
| GET | `/v1/wifi/attempts/{id}` | — | 200 `{state:"connecting"}` / `{state:"connected", connectivity}` / `{state:"failed", reason, previousRestored}` | 400 |
| POST | `/v1/wifi/disconnect` | — | 204 | 409 `busy` |
| POST | `/v1/wifi/reconnect` | `{ssid}` (saved network) | 202 `{attemptId}` | 400, 409 |

Values: `security` ∈ open · wpa2 · wpa3 · enterprise (listed, not supported);
`connectivity` ∈ full · limited · none · unknown; failure `reason` ∈
wrong_password · timeout · no_ip · unsupported · not_found · unknown. Hidden
networks, WEP and OWE are not listed.

## 2. Security model

| Threat | Control |
|---|---|
| Access from the network | Binds 127.0.0.1 only (config refuses anything else); systemd `IPAddressDeny=any`, `IPAddressAllow=localhost` |
| Other web pages in the kiosk browser (CSRF / DNS rebinding) | Exact `Host` check; exact `Origin` check; custom `X-MIRA-Agent` header (forces CORS preflight, answered only for the kiosk origin) |
| Guessing the PIN | 6–8 digits, weak PINs rejected at setup; 5 failures → 5 min lockout, doubling up to 60 min; lockout persisted across restarts; one PIN check at a time; scrypt (N=2¹⁴) |
| Stolen session | 256-bit random tokens, kept only as SHA-256 hashes in memory; 10 min lifetime; max 4; revoked on lock; all end on restart |
| Secrets leaking | Request bodies never logged; access log replaced by one line (method, route, status, time); attempt IDs masked; errors never include details; no secrets in URLs (query strings rejected) |
| Breaking the current Wi-Fi | Scan never touches the active connection; trial profile is **volatile** (memory only, auto-removed); saved to disk only after full activation; on any failure the previous profile is re-activated and the result reported |
| Command injection | No shell or subprocess at all — NetworkManager D-Bus calls with validated arguments |
| Privilege | `mira-net` user, no capabilities, `NoNewPrivileges`, read-only filesystem, polkit limited to `network-control`, `wifi.scan`, `settings.modify.system` |
| Development mock in production | Only `serve-dev-mock` uses it; it refuses to run under systemd or as root; the unit runs `serve` |

## 3. Layout

```
jetson/network-agent/
  run.py                         launcher (python3 -I -B; adds only its own directory)
  mira_network_agent/
    __main__.py                  serve | set-pin | check | serve-dev-mock | dev-set-pin
    config.py  validation.py  security.py  service.py  server.py
    adapters/base.py             adapter contract
    adapters/networkmanager.py   NetworkManager logic (testable)
    adapters/nm_dbus.py          python3-dbus client (Jetson only)
    adapters/mock.py             in-memory backend (tests / development)
  deploy/
    mira-network-agent.service   systemd unit (hardened)
    50-mira-network-agent.pkla   polkit rule (polkit 0.105 / Ubuntu 22.04)
    network-agent.conf.example   -> /etc/mira/network-agent.conf
    install.sh  uninstall.sh
  tests/                         unittest (no dependencies)
```

## 4. Development on a laptop

```bash
cd jetson/network-agent
python -m unittest discover -s tests -t .            # 44 tests
python -m mira_network_agent dev-set-pin             # choose a development PIN (hash only)
python -m mira_network_agent serve-dev-mock          # 127.0.0.1:8765, origin http://127.0.0.1:5173
```
With the kiosk dev server running (`npm run dev`, default port 5173) and
**without** `VITE_MIRA_NETWORK_MOCK`, the kiosk's Wi-Fi screen talks to this
agent's mock backend (networks named `MOCK …`).

## 5. Installation on the Jetson (Phase 2B — requires approval)

Copy the directory (from the laptop), then on the Jetson:

```bash
# from the laptop
scp -r jetson/network-agent <user>@<jetson>:/tmp/mira-network-agent

# on the Jetson
cd /tmp/mira-network-agent
sudo bash deploy/install.sh                                   # files, user, polkit, unit — does NOT start
sudo nano /etc/mira/network-agent.conf                        # confirm interface = wlP1p1s0
sudo /usr/bin/python3 -I -B /opt/mira/network-agent/run.py set-pin
sudo -u mira-net /usr/bin/python3 -I -B /opt/mira/network-agent/run.py check   # read-only
sudo systemd-analyze security mira-network-agent              # review the sandbox score
sudo systemctl start mira-network-agent                       # start (not enabled at boot yet)
curl -s -H 'X-MIRA-Agent: 1' http://127.0.0.1:8765/v1/health
journalctl -u mira-network-agent -n 50 --no-pager
# only after the live tests pass:
sudo systemctl enable mira-network-agent
```

### Verify polkit (read-only; exit status 0 = allowed)
```bash
for a in network-control wifi.scan settings.modify.system enable-disable-wifi; do
  sudo -u mira-net bash -c "pkcheck --action-id org.freedesktop.NetworkManager.$a --process \$\$" \
    && echo "$a: allowed" || echo "$a: denied"
done
# expected: the first three allowed, enable-disable-wifi denied
```

## 6. Admin PIN: setup and recovery

- **Setup:** `sudo /usr/bin/python3 -I -B /opt/mira/network-agent/run.py set-pin`
  (asks twice, hidden input; 6–8 digits; repeated/sequential digits refused).
  There is **no default PIN**; until one is set the kiosk shows "Admin PIN not
  set up on this robot" and privileged actions stay disabled.
- **Forgotten PIN:** an administrator with `sudo` on the robot runs `set-pin`
  again, then `sudo systemctl restart mira-network-agent`. `set-pin` clears a
  lockout by **deleting** the agent's lockout file (it never creates files in
  the agent's state directory as root); the restart ends existing admin
  sessions and drops the in-memory lockout. There is deliberately no
  touchscreen or remote reset.
- **Lockout storage:** `/var/lib/mira-network-agent/lockout.json`, created by
  systemd's `StateDirectory` as `mira-net` (0700 directory, 0600 file). If it
  can ever not be written, the agent logs a warning and still enforces the
  lockout in memory.
- **Robot offline and PIN forgotten:** use a USB keyboard on the local console,
  or SSH over Ethernet, then run `set-pin`.
- **Locked out but PIN known:** wait (the kiosk shows the remaining time) or
  run `set-pin` and restart the agent.

## 7. First live Wi-Fi tests — safety plan

The current Wi-Fi carries the SSH session, so a test that switches networks can
drop SSH even though the agent rolls back. Before any connect/disconnect test:

1. Have **local console access** (monitor + keyboard) or **Ethernet**.
2. Read-only first: `/v1/health`, unlock, `status`, `networks`, `scan` — none of
   these change the connection.
3. Use a **test network** (e.g. a phone hotspot); first try a **wrong password**
   and confirm "previous network restored" and that SSH returns.
4. Then a correct password, then reconnect to the original network.
5. Never test "Disconnect" over Wi-Fi-only SSH.

### Crash or restart during a connection attempt — recovery is NOT guaranteed

The rollback runs inside the agent. If the agent process dies (crash, kill,
power loss) while an attempt is running, nobody performs it, and the agent does
**not** resume or repair anything when it restarts (by design it never changes
the network on its own). What happens then depends on NetworkManager:

| Agent stops… | Likely result | Guaranteed? |
|---|---|---|
| while the new (trial) network is still connecting | NetworkManager finishes or fails the activation by itself. If it fails, NetworkManager *may* auto-connect to the previous network (its saved profile keeps autoconnect). | No — depends on autoconnect, signal, and whether the previous network is in range |
| after the trial connected, before it was saved | The robot stays on the new network; the trial is in memory only and disappears when it disconnects or after a reboot, after which NetworkManager auto-connects to a saved network (normally the previous one). | No |
| during rollback | The previous network may or may not be active. | No |
| after the result was saved | Nothing to recover; the new network is saved and active. | Yes |

In every case the agent restarts (systemd `Restart=on-failure`, at most 5
times per minute), admin sessions end, and the kiosk shows the admin PIN /
"Network service unavailable" again; patient sessions are unaffected.

**Manual recovery** (local console or Ethernet if the robot is offline):
```bash
nmcli -f NAME,TYPE,DEVICE connection show --active
nmcli connection up "<previous network profile>"        # e.g. the original Wi-Fi profile name
```
This is another reason the switching tests in §7 need console or Ethernet access.

## 8. Uninstall

```bash
sudo bash /tmp/mira-network-agent/deploy/uninstall.sh            # keeps config, PIN hash, user
sudo bash /tmp/mira-network-agent/deploy/uninstall.sh --purge    # also removes them
```
Wi-Fi profiles saved through MIRA (`MIRA <network>`) are **not** deleted
automatically (that could cut the robot off the network); the script lists
them. Remove deliberately from a local console: `nmcli connection delete "MIRA <network>"`.

## 9. To verify on the Jetson before relying on it

- NetworkManager version (`nmcli -v`) supports `AddAndActivateConnection2` with
  `persist=volatile` (expected on Ubuntu 22.04's 1.36), and `Update2` with
  `TO_DISK` turns the volatile trial into a normal saved profile.
- WPA3-only networks (key-mgmt `sae`) with the Jetson's Wi-Fi driver.
- `systemd-analyze security` score and that the syscall filter does not block
  dbus-python (`journalctl` shows a clean start).
- polkit results as in §5.
