#!/usr/bin/python3 -IB
"""Launcher used by systemd. Python's isolated mode (-I) ignores PYTHONPATH and
the script directory, so the package directory is added explicitly here (and
nothing else)."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mira_network_agent.__main__ import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
