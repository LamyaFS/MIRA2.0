"""Pose service configuration (INI file)."""

from __future__ import annotations

import configparser
import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath

from .cameras import WatchdogSettings, kinect_backend
from .faces import FaceSettings
from .identity import IdentitySettings
from .kinect_yolo import CameraSettings
from .mira15 import Mira15Settings
from .lifting import ExperimentalSettings
from .recorder import RecorderSettings
from .reps import DEFAULT_RULES, EXERCISES, MODES_TWO_SIDED, RepRule
from .scoring import DEFAULT_SHA256, ScoringSettings


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Config:
    model_path: str = ""
    model_sha256: str = "c74227d2fe43d4abaf439c8fa845d1366bfb559907cc50770b66536aec1a9833"
    listen_host: str = "127.0.0.1"
    listen_port: int = 8766
    # Kiosk origins allowed to read predictions (production kiosk, Vite dev server).
    allowed_origins: tuple[str, ...] = field(default=("http://127.0.0.1:8080", "http://127.0.0.1:5173"))
    # Camera at start (POST /v1/camera switches): none | synthetic (development only)
    # | kinect_v2 | webcam. kinect_yolo is the Jetson's older name for kinect_v2.
    source: str = "none"
    # 4 s windows: chosen from the KIMORE window evaluation (docs/activity-monitor.md).
    window_seconds: float = 4.0
    stride_seconds: float = 1.0
    min_frames: int = 10
    min_joint_fraction: float = 0.8
    # Set when the mirror check reports "x_direction".
    flip_x: bool = False
    mirror_hold_seconds: float = 1.0
    camera: CameraSettings = field(default_factory=CameraSettings)  # [camera], camera sources only
    reps: dict[str, RepRule] = field(default_factory=lambda: dict(DEFAULT_RULES))  # [reps.E1] ... [reps.E5]
    scoring: ScoringSettings = field(default_factory=ScoringSettings)  # [scoring]
    mira15: Mira15Settings = field(default_factory=Mira15Settings)
    faces: FaceSettings = field(default_factory=FaceSettings)  # [faces]
    identity: IdentitySettings = field(default_factory=IdentitySettings)  # [identity]
    watchdog: WatchdogSettings = field(default_factory=WatchdogSettings)  # [watchdog]
    idle_motion_fraction: float = 0.06  # [slots] idle_motion_fraction (provisional)
    # Testing only (docs/mira2/replay.md): [replay] kimore_root ("" = replay unavailable)
    # and the Kinect session recorder ([recorder]; off by default).
    replay_kimore_root: str = ""
    recorder: RecorderSettings = field(default_factory=RecorderSettings)
    # EXPERIMENTAL webcam mode ([experimental]; ON by default): MotionBERT-Lite 3-D lifting of
    # the webcam's 2-D keypoints (pose_service/lifting.py). Results are labelled experimental.
    experimental: ExperimentalSettings = field(default_factory=ExperimentalSettings)

    @property
    def camera_source(self) -> str | None:
        """The contract's camera ID to start with (None: no camera)."""
        return {"none": None, "kinect_yolo": "kinect_v2"}.get(self.source, self.source)

    def validate(self) -> "Config":
        # Loopback only: refuse to start on any other address.
        if self.listen_host != "127.0.0.1":
            raise ConfigError("listen_host must be 127.0.0.1")
        if not (1024 <= self.listen_port <= 65535):
            raise ConfigError("listen_port must be 1024-65535")
        for origin in self.allowed_origins:
            if not re.fullmatch(r"http://(127\.0\.0\.1|localhost):\d{2,5}", origin):
                raise ConfigError(f"allowed origin must be a loopback http origin: {origin}")
        if not re.fullmatch(r"[0-9a-f]{64}", self.model_sha256):
            raise ConfigError("model_sha256 must be 64 lowercase hex characters")
        if not self.model_path:
            raise ConfigError("model_path is required")
        if self.source not in SOURCES:
            raise ConfigError(f"source must be one of: {', '.join(SOURCES)}")
        if self.source in CAMERA_SOURCES:
            validate_camera(self.camera)
        if self.faces.enabled:
            validate_faces(self.faces)
        validate_identity(self.identity)
        validate_watchdog(self.watchdog)
        if self.replay_kimore_root and not _absolute(self.replay_kimore_root):
            raise ConfigError("[replay] kimore_root must be an absolute path")
        if self.recorder.dir and not _absolute(self.recorder.dir):
            raise ConfigError("[recorder] dir must be an absolute path")
        if not (10.0 <= self.recorder.segment_seconds <= 3600.0):
            raise ConfigError("[recorder] segment_seconds must be 10-3600")
        if not (0.01 <= self.idle_motion_fraction <= 0.5):
            raise ConfigError("[slots] idle_motion_fraction must be 0.01-0.5")
        if not (1.0 <= self.window_seconds <= 10.0):
            raise ConfigError("window_seconds must be 1-10")
        if not (0.25 <= self.stride_seconds <= self.window_seconds):
            raise ConfigError("stride_seconds must be 0.25 to window_seconds")
        if not (2 <= self.min_frames <= 1000):
            raise ConfigError("min_frames must be 2-1000")
        if not (0 < self.min_joint_fraction <= 1):
            raise ConfigError("min_joint_fraction must be in (0, 1]")
        if not (0.3 <= self.mirror_hold_seconds <= 5):
            raise ConfigError("mirror_hold_seconds must be 0.3-5")
        if set(self.reps) != set(EXERCISES):
            raise ConfigError("reps must define E1-E5")
        for code, rule in self.reps.items():
            try:
                rule.validate(code)
            except ValueError as error:
                raise ConfigError(f"[reps.{code}] {error}") from error
        if self.scoring.enabled:
            if not (PurePosixPath(self.scoring.model_dir).is_absolute() or PureWindowsPath(self.scoring.model_dir).is_absolute()):
                raise ConfigError("[scoring] model_dir must be an absolute path")
            for code, digest in self.scoring.sha256.items():
                if not re.fullmatch(r"[0-9a-f]{64}", digest):
                    raise ConfigError(f"[scoring] sha256_{code.lower()} must be 64 lowercase hex characters")
        if self.mira15.enabled:
            validate_mira15(self.mira15)
            if self.scoring.enabled:
                raise ConfigError("[mira15] and [scoring] cannot both be enabled")
            # libfreenect2 can give the colour image MIRA15 was set up with; the Kinect SDK
            # camera gives the registered 512x424 image only (docs/mira2/pose-service.md).
            if self.source in ("kinect_yolo", "kinect_v2") and kinect_backend(self.camera) == "freenect2" \
                    and self.camera.image != "color":
                raise ConfigError("[mira15] needs [camera] image = color")
        return self


