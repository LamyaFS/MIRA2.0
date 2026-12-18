"""A config.ini written by Windows PowerShell 5.1 (UTF-8 with BOM) must still load."""

from pathlib import Path

import pytest

from pose_service.config import Config, ConfigError, load_config


def test_config_with_bom_loads(tmp_path: Path) -> None:
    example = Path(__file__).resolve().parents[1] / "config.windows.example.ini"
    bom = tmp_path / "config.ini"
    bom.write_bytes(b"\xef\xbb\xbf" + example.read_bytes())
    plain = load_config(str(example))
    loaded = load_config(str(bom))
    assert loaded.model_path == plain.model_path
    assert loaded.mira15.run_dirs == plain.mira15.run_dirs


def test_the_kinect_is_the_only_live_camera(tmp_path: Path) -> None:
    example = Path(__file__).resolve().parents[1] / "config.windows.example.ini"
    assert Config().source == "kinect_v2"
    assert load_config(str(example)).camera_source == "kinect_v2"
    text = example.read_text(encoding="utf-8")
    webcam = tmp_path / "webcam.ini"
    webcam.write_text(text.replace("source = kinect_v2", "source = webcam"), encoding="utf-8")
    with pytest.raises(ConfigError, match="source must be one of"):
        load_config(str(webcam))
