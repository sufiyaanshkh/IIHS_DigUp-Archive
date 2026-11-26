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

    @classmethod
    def from_env(cls) -> FacesConfig:
        raw_key = os.getenv("IIHS_FACES_KEY", "")
        try:
            key = base64.b64decode(raw_key, altchars=b"-_", validate=True)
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

        data_dir = Path(os.getenv("IIHS_FACES_DIR", str(PROJECT_ROOT / "var" / "faces"))).expanduser()
        return cls(
            data_dir=data_dir.resolve(),
            model_dir=(data_dir / "models").resolve(),
            encryption_key=key,
            max_threads=max_threads,
            worker_nice=worker_nice,
        )
