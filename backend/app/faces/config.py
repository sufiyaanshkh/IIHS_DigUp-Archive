from __future__ import annotations

import base64
import binascii
import os
from dataclasses import dataclass, field
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[3]
_TRUE_VALUES = {"1", "true", "yes", "on"}
_FALSE_VALUES = {"0", "false", "no", "off", ""}


def enabled_from_env() -> bool:
    value = os.getenv("IIHS_FACES_ENABLED", "false").strip().lower()
    if value not in _TRUE_VALUES | _FALSE_VALUES:
        raise ValueError("IIHS_FACES_ENABLED must be a boolean")
    return value in _TRUE_VALUES


@dataclass(frozen=True)
class FacesConfig:
    data_dir: Path
    model_dir: Path
    encryption_key: bytes = field(repr=False)
    max_threads: int = 2
    worker_nice: int = 10
    unknown_face_policy: str = "discard"
    min_face_size: int = 80
    min_sharpness: float = 50.0
    min_detector_score: float = 0.8
    detector_floor_score: float = 0.1
    profile_pose_ratio: float = 0.35
    same_person_min_similarity: float = 0.45
    duplicate_warning_similarity: float = 0.75
    model_profile: str = "yunet_sface"
    auto_accept_threshold: float | None = None
    auto_accept_margin: float = 0.08
    scan_videos: bool = True
    det_size: int = 1024

    @classmethod
    def from_env(cls) -> FacesConfig:
        raw_key = os.getenv("IIHS_FACES_KEY", "")
        normalized_key = raw_key.replace("+", "-").replace("/", "_")
        try:
            key = base64.b64decode(normalized_key, altchars=b"-_", validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("IIHS_FACES_KEY must be a base64-encoded 32-byte key") from exc
        if len(key) != 32:
            raise ValueError("IIHS_FACES_KEY must be a base64-encoded 32-byte key")

        raw_threads = os.getenv("IIHS_FACES_MAX_THREADS", "2")
        try:
            max_threads = int(raw_threads)
        except ValueError as exc:
            raise ValueError("IIHS_FACES_MAX_THREADS must be 1 or 2") from exc
        if max_threads not in (1, 2):
            raise ValueError("IIHS_FACES_MAX_THREADS must be 1 or 2")

        raw_nice = os.getenv("IIHS_FACES_NICE", "10")
        try:
            worker_nice = int(raw_nice)
        except ValueError as exc:
            raise ValueError("IIHS_FACES_NICE must be between 0 and 19") from exc
        if not 0 <= worker_nice <= 19:
            raise ValueError("IIHS_FACES_NICE must be between 0 and 19")

        min_face_size = _env_int("IIHS_FACES_MIN_FACE_SIZE", 80, minimum=16, maximum=2048)
        min_sharpness = _env_float("IIHS_FACES_MIN_SHARPNESS", 50.0, minimum=0.0, maximum=10000.0)
        min_detector_score = _env_float("IIHS_FACES_MIN_DETECTOR_SCORE", 0.8, minimum=0.0, maximum=1.0)
        detector_floor_score = _env_float(
            "IIHS_FACES_DETECTOR_FLOOR_SCORE", 0.1, minimum=0.0, maximum=1.0
        )
        if detector_floor_score > min_detector_score:
            raise ValueError("IIHS_FACES_DETECTOR_FLOOR_SCORE cannot exceed the minimum detector score")
        profile_pose_ratio = _env_float("IIHS_FACES_PROFILE_POSE_RATIO", 0.35, minimum=0.0, maximum=2.0)
        same_person_similarity = _env_float(
            "IIHS_FACES_SAME_PERSON_MIN_SIMILARITY", 0.45, minimum=-1.0, maximum=1.0
        )
        duplicate_similarity = _env_float(
            "IIHS_FACES_DUPLICATE_WARNING_SIMILARITY", 0.75, minimum=-1.0, maximum=1.0
        )
        model_profile = os.getenv("IIHS_FACES_MODEL", "yunet_sface").strip().lower() or "yunet_sface"
        if model_profile not in ("yunet_sface", "arcface_l"):
            raise ValueError("IIHS_FACES_MODEL must be 'yunet_sface' or 'arcface_l'")
        raw_auto = os.getenv("IIHS_FACES_AUTO_ACCEPT_THRESHOLD", "").strip()
        auto_accept_threshold = (
            _env_float("IIHS_FACES_AUTO_ACCEPT_THRESHOLD", 0.5, minimum=0.0, maximum=1.0)
            if raw_auto else None
        )
        auto_accept_margin = _env_float("IIHS_FACES_AUTO_ACCEPT_MARGIN", 0.08, minimum=0.0, maximum=1.0)
        raw_scan_videos = os.getenv("IIHS_FACES_SCAN_VIDEOS", "true").strip().lower()
        if raw_scan_videos not in _TRUE_VALUES | _FALSE_VALUES:
            raise ValueError("IIHS_FACES_SCAN_VIDEOS must be a boolean")
        scan_videos = raw_scan_videos in _TRUE_VALUES
        det_size = _env_int("IIHS_FACES_DET_SIZE", 1024, minimum=320, maximum=1280)
        data_dir = Path(os.getenv("IIHS_FACES_DIR", str(PROJECT_ROOT / "var" / "faces"))).expanduser()
        return cls(
            data_dir=data_dir.resolve(),
            model_dir=(data_dir / "models").resolve(),
            encryption_key=key,
            max_threads=max_threads,
            worker_nice=worker_nice,
            min_face_size=min_face_size,
            min_sharpness=min_sharpness,
            min_detector_score=min_detector_score,
            detector_floor_score=detector_floor_score,
            profile_pose_ratio=profile_pose_ratio,
            same_person_min_similarity=same_person_similarity,
            duplicate_warning_similarity=duplicate_similarity,
            model_profile=model_profile,
            auto_accept_threshold=auto_accept_threshold,
            auto_accept_margin=auto_accept_margin,
            scan_videos=scan_videos,
            det_size=det_size,
        )


def _env_int(name: str, default: int, *, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer between {minimum} and {maximum}") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer between {minimum} and {maximum}")
    return value


def _env_float(name: str, default: float, *, minimum: float, maximum: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
    except ValueError as exc:
        raise ValueError(f"{name} must be between {minimum} and {maximum}") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value
