"""MIRA network agent: a local, loopback-only HTTP service on the Jetson that
lets the kiosk's admin screen manage Wi-Fi through NetworkManager (D-Bus).

Security model (see README.md):
- binds to 127.0.0.1 only; checks Host, Origin and a custom header;
- every Wi-Fi endpoint needs an admin session from the admin PIN;
- the PIN is stored only as a scrypt hash; PINs and Wi-Fi passwords are never
  logged or written to disk by this service (NetworkManager stores saved Wi-Fi
  passwords in its own root-only connection files);
- runs as the unprivileged user ``mira-net`` with a polkit rule granting only
  the NetworkManager actions it needs.
"""

__version__ = "0.1.0"