SOURCES = ("none", "synthetic", "kinect_yolo", "kinect_v2", "webcam")
CAMERA_SOURCES = ("kinect_yolo", "kinect_v2", "webcam")


def _absolute(path: str) -> bool:
    return PurePosixPath(path).is_absolute() or PureWindowsPath(path).is_absolute()


def validate_mira15(m: Mira15Settings) -> None:
    if not _absolute(m.root):
        raise ConfigError("[mira15] root must be an absolute path")
    if not m.run_dirs:
        raise ConfigError("[mira15] run_dirs must name at least one run")
    for run in m.run_dirs:
        if _absolute(run) or ".." in PurePosixPath(run.replace("\\", "/")).parts:
            raise ConfigError("[mira15] run_dirs must be relative to root")
    if not re.fullmatch(r"auto|cpu|cuda(:\d)?", m.device):
        raise ConfigError("[mira15] device must be auto, cpu, cuda or cuda:N")
    if m.results_file and not _absolute(m.results_file):
        raise ConfigError("[mira15] results_file must be an absolute path")
    if not m.checkpoint_sha256sums:
        raise ConfigError("[mira15] checkpoint_sha256sums must list every checkpoint "
                          "(the output of sha256sum <root>/runs/*/ex*/best.pt, each line indented)")
    runs = {PurePosixPath(r.replace("\\", "/")).as_posix() for r in m.run_dirs}
    for rel, digest in m.checkpoint_sha256sums:
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ConfigError(f"[mira15] checkpoint_sha256sums: bad SHA-256 for {rel}")
        path = PurePosixPath(rel)
        if path.is_absolute() or ".." in path.parts or str(path.parent.parent) not in runs \
                or not re.fullmatch(r"ex[^/]*", path.parent.name) or path.name != "best.pt":
            raise ConfigError(f"[mira15] checkpoint_sha256sums: {rel} is not <run_dir>/ex*/best.pt under root")


