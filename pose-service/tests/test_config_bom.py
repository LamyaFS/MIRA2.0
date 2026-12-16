"""A config.ini written by Windows PowerShell 5.1 (UTF-8 with BOM) must still load."""

from pathlib import Path

from pose_service.config import load_config


def test_config_with_bom_loads(tmp_path: Path) -> None:
    example = Path(__file__).resolve().parents[1] / "config.windows.example.ini"
    bom = tmp_path / "config.ini"
    bom.write_bytes(b"\xef\xbb\xbf" + example.read_bytes())
    plain = load_config(str(example))
    loaded = load_config(str(bom))
    assert loaded.model_path == plain.model_path
    assert loaded.mira15.run_dirs == plain.mira15.run_dirs
