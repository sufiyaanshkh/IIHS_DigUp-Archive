from __future__ import annotations

import hashlib
import os
import shutil
import statx
import threading
import uuid
from pathlib import Path

from app.core.engine_config import PROJECT_ROOT

ALLOWED_PREVIEW_PIXELS = frozenset({320, 640, 1024, 2048})
_EVICT_LOCK = threading.Lock()


class PreviewCache:
    def __init__(self, cache_dir: Path | None = None, max_bytes: int | None = None) -> None:
        raw_dir = os.getenv("IIHS_PREVIEW_CACHE_DIR")
        self.cache_dir = (
            cache_dir
            if cache_dir is not None
            else (Path(raw_dir).expanduser().resolve() if raw_dir else (PROJECT_ROOT / "var" / "cache" / "previews"))
        )
        raw_mb = os.getenv("IIHS_PREVIEW_CACHE_MAX_MB", "256")
        try:
            mb = max(8, int(raw_mb))
        except ValueError:
            mb = 256
        self.max_bytes = max_bytes if max_bytes is not None else mb * 1024 * 1024
        self._evict_lock = _EVICT_LOCK

    def _ensure_dir(self) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.cache_dir, 0o700)
        except OSError:
            pass

    @staticmethod
    def cache_key(
        source_path: Path,
        *,
        size: int,
        mtime_ns: int,
        loc: float | None,
        pixels: int,
        frame_only: bool,
    ) -> str:
        loc_part = "" if loc is None else f"{loc:.3f}"
        payload = f"{source_path.resolve()}|{size}|{mtime_ns}|{int(frame_only)}|{loc_part}|{pixels}"
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    @staticmethod
    def etag_for(key: str) -> str:
        return f'"{key[:32]}"'

    def get(self, key: str) -> Path | None:
        target = self.cache_dir / f"{key}.jpg"
        if target.is_file():
            try:
                os.utime(target, None)
            except OSError:
                pass
            return target
        return None

    def put(self, key: str, rendered_path: Path) -> Path:
        self._ensure_dir()
        target = self.cache_dir / f"{key}.jpg"
        tmp = self.cache_dir / f".{key}.{uuid.uuid4().hex}.tmp"
        shutil.copyfile(rendered_path, tmp)
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, target)
        self._evict_if_needed()
        return target

    def _evict_if_needed(self) -> None:
        with self._evict_lock:
            try:
                entries: list[tuple[float, int, Path]] = []
                for p in self.cache_dir.iterdir():
                    if p.suffix != ".jpg":
                        continue
                    try:
                        st = p.stat()
                    except OSError:
                        continue
                    if not stat.S_ISREG(st.st_mode):
                        continue
                    entries.append((st.st_mtime, st.st_size, p))
            except OSError:
                return
            total = sum(size for _, size, _ in entries)
            if total <= self.max_bytes:
                return
            entries.sort(key=lambda item: item[0])
            for _, size, path in entries:
                if total <= self.max_bytes:
                    break
                try:
                    path.unlink(missing_ok=True)
                    total -= size
                except OSError:
                    pass