def validate_identity(i: IdentitySettings) -> None:
    if not (0.05 <= i.nearby_iou <= 0.9 and 0.0 <= i.swap_distance <= 2.0):
        raise ConfigError("[identity] nearby_iou must be 0.05-0.9 and swap_distance 0-2")
    if not (1.0 <= i.assign_ambiguity_ratio <= 5.0 and 1 <= i.max_templates <= 10):
        raise ConfigError("[identity] assign_ambiguity_ratio must be 1-5 and max_templates 1-10")


def validate_watchdog(w: WatchdogSettings) -> None:
    if not (0.5 <= w.stall_seconds <= 30 and 0.1 <= w.stale_seconds <= w.stall_seconds):
        raise ConfigError("[watchdog] need 0.5 <= stall_seconds <= 30 and 0.1 <= stale_seconds <= stall_seconds")
    if not (0 <= w.min_fps <= 60 and 5 <= w.slow_seconds <= 600 and w.slow_cooldown_seconds >= w.slow_seconds):
        raise ConfigError("[watchdog] min_fps 0-60, slow_seconds 5-600, slow_cooldown_seconds >= slow_seconds")
    if not w.backoff_seconds or not all(0.5 <= b <= 120 for b in w.backoff_seconds):
        raise ConfigError("[watchdog] backoff_seconds: comma-separated values of 0.5-120")


def validate_camera(c: CameraSettings) -> None:
    if not (PurePosixPath(c.yolo_model).is_absolute() or PureWindowsPath(c.yolo_model).is_absolute()):
        raise ConfigError("[camera] yolo_model must be an absolute path to a local file")
    if not re.fullmatch(r"[0-9a-f]{64}", c.yolo_sha256):
        raise ConfigError("[camera] yolo_sha256 must be the file's SHA-256 (64 lowercase hex characters)")
    if not (160 <= c.imgsz <= 1280 and c.imgsz % 32 == 0):
        raise ConfigError("[camera] imgsz must be a multiple of 32 in 160-1280")
    if c.preview_port and not (1024 <= c.preview_port <= 65535):
        raise ConfigError("[camera] preview_port must be 0 (off) or 1024-65535")
    if not re.fullmatch(r"auto|cpu|cuda(:\d)?|\d", c.device):
        raise ConfigError("[camera] device must be auto, cpu, cuda, cuda:N or N")
    if not (0.05 <= c.person_conf <= 0.95 and 0.05 <= c.keypoint_conf <= 0.95):
        raise ConfigError("[camera] person_conf and keypoint_conf must be 0.05-0.95")
    if not (1 <= c.depth_patch_px <= 15):
        raise ConfigError("[camera] depth_patch_px must be 1-15")
    if not (0.3 <= c.depth_min_m < c.depth_max_m <= 8.0):
        raise ConfigError("[camera] depth range must satisfy 0.3 <= depth_min_m < depth_max_m <= 8")
    if c.packet_pipeline not in ("auto", "cuda", "opengl", "cpu"):
        raise ConfigError("[camera] packet_pipeline must be auto, cuda, opengl or cpu")
    if c.image not in ("registered", "color"):
        raise ConfigError("[camera] image must be registered or color")
    if c.kinect_backend not in ("auto", "sdk", "freenect2"):
        raise ConfigError("[camera] kinect_backend must be auto, sdk or freenect2")
    if not (0 <= c.webcam_index <= 9):
        raise ConfigError("[camera] webcam_index must be 0-9")
    if not (160 <= c.webcam_width <= 3840 and 120 <= c.webcam_height <= 2160):
        raise ConfigError("[camera] webcam_width/webcam_height out of range")
    if c.webcam_fourcc and not re.fullmatch(r"[A-Z0-9]{4}", c.webcam_fourcc):
        raise ConfigError("[camera] webcam_fourcc must be empty or 4 characters, e.g. MJPG")


