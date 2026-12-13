"""Launcher. Python's isolated mode (-I) ignores PYTHONPATH and the current
folder, so the package directory is added explicitly here (and nothing else).

  python -I -B run.py check --config config.ini
  python -I -B run.py serve --config config.ini
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pose_service.__main__ import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