def validate_faces(f: FaceSettings) -> None:
    for name in ("detector", "recognizer"):
        if not _absolute(getattr(f, f"{name}_model")):
            raise ConfigError(f"[faces] {name}_model must be an absolute path")
        if not re.fullmatch(r"[0-9a-f]{64}", getattr(f, f"{name}_sha256")):
            raise ConfigError(f"[faces] {name}_sha256 must be 64 lowercase hex characters")
    if not (0.0 < f.match_threshold < 1.0 and 0.0 <= f.match_margin < 1.0 and 0.5 <= f.detect_score < 1.0):
        raise ConfigError("[faces] match_threshold, match_margin or detect_score out of range")
    if not (16 <= f.min_face_px <= f.enroll_min_face_px <= 512):
        raise ConfigError("[faces] need 16 <= min_face_px <= enroll_min_face_px <= 512")
    if not (1 <= f.enroll_samples <= 20 and 2.0 <= f.enroll_seconds <= 15.0):
        raise ConfigError("[faces] enroll_samples must be 1-20 and enroll_seconds 2-15")
    if not (0.0 < f.enroll_pair_consistency <= f.enroll_consistency < 1.0 and 0.0 <= f.enroll_min_sharpness <= 1000):
        raise ConfigError("[faces] need 0 < enroll_pair_consistency <= enroll_consistency < 1 and "
                          "enroll_min_sharpness 0-1000")


def _camera(parser: configparser.ConfigParser, source: str) -> CameraSettings:
    # kinect_yolo is the Jetson's libfreenect2 camera by name.
    d = CameraSettings(kinect_backend="freenect2" if source.strip() == "kinect_yolo" else "auto")
    if not parser.has_section("camera"):
        return d
    c = parser["camera"]
    return CameraSettings(
        yolo_model=c.get("yolo_model", d.yolo_model).strip(),
        yolo_sha256=c.get("yolo_sha256", d.yolo_sha256).strip().lower(),
        imgsz=int(c.get("imgsz", d.imgsz)),
        device=c.get("device", d.device).strip(),
        person_conf=float(c.get("person_conf", d.person_conf)),
        keypoint_conf=float(c.get("keypoint_conf", d.keypoint_conf)),
        depth_patch_px=int(c.get("depth_patch_px", d.depth_patch_px)),
        depth_min_m=float(c.get("depth_min_m", d.depth_min_m)),
        depth_max_m=float(c.get("depth_max_m", d.depth_max_m)),
        packet_pipeline=c.get("packet_pipeline", d.packet_pipeline).strip(),
        swap_left_right=c.getboolean("swap_left_right", fallback=d.swap_left_right),
        image=c.get("image", d.image).strip(),
        unmirror=c.getboolean("unmirror", fallback=d.unmirror),
        preview_port=int(c.get("preview_port", d.preview_port)),
        kinect_backend=c.get("kinect_backend", d.kinect_backend).strip(),
        webcam_index=int(c.get("webcam_index", d.webcam_index)),
        webcam_width=int(c.get("webcam_width", d.webcam_width)),
        webcam_height=int(c.get("webcam_height", d.webcam_height)),
        webcam_fourcc=c.get("webcam_fourcc", d.webcam_fourcc).strip().upper(),
    )


def _faces(parser: configparser.ConfigParser) -> FaceSettings:
    """[faces]: off unless enabled = true; model files with pinned SHA-256 and the thresholds."""
    d = FaceSettings()
    if not parser.has_section("faces"):
        return d
    sec = parser["faces"]
    keys = {"enabled", "detector_model", "detector_sha256", "recognizer_model", "recognizer_sha256",
            "match_threshold", "match_margin", "detect_score", "min_face_px", "enroll_min_face_px",
            "enroll_samples", "enroll_seconds", "enroll_consistency", "enroll_pair_consistency",
            "enroll_min_sharpness"}
    unknown = set(sec) - keys
    if unknown:
        raise ConfigError(f"[faces] unknown keys: {', '.join(sorted(unknown))}")
    return FaceSettings(
        enabled=sec.getboolean("enabled", fallback=False),
        detector_model=sec.get("detector_model", d.detector_model).strip(),
        detector_sha256=sec.get("detector_sha256", d.detector_sha256).strip().lower(),
        recognizer_model=sec.get("recognizer_model", d.recognizer_model).strip(),
        recognizer_sha256=sec.get("recognizer_sha256", d.recognizer_sha256).strip().lower(),
        match_threshold=float(sec.get("match_threshold", d.match_threshold)),
        match_margin=float(sec.get("match_margin", d.match_margin)),
        detect_score=float(sec.get("detect_score", d.detect_score)),
        min_face_px=int(sec.get("min_face_px", d.min_face_px)),
        enroll_min_face_px=int(sec.get("enroll_min_face_px", d.enroll_min_face_px)),
        enroll_samples=int(sec.get("enroll_samples", d.enroll_samples)),
        enroll_seconds=float(sec.get("enroll_seconds", d.enroll_seconds)),
        enroll_consistency=float(sec.get("enroll_consistency", d.enroll_consistency)),
        enroll_pair_consistency=float(sec.get("enroll_pair_consistency", d.enroll_pair_consistency)),
        enroll_min_sharpness=float(sec.get("enroll_min_sharpness", d.enroll_min_sharpness)),
    )


def _section(parser: configparser.ConfigParser, name: str, keys: set[str]):
    if not parser.has_section(name):
        return {}
    sec = parser[name]
    unknown = set(sec) - keys
    if unknown:
        raise ConfigError(f"[{name}] unknown keys: {', '.join(sorted(unknown))}")
    return sec


def _identity(parser: configparser.ConfigParser) -> IdentitySettings:
    d = IdentitySettings()
    sec = _section(parser, "identity", {"nearby_iou", "swap_distance", "assign_ambiguity_ratio", "max_templates"})
    return IdentitySettings(
        nearby_iou=float(sec.get("nearby_iou", d.nearby_iou)),
        swap_distance=float(sec.get("swap_distance", d.swap_distance)),
        assign_ambiguity_ratio=float(sec.get("assign_ambiguity_ratio", d.assign_ambiguity_ratio)),
        max_templates=int(sec.get("max_templates", d.max_templates)),
    )


def _watchdog(parser: configparser.ConfigParser) -> WatchdogSettings:
    d = WatchdogSettings()
    sec = _section(parser, "watchdog", {"stall_seconds", "stale_seconds", "min_fps", "slow_seconds",
                                        "slow_cooldown_seconds", "backoff_seconds", "stable_seconds",
                                        "first_frame_seconds"})
    backoff = sec.get("backoff_seconds")
    return WatchdogSettings(
        stall_seconds=float(sec.get("stall_seconds", d.stall_seconds)),
        first_frame_seconds=float(sec.get("first_frame_seconds", d.first_frame_seconds)),
        stale_seconds=float(sec.get("stale_seconds", d.stale_seconds)),
        min_fps=float(sec.get("min_fps", d.min_fps)),
        slow_seconds=float(sec.get("slow_seconds", d.slow_seconds)),
        slow_cooldown_seconds=float(sec.get("slow_cooldown_seconds", d.slow_cooldown_seconds)),
        backoff_seconds=tuple(float(b) for b in backoff.split(",") if b.strip()) if backoff else d.backoff_seconds,
        stable_seconds=float(sec.get("stable_seconds", d.stable_seconds)),
    )


def _reps(parser: configparser.ConfigParser) -> dict[str, RepRule]:
    """[reps.E1] ... [reps.E5]: thresholds per exercise. E1 is always 'up' and E5
    always 'down'; E2-E4 may choose 'cycle' (left + right = 1, default) or 'side'."""
    rules = dict(DEFAULT_RULES)
    for code in EXERCISES:
        name = f"reps.{code}"
        if not parser.has_section(name):
            continue
        sec, base = parser[name], DEFAULT_RULES[code]
        unknown = set(sec) - {"mode", "enter", "exit", "min_rep_seconds", "max_rep_seconds", "baseline_seconds"}
        if unknown:
            raise ConfigError(f"[{name}] unknown keys: {', '.join(sorted(unknown))}")
        mode = sec.get("mode", base.mode).strip()
        if base.mode in MODES_TWO_SIDED and mode not in MODES_TWO_SIDED:
            raise ConfigError(f"[{name}] mode must be cycle or side")
        if base.mode not in MODES_TWO_SIDED and mode != base.mode:
            raise ConfigError(f"[{name}] mode is fixed to {base.mode}")
        rules[code] = RepRule(
            mode=mode,
            enter=float(sec.get("enter", base.enter)),
            exit=float(sec.get("exit", base.exit)),
            min_rep_seconds=float(sec.get("min_rep_seconds", base.min_rep_seconds)),
            max_rep_seconds=float(sec.get("max_rep_seconds", base.max_rep_seconds)),
            unit=base.unit,
            experimental=base.experimental,
            baseline_seconds=float(sec.get("baseline_seconds", base.baseline_seconds)),
        )
    return rules


def _scoring(parser: configparser.ConfigParser) -> ScoringSettings:
    """[scoring]: off unless enabled = true. The model files and their pinned
    SHA-256 values; the service refuses to start on any mismatch."""
    d = ScoringSettings()
    if not parser.has_section("scoring"):
        return d
    sec = parser["scoring"]
    unknown = set(sec) - {"enabled", "model_dir"} - {f"sha256_e{n}" for n in range(1, 6)}
    if unknown:
        raise ConfigError(f"[scoring] unknown keys: {', '.join(sorted(unknown))}")
    sha = {code: sec.get(f"sha256_{code.lower()}", DEFAULT_SHA256[code]).strip().lower() for code in EXERCISES}
    return ScoringSettings(enabled=sec.getboolean("enabled", fallback=False),
                           model_dir=sec.get("model_dir", "").strip(), sha256=sha)


def _mira15(parser: configparser.ConfigParser) -> Mira15Settings:
    d = Mira15Settings()
    if not parser.has_section("mira15"):
        return d
    sec = parser["mira15"]
    unknown = set(sec) - {"enabled", "root", "run_dirs", "camera_config", "device", "results_file", "checkpoint_sha256sums"}
    if unknown:
        raise ConfigError(f"[mira15] unknown keys: {', '.join(sorted(unknown))}")
    runs = sec.get("run_dirs")
    return Mira15Settings(
        enabled=sec.getboolean("enabled", fallback=False),
        root=sec.get("root", d.root).strip(),
        run_dirs=tuple(r.strip() for r in runs.split(",") if r.strip()) if runs else d.run_dirs,
        camera_config=sec.get("camera_config", d.camera_config).strip(),
        device=sec.get("device", d.device).strip(),
        results_file=sec.get("results_file", d.results_file).strip(),
        checkpoint_sha256sums=_sha256sums(sec.get("checkpoint_sha256sums", ""), sec.get("root", d.root).strip()),
    )


def _sha256sums(text: str, root: str) -> tuple[tuple[str, str], ...]:
    """Lines of `sha256sum` output ("<hash>  <path>", path absolute under root or
    relative to it) -> ((relative path, hash), ...)."""
    out = []
    prefix = root.rstrip("/") + "/"
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            raise ConfigError(f"[mira15] checkpoint_sha256sums: expected '<sha256>  <path>', got {line!r}")
        digest, path = parts[0].lower(), parts[1].strip().lstrip("*")
        if path.startswith(prefix):
            path = path[len(prefix):]
        elif path.startswith("/"):
            raise ConfigError(f"[mira15] checkpoint_sha256sums: {path} is not under root {root}")
        if any(rel == path for rel, _ in out):
            raise ConfigError(f"[mira15] checkpoint_sha256sums: {path} listed twice")
        out.append((path, digest))
    return tuple(out)


def _recorder(parser: configparser.ConfigParser) -> RecorderSettings:
    sec = _section(parser, "recorder", {"enabled", "dir", "segment_seconds"})
    d = RecorderSettings()
    enabled = parser.getboolean("recorder", "enabled", fallback=False) if parser.has_section("recorder") else False
    return RecorderSettings(enabled=enabled, dir=sec.get("dir", d.dir).strip(),
                            segment_seconds=float(sec.get("segment_seconds", d.segment_seconds)))


def _experimental(parser: configparser.ConfigParser) -> ExperimentalSettings:
    sec = _section(parser, "experimental", {"webcam_lifting", "window_frames", "device", "motionbert_dir"})
    d = ExperimentalSettings()
    on = parser.getboolean("experimental", "webcam_lifting", fallback=d.webcam_lifting) \
        if parser.has_section("experimental") else d.webcam_lifting
    window = int(sec.get("window_frames", d.window_frames))
    if not (27 <= window <= 243):
        raise ConfigError("[experimental] window_frames must be 27-243")
    device = sec.get("device", d.device).strip()
    if device not in ("auto", "cpu", "cuda") and not device.startswith("cuda:"):
        raise ConfigError("[experimental] device must be auto, cpu or cuda[:N]")
    directory = sec.get("motionbert_dir", d.motionbert_dir).strip()
    if directory and not _absolute(directory):
        raise ConfigError("[experimental] motionbert_dir must be an absolute path")
    return ExperimentalSettings(webcam_lifting=on, window_frames=window, device=device, motionbert_dir=directory)


def load_config(path: str) -> Config:
    parser = configparser.ConfigParser(interpolation=None)
    if not Path(path).is_file():
        raise ConfigError(f"config file not found: {path}")
    parser.read(path, encoding="utf-8-sig")  # also accepts a BOM (Windows PowerShell 5.1)
    section = parser["service"] if parser.has_section("service") else {}
    d = Config()
    try:
        origins = section.get("allowed_origins")
        return Config(
            model_path=section.get("model_path", d.model_path),
            model_sha256=section.get("model_sha256", d.model_sha256).strip().lower(),
            listen_host=section.get("listen_host", d.listen_host),
            listen_port=int(section.get("listen_port", d.listen_port)),
            allowed_origins=tuple(o.strip() for o in origins.split(",") if o.strip()) if origins else d.allowed_origins,
            source=section.get("source", d.source),
            window_seconds=float(section.get("window_seconds", d.window_seconds)),
            stride_seconds=float(section.get("stride_seconds", d.stride_seconds)),
            min_frames=int(section.get("min_frames", d.min_frames)),
            min_joint_fraction=float(section.get("min_joint_fraction", d.min_joint_fraction)),
            flip_x=parser.getboolean("service", "flip_x", fallback=d.flip_x) if parser.has_section("service") else d.flip_x,
            mirror_hold_seconds=float(section.get("mirror_hold_seconds", d.mirror_hold_seconds)),
            camera=_camera(parser, section.get("source", d.source)),
            reps=_reps(parser),
            scoring=_scoring(parser),
            mira15=_mira15(parser),
            faces=_faces(parser),
            identity=_identity(parser),
            watchdog=_watchdog(parser),
            idle_motion_fraction=float(_section(parser, "slots", {"idle_motion_fraction"})
                                       .get("idle_motion_fraction", d.idle_motion_fraction)),
            replay_kimore_root=_section(parser, "replay", {"kimore_root"}).get("kimore_root", "").strip(),
            recorder=_recorder(parser),
            experimental=_experimental(parser),
        ).validate()
    except ValueError as error:
        raise ConfigError(f"invalid value: {error}") from error
