from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import shutil
import sqlite3
import stat
import struct
import subprocess
import tempfile
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

from app.core.engine_config import EngineSettings
from app.faces.adapter import FaceModelAdapter
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect
from app.faces.enrollment import (
    EnrollmentError,
    _detect,
    _embedding,
    _lighting,
    _open_image,
    _pose,
    _read_stable_file,
    _sharpness,
)


_PIPELINE_VERSION = "faces-v1"
_INDEX_SCHEMA_VERSION = 5
_MAX_IMAGE_BYTES = 128 * 1024 * 1024
_MAX_VIDEO_FRAMES = 500
_VIDEO_INTERVAL_SECONDS = 5
_VIDEO_TIMEOUT_SECONDS = 180
_VIDEO_TIMESTAMP = re.compile(r"n:\s*(\d+).*?pts_time:([0-9.]+)")
log = logging.getLogger(__name__)


class ScanSafetyError(RuntimeError):
    pass


class ScanStopped(RuntimeError):
    pass


class ScanAlreadyClaimed(RuntimeError):
    pass


@dataclass(frozen=True)
class IndexedMedia:
    root: Path
    root_id: str
    path: Path
    relative_path: str
    kind: str
    size: int
    mtime_ns: int


def _is_inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _verified_directory(path: Path) -> Path:
    if path.is_symlink():
        raise ScanSafetyError("A configured source is unavailable or has an uncertain identity")
    try:
        resolved = path.resolve(strict=True)
        if not resolved.is_dir():
            raise ScanSafetyError("A configured source is unavailable or has an uncertain identity")
        with os.scandir(resolved):
            pass
        return resolved
    except OSError as exc:
        raise ScanSafetyError("A configured source is unavailable or unreadable") from exc


def source_root_id(root: Path) -> str:
    metadata = root.stat()
    identity = f"{os.path.normcase(str(root))}\0{metadata.st_dev}\0{metadata.st_ino}"
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]


def _read_only_index(index_path: Path) -> sqlite3.Connection:
    if index_path.is_symlink() or not index_path.is_file():
        raise ScanSafetyError("The DigUp index is unavailable or has an uncertain identity")
    connection: sqlite3.Connection | None = None
    try:
        uri = f"file:{quote(str(index_path.resolve(strict=True)))}?mode=ro"
        connection = sqlite3.connect(uri, uri=True, timeout=5)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA query_only = ON")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version != _INDEX_SCHEMA_VERSION:
            raise ScanSafetyError("The DigUp index schema is not supported; scanning is paused")
        columns = {
            row["name"] for row in connection.execute("PRAGMA table_info(files)").fetchall()
        }
        required = {"id", "path", "kind", "size", "mtime", "inode", "device", "state"}
        if not required.issubset(columns):
            raise ScanSafetyError("The DigUp index schema is incomplete; scanning is paused")
        return connection
    except ScanSafetyError:
        if connection is not None:
            connection.close()
        raise
    except (OSError, sqlite3.Error) as exc:
        if connection is not None:
            connection.close()
        raise ScanSafetyError("The DigUp index is unreadable; scanning is paused") from exc


def _canonical_root_pairs(
    configured_roots: tuple[Path, ...],
) -> tuple[tuple[Path, Path], ...]:
    """Verify connected roots, skip disconnected drives, deduplicate, and keep outermost roots."""
    verified: list[tuple[Path, Path]] = []
    seen: set[Path] = set()
    first_error: ScanSafetyError | None = None
    for configured in configured_roots:
        if configured.is_symlink():
            raise ScanSafetyError("A configured source is unavailable or has an uncertain identity")
        try:
            resolved = _verified_directory(configured)
        except ScanSafetyError as exc:
            if first_error is None:
                first_error = exc
            continue
        if resolved in seen:
            continue
        seen.add(resolved)
        verified.append((Path(os.path.abspath(configured)), resolved))
    if not verified:
        if first_error is not None:
            raise first_error
        raise ScanSafetyError("A configured source is unavailable or unreadable")
    outermost: list[tuple[Path, Path]] = []
    for configured, resolved in verified:
        if any(
            other_resolved != resolved and _is_inside(resolved, other_resolved)
            for _, other_resolved in verified
        ):
            continue
        outermost.append((configured, resolved))
    return tuple(outermost)


def enumerate_indexed_media(
    settings: EngineSettings,
    *,
    include_videos: bool = True,
) -> list[IndexedMedia]:
    root_pairs = _canonical_root_pairs(settings.roots)
    exclusions_list: list[Path] = []
    for path in settings.excluded_folders:
        if path.is_symlink():
            raise ScanSafetyError("A configured source is unavailable or has an uncertain identity")
        try:
            exclusions_list.append(_verified_directory(path))
        except ScanSafetyError:
            continue
    exclusions = tuple(exclusions_list)
    if settings.index_dir.is_symlink() or not settings.index_dir.is_dir():
        raise ScanSafetyError("The DigUp index location is unavailable or has an uncertain identity")
    index_path = settings.index_dir / "index.sqlite"
    connection = _read_only_index(index_path)
    candidates: list[IndexedMedia] = []
    try:
        kind_filter = "('image', 'video')" if include_videos else "('image')"
        rows = connection.execute(
            "SELECT path, kind, size, mtime, inode, device FROM files "
            f"WHERE state = 'done' AND kind IN {kind_filter} "
            "ORDER BY CASE WHEN kind = 'image' THEN 0 ELSE 1 END, id"
        ).fetchall()
        for row in rows:
            indexed_path = Path(row["path"])
            if not indexed_path.is_absolute():
                raise ScanSafetyError("An indexed media path has an uncertain identity")
            lexical_check = Path(os.path.abspath(indexed_path))
            if not any(
                _is_inside(lexical_check, Path(os.path.abspath(configured_root)))
                or _is_inside(lexical_check, root)
                for configured_root, root in root_pairs
            ):
                continue
            if indexed_path.is_symlink():
                raise ScanSafetyError("An indexed media path has an uncertain identity")
            try:
                actual = indexed_path.resolve(strict=True)
            except OSError:
                continue
            matched_roots = [
                (configured_root, root)
                for configured_root, root in root_pairs
                if _is_inside(actual, root)
            ]
            if len(matched_roots) != 1:
                raise ScanSafetyError("An indexed media file is outside the configured source roots")
            configured_root, root = matched_roots[0]
            if any(_is_inside(actual, exclusion) for exclusion in exclusions):
                continue
            if actual.suffix.casefold().lstrip(".") in settings.excluded_extensions:
                continue
            relative = actual.relative_to(root)
            lexical_roots = (configured_root, root)
            expected_paths = {
                Path(os.path.abspath(lexical_root / relative))
                for lexical_root in lexical_roots
            }
            lexical_indexed = Path(os.path.abspath(indexed_path))
            if lexical_indexed not in expected_paths:
                raise ScanSafetyError("An indexed media path contains an alias; scanning is paused")
            lexical_root = next(
                lexical for lexical in lexical_roots
                if Path(os.path.abspath(lexical / relative)) == lexical_indexed
            )
            current = lexical_root
            for component in relative.parts:
                current = current / component
                if current.is_symlink():
                    raise ScanSafetyError("An indexed media path contains a symbolic link")
            try:
                metadata = actual.stat()
                indexed_mtime_ns = int(round(float(row["mtime"]) * 1_000_000_000))
                indexed_size = int(row["size"])
                indexed_inode = int(row["inode"])
                indexed_device = int(row["device"])
            except (OSError, TypeError, ValueError) as exc:
                raise ScanSafetyError("An indexed media record is incomplete; scanning is paused") from exc
            if (not stat.S_ISREG(metadata.st_mode)
                    or metadata.st_size != indexed_size
                    or metadata.st_ino != indexed_inode
                    or abs(metadata.st_mtime_ns - indexed_mtime_ns) > 1_000_000):
                continue
            try:
                root_id = source_root_id(root)
            except OSError as exc:
                raise ScanSafetyError("A configured source changed during scanning") from exc
            candidates.append(IndexedMedia(
                root=root,
                root_id=root_id,
                path=actual,
                relative_path=relative.as_posix(),
                kind=str(row["kind"]),
                size=metadata.st_size,
                mtime_ns=metadata.st_mtime_ns,
            ))
    except sqlite3.Error as exc:
        raise ScanSafetyError("The DigUp index could not be read completely; scanning is paused") from exc
    finally:
        connection.close()
    return candidates


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _scan_state(config: FacesConfig) -> dict:
    with connect(config) as connection:
        row = connection.execute(
            "SELECT value FROM pipeline_meta WHERE key='media_scan'"
        ).fetchone()
    if row is None:
        return {
            "state": "idle", "done": 0, "total": 0, "detections": 0,
            "errors": 0, "message": None,
        }
    try:
        value = json.loads(row["value"])
    except (TypeError, json.JSONDecodeError):
        return {"state": "failed", "done": 0, "total": 0, "detections": 0,
                "errors": 1, "message": "Scan status could not be read"}
    return value if isinstance(value, dict) else {"state": "failed", "done": 0, "total": 0,
                                                   "detections": 0, "errors": 1,
                                                   "message": "Scan status is invalid"}


def _write_scan_state(config: FacesConfig, state: dict) -> None:
    with connect(config) as connection:
        connection.execute(
            "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('media_scan',?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            (json.dumps(state, separators=(",", ":"), sort_keys=True), _utc_now()),
        )


def _claim_scan(
    config: FacesConfig,
    state: dict,
    *,
    expected_job_id: str | None = None,
) -> None:
    with connect(config) as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute(
            "SELECT value FROM pipeline_meta WHERE key='media_scan'"
        ).fetchone()
        current = {}
        if row is not None:
            try:
                parsed = json.loads(row["value"])
                current = parsed if isinstance(parsed, dict) else {}
            except (TypeError, json.JSONDecodeError):
                current = {}
        if current.get("state") in {"queued", "scanning", "paused"}:
            if expected_job_id is None or current.get("job_id") != expected_job_id:
                connection.rollback()
                raise ScanAlreadyClaimed("A media scan is already claimed by another worker")
        elif expected_job_id is not None:
            connection.rollback()
            raise ScanAlreadyClaimed("The interrupted media scan is no longer available")
        connection.execute(
            "INSERT INTO pipeline_meta(key,value,updated_at) VALUES('media_scan',?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
            (json.dumps(state, separators=(",", ":"), sort_keys=True), _utc_now()),
        )
        connection.commit()


def _cosine(left: tuple[float, ...], right: tuple[float, ...]) -> float:
    if len(left) != len(right):
        return -1.0
    left_norm = math.sqrt(sum(value * value for value in left))
    right_norm = math.sqrt(sum(value * value for value in right))
    if left_norm == 0 or right_norm == 0:
        return -1.0
    return sum(a * b for a, b in zip(left, right, strict=True)) / (left_norm * right_norm)


def _references(config: FacesConfig, adapter: FaceModelAdapter) -> list:
    crypto = FaceCrypto(config.encryption_key)
    with connect(config) as connection:
        query = (
            "SELECT image.id AS image_id,image.person_id,image.embedding "
            "FROM enrollment_images AS image JOIN people ON people.id=image.person_id "
            "WHERE image.accepted=1 AND image.embedding IS NOT NULL AND image.model_id=? "
            "AND people.status='active' AND people.consent_state IN ('consented','lawful_basis')"
        )
        rows = connection.execute(query, (adapter.model_id,)).fetchall()
    references = []
    for row in rows:
        raw = crypto.decrypt(
            row["embedding"], associated_data=f"embedding:{row['image_id']}".encode()
        )
        if len(raw) % 4:
            raise ScanSafetyError("An enrollment reference has an invalid embedding shape")
        vector = tuple(struct.unpack(f"<{len(raw) // 4}f", raw))
        if len(vector) != adapter.embedding_dim or not all(math.isfinite(value) for value in vector):
            raise ScanSafetyError("An enrollment reference does not match the active face model")
        references.append((row["person_id"], vector))
    return references


def _hard_negatives(config: FacesConfig, adapter: FaceModelAdapter) -> list:
    crypto = FaceCrypto(config.encryption_key)
    with connect(config) as connection:
        rows = connection.execute(
            "SELECT negative.id,negative.person_id,negative.embedding "
            "FROM face_hard_negatives AS negative "
            "JOIN people ON people.id=negative.person_id "
            "WHERE negative.model_id=? AND people.status='active' "
            "AND people.consent_state IN ('consented','lawful_basis')",
            (adapter.model_id,),
        ).fetchall()
    negatives = []
    for row in rows:
        raw = crypto.decrypt(
            row["embedding"], associated_data=f"hard-negative:{row['id']}".encode()
        )
        if len(raw) != adapter.embedding_dim * 4:
            raise ScanSafetyError("A hard-negative embedding has an invalid shape")
        vector = tuple(struct.unpack(f"<{adapter.embedding_dim}f", raw))
        if not all(math.isfinite(value) for value in vector):
            raise ScanSafetyError("A hard-negative embedding contains invalid values")
        negatives.append((row["person_id"], vector))
    return negatives


def _calibration_for_scan(
    config: FacesConfig,
    *,
    model_id: str,
    pipeline_version: str,
) -> dict:
    with connect(config) as connection:
        row = connection.execute(
            "SELECT value FROM pipeline_meta WHERE key='face_calibration'"
        ).fetchone()
    if row is None:
        return {}
    try:
        value = json.loads(row["value"])
    except (TypeError, json.JSONDecodeError):
        return {}
    if (
        not isinstance(value, dict)
        or value.get("model_id") != model_id
        or value.get("pipeline_version") != pipeline_version
        or value.get("valid") is not True
    ):
        return {}
    enough_labels = (
        isinstance(value.get("validation_count"), int)
        and value["validation_count"] >= 20
        and isinstance(value.get("positives"), int)
        and value["positives"] >= 5
        and isinstance(value.get("negatives"), int)
        and value["negatives"] >= 5
    )
    thresholds = value.get("thresholds")
    global_thresholds = thresholds.get("global") if isinstance(thresholds, dict) else None
    global_auto = (
        global_thresholds.get("auto_accept")
        if isinstance(global_thresholds, dict) else None
    )
    valid_auto_threshold = (
        isinstance(global_auto, (int, float))
        and math.isfinite(global_auto)
        and -1 <= global_auto <= 1
    )
    if (
        (not enough_labels or not valid_auto_threshold)
        and value.get("auto_accept_enabled") is True
    ):
        value["auto_accept_enabled"] = False
    return value


class _ReferenceIndex:
    """Pre-normalized NumPy matrix of individual reference embeddings + per-person centroids."""

    def __init__(self, references: list, negatives: list | None = None):
        import numpy as np

        self._np = np
        self.dim = 0
        self.ref_person_ids: list[str] = []
        self.ref_matrix = None
        self.neg_person_ids: list[str] = []
        self.neg_matrix = None

        grouped: dict[str, list] = {}
        rows: list = []
        ids: list[str] = []
        for person_id, vec in references:
            arr = np.asarray(vec, dtype=np.float32).reshape(-1)
            if arr.size == 0 or not np.all(np.isfinite(arr)):
                continue
            if self.dim == 0:
                self.dim = int(arr.size)
            elif arr.size != self.dim:
                continue
            norm = float(np.linalg.norm(arr))
            if norm <= 0.0:
                continue
            unit = arr / norm
            rows.append(unit)
            ids.append(person_id)
            grouped.setdefault(person_id, []).append(unit)

        # Append one L2-normalized centroid per person with >= 2 reference photos
        for person_id, vecs in grouped.items():
            if len(vecs) < 2:
                continue
            centroid = np.mean(np.stack(vecs, axis=0), axis=0)
            c_norm = float(np.linalg.norm(centroid))
            if c_norm > 0.0:
                rows.append(centroid / c_norm)
                ids.append(person_id)

        if rows:
            self.ref_matrix = np.stack(rows, axis=0)
            self.ref_person_ids = ids

        neg_rows: list = []
        neg_ids: list[str] = []
        for person_id, vec in negatives or ():
            arr = np.asarray(vec, dtype=np.float32).reshape(-1)
            if arr.size != self.dim or self.dim == 0 or not np.all(np.isfinite(arr)):
                continue
            norm = float(np.linalg.norm(arr))
            if norm <= 0.0:
                continue
            neg_rows.append(arr / norm)
            neg_ids.append(person_id)
        if neg_rows:
            self.neg_matrix = np.stack(neg_rows, axis=0)
            self.neg_person_ids = neg_ids

    def match(
        self,
        embedding: tuple[float, ...],
        *,
        minimum_scores: dict[str, float] | None = None,
        default_minimum: float = 0.45,
    ) -> tuple[str | None, float, float]:
        if self.ref_matrix is None or self.dim == 0:
            return None, -1.0, -1.0
        np = self._np
        query = np.asarray(embedding, dtype=np.float32).reshape(-1)
        if query.size != self.dim or not np.all(np.isfinite(query)):
            return None, -1.0, -1.0
        q_norm = float(np.linalg.norm(query))
        if q_norm <= 0.0:
            return None, -1.0, -1.0
        unit_q = query / q_norm

        sims = self.ref_matrix @ unit_q
        best: dict[str, float] = {}
        for person_id, raw_score in zip(self.ref_person_ids, sims.tolist()):
            score = float(raw_score)
            if score > best.get(person_id, -1.0):
                best[person_id] = score
        if not best:
            return None, -1.0, -1.0

        nearest_negative: dict[str, float] = {}
        if self.neg_matrix is not None:
            neg_sims = self.neg_matrix @ unit_q
            for person_id, raw_score in zip(self.neg_person_ids, neg_sims.tolist()):
                score = float(raw_score)
                if score > nearest_negative.get(person_id, -1.0):
                    nearest_negative[person_id] = score

        score_ranked = sorted(best.items(), key=lambda item: item[1], reverse=True)
        eligible = []
        for person_id, score in score_ranked:
            required = max(
                default_minimum,
                (minimum_scores or {}).get(person_id, default_minimum),
                nearest_negative.get(person_id, -1.0) + 0.05,
            )
            if score >= required:
                eligible.append((person_id, score))
        if not eligible:
            return None, score_ranked[0][1], score_ranked[1][1] if len(score_ranked) > 1 else -1.0
        person_id, score = eligible[0]
        runner_up = max(
            (other_score for other_id, other_score in best.items() if other_id != person_id),
            default=-1.0,
        )
        return person_id, score, runner_up


def _match_person(
    embedding: tuple[float, ...],
    references: list,
    *,
    negatives: list | None = None,
    minimum_scores: dict[str, float] | None = None,
    default_minimum: float = 0.45,
    index: _ReferenceIndex | None = None,
) -> tuple[str | None, float, float]:
    matcher = index if index is not None else _ReferenceIndex(references, negatives)
    return matcher.match(
        embedding,
        minimum_scores=minimum_scores,
        default_minimum=default_minimum,
    )


def _read_control(control_path: Path) -> dict:
    try:
        value = json.loads(control_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"stop": True, "pause": True}
    return value if isinstance(value, dict) else {"stop": True, "pause": True}


def _wait_for_control(control_path: Path, parent_pid: int) -> None:
    while True:
        control = _read_control(control_path)
        if control.get("stop") is True or os.getppid() != parent_pid:
            raise ScanStopped("The media scan was stopped")
        if control.get("pause") is not True:
            return
        time.sleep(0.5)


_RAW_IMAGE_EXTENSIONS = {
    ".cr2", ".cr3", ".nef", ".arw", ".dng", ".raf", ".orf", ".rw2", ".psd",
}


def _image_frames(path: Path) -> Iterator[tuple[int | None, bytes]]:
    if path.suffix.casefold() in _RAW_IMAGE_EXTENSIONS:
        sips = shutil.which("sips")
        if sips is not None:
            with tempfile.TemporaryDirectory(prefix="digup-face-raw-") as directory:
                converted = Path(directory) / "converted.jpg"
                try:
                    result = subprocess.run(
                        [sips, "-s", "format", "jpeg", "-Z", "2048", str(path), "--out", str(converted)],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=30,
                        check=False,
                    )
                except (OSError, subprocess.TimeoutExpired) as exc:
                    raise EnrollmentError("RAW image could not be decoded") from exc
                if result.returncode == 0 and converted.is_file():
                    yield None, _read_stable_file(converted, limit=_MAX_IMAGE_BYTES)
                    return
    yield None, _read_stable_file(path, limit=_MAX_IMAGE_BYTES)


def _video_frames(path: Path, *, threads: int) -> Iterator[tuple[int | None, bytes]]:
    executable = shutil.which("ffmpeg")
    if executable is None:
        raise EnrollmentError("ffmpeg is unavailable; video scan skipped")
    with tempfile.TemporaryDirectory(prefix="digup-face-") as directory:
        output = Path(directory) / "%06d.jpg"
        expression = (
            "select='eq(n,0)+gte(t-prev_selected_t,"
            f"{_VIDEO_INTERVAL_SECONDS})+gt(scene,0.35)',"
            "scale='min(1920,iw)':-2,showinfo"
        )
        try:
            result = subprocess.run(
                [
                    executable, "-hide_banner", "-loglevel", "info", "-nostdin",
                    "-threads", str(threads), "-filter_threads", str(threads),
                    "-protocol_whitelist", "file",
                    "-i", str(path),
                    "-vf", expression, "-frames:v", str(_MAX_VIDEO_FRAMES),
                    "-fps_mode", "vfr", "-q:v", "3", str(output),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=_VIDEO_TIMEOUT_SECONDS,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise EnrollmentError("ffmpeg exceeded the video scan time limit") from exc
        except OSError as exc:
            raise EnrollmentError("ffmpeg could not process this video") from exc
        timestamps = {
            int(match.group(1)): int(float(match.group(2)) * 1000)
            for match in _VIDEO_TIMESTAMP.finditer(result.stderr.decode("utf-8", "replace"))
        }
        if result.returncode != 0:
            raise EnrollmentError("ffmpeg could not decode this video")
        for index, frame_path in enumerate(sorted(Path(directory).glob("*.jpg")), start=1):
            timestamp = timestamps.get(index - 1, (index - 1) * _VIDEO_INTERVAL_SECONDS * 1000)
            yield timestamp, _read_stable_file(frame_path, limit=_MAX_IMAGE_BYTES)


def _prepare_detections(
    *,
    config: FacesConfig,
    adapter: FaceModelAdapter,
    media: IndexedMedia,
    references: list,
    negatives: list,
    calibration: dict,
    person_id: str | None,
    frame_extractor: Callable[[Path], Iterator[tuple[int | None, bytes]]],
) -> list[dict]:
    before = _verify_media_identity(media)
    records: list[dict] = []
    frames = _image_frames(media.path) if media.kind == "image" else frame_extractor(media.path)
    crypto = FaceCrypto(config.encryption_key)
    thresholds = calibration.get("thresholds", {})
    per_person_value = thresholds.get("by_person") if isinstance(thresholds, dict) else None
    per_person = per_person_value if isinstance(per_person_value, dict) else {}
    minimum_scores = {
        key: value["review"]
        for key, value in per_person.items()
        if isinstance(key, str)
        and isinstance(value, dict)
        and isinstance(value.get("review"), (int, float))
        and math.isfinite(value["review"])
        and -1 <= value["review"] <= 1
    }
    global_value = thresholds.get("global") if isinstance(thresholds, dict) else None
    global_thresholds = global_value if isinstance(global_value, dict) else {}
    auto_threshold = global_thresholds.get("auto_accept")
    auto_thresholds = {
        key: value["auto_accept"]
        for key, value in per_person.items()
        if isinstance(key, str)
        and isinstance(value, dict)
        and isinstance(value.get("auto_accept"), (int, float))
        and math.isfinite(value["auto_accept"])
        and -1 <= value["auto_accept"] <= 1
    }
    auto_accept_enabled = calibration.get("auto_accept_enabled") is True
    ref_index = _ReferenceIndex(references, negatives)
    best_video_records: dict[str, dict] = {}
    high_conf_video_people: set[str] = set()
    target_video_people = (
        {person_id} if person_id is not None else {ref[0] for ref in references}
    )
    for frame_ms, data in frames:
        rgb, bgr = _open_image(data)
        sharpness = _sharpness(bgr)
        for face in _detect(adapter, bgr):
            x, y, width, height = face.bbox
            geometry = (x, y, width, height, face.score)
            if not all(math.isfinite(value) for value in geometry) or width <= 0 or height <= 0:
                raise EnrollmentError("Face detector returned invalid bounds")
            if (face.score < config.detector_floor_score or width < config.min_face_size
                    or height < config.min_face_size or sharpness < config.min_sharpness):
                continue
            embedding = _embedding(adapter, bgr, face)
            matched_person, score, runner_up = _match_person(
                embedding,
                references,
                negatives=negatives,
                minimum_scores=minimum_scores,
                default_minimum=config.same_person_min_similarity,
                index=ref_index,
            )
            if matched_person is None or score < config.same_person_min_similarity:
                continue
            if person_id is not None and matched_person != person_id:
                continue
            if media.kind == "video":
                prev_best = best_video_records.get(matched_person)
                if prev_best is not None and score <= prev_best["match_score"]:
                    continue
            pose_estimate = _pose(face, config.profile_pose_ratio)
            lighting_mean, lighting_std = _lighting(bgr, face.bbox)
            person_auto_threshold = auto_thresholds.get(matched_person, auto_threshold)
            configured_auto = (
                config.auto_accept_threshold is not None
                and score >= config.auto_accept_threshold
                and (runner_up < 0 or (score - runner_up) >= config.auto_accept_margin)
            )
            calibrated_auto = (
                auto_accept_enabled
                and isinstance(person_auto_threshold, (int, float))
                and math.isfinite(person_auto_threshold)
                and score >= person_auto_threshold
            )
            status = "auto" if (calibrated_auto or configured_auto) else "review"
            detection_id = uuid.uuid4().hex
            clamped_x = max(0.0, min(1.0, x / rgb.width))
            clamped_y = max(0.0, min(1.0, y / rgb.height))
            clamped_right = max(clamped_x, min(1.0, (x + width) / rgb.width))
            clamped_bottom = max(clamped_y, min(1.0, (y + height) / rgb.height))
            record = {
                "id": detection_id,
                "frame_ms": frame_ms,
                "bbox": json.dumps(
                    [clamped_x, clamped_y, clamped_right - clamped_x, clamped_bottom - clamped_y],
                    separators=(",", ":"),
                ),
                "det_score": float(face.score),
                "quality": json.dumps(
                    {
                        "width": float(width),
                        "height": float(height),
                        "pose_estimate": pose_estimate,
                        "lighting_mean": lighting_mean,
                        "lighting_std": lighting_std,
                    },
                    separators=(",", ":"),
                    sort_keys=True,
                ),
                "person_id": matched_person,
                "match_score": score,
                "runner_up_score": runner_up,
                "status": status,
                "model_id": adapter.model_id,
                "embedding": crypto.encrypt(
                    struct.pack(f"<{len(embedding)}f", *embedding),
                    associated_data=f"detection:{detection_id}".encode(),
                ),
            }
            if media.kind == "video":
                best_video_records[matched_person] = record
                if score >= 0.70:
                    high_conf_video_people.add(matched_person)
            else:
                records.append(record)
        if media.kind == "video" and target_video_people and target_video_people.issubset(high_conf_video_people):
            break
    if media.kind == "video":
        records.extend(best_video_records.values())
    after = _verify_media_identity(media)
    if (after.st_size != before.st_size or after.st_mtime_ns != before.st_mtime_ns
            or after.st_ino != before.st_ino or after.st_dev != before.st_dev):
        raise ScanSafetyError("Indexed media changed during scanning; scanning is paused")
    return records


def _verify_media_identity(media: IndexedMedia) -> os.stat_result:
    try:
        if media.path.is_symlink():
            raise ScanSafetyError("Indexed media contains a symbolic link; scanning is paused")
        current = media.root
        for component in media.path.relative_to(media.root).parts:
            current = current / component
            if current.is_symlink():
                raise ScanSafetyError("Indexed media contains a symbolic link; scanning is paused")
        metadata = media.path.stat()
    except ScanSafetyError:
        raise
    except (OSError, ValueError) as exc:
        raise ScanSafetyError("Indexed media became unavailable; scanning is paused") from exc
    if (not stat.S_ISREG(metadata.st_mode) or metadata.st_size != media.size
            or metadata.st_mtime_ns != media.mtime_ns):
        raise ScanSafetyError("Indexed media changed during scanning; scanning is paused")
    return metadata


def _find_media_row(config: FacesConfig, media: IndexedMedia, pipeline_version: str):
    with connect(config) as connection:
        row = connection.execute(
            "SELECT id,status,pipeline_version,kind FROM media_files "
            "WHERE root_id=? AND relative_path=? AND size=? AND mtime_ns=?",
            (media.root_id, media.relative_path, media.size, media.mtime_ns),
        ).fetchone()
    if (row is not None and row["pipeline_version"] == pipeline_version
            and row["kind"] == media.kind and row["status"] == "done"):
        return dict(row)
    return None


def _upsert_media_row(config: FacesConfig, media: IndexedMedia, pipeline_version: str) -> str:
    media_id = uuid.uuid4().hex
    with connect(config) as connection:
        connection.execute(
            "INSERT INTO media_files(id,root_id,relative_path,size,mtime_ns,kind,pipeline_version,"
            "status,error) VALUES(?,?,?,?,?,?,?,?,NULL) "
            "ON CONFLICT(root_id,relative_path,size,mtime_ns) DO UPDATE SET "
            "kind=excluded.kind,pipeline_version=excluded.pipeline_version,status='queued',"
            "error=NULL,scanned_at=NULL",
            (media_id, media.root_id, media.relative_path, media.size, media.mtime_ns,
             media.kind, pipeline_version, "queued"),
        )
        row = connection.execute(
            "SELECT id FROM media_files WHERE root_id=? AND relative_path=? AND size=? AND mtime_ns=?",
            (media.root_id, media.relative_path, media.size, media.mtime_ns),
        ).fetchone()
    return row["id"]


def _set_file_state(config: FacesConfig, media_id: str, state: str, error: str | None = None) -> None:
    with connect(config) as connection:
        connection.execute(
            "UPDATE media_files SET status=?,error=?,scanned_at=? WHERE id=?",
            (state, error, _utc_now() if state == "done" else None, media_id),
        )


def _commit_detections(
    config: FacesConfig,
    *,
    media_id: str,
    detections: list[dict],
    person_id: str | None,
) -> None:
    with connect(config) as connection:
        connection.execute("BEGIN IMMEDIATE")
        if person_id is None:
            connection.execute("DELETE FROM detections WHERE media_id=?", (media_id,))
        else:
            connection.execute(
                "DELETE FROM detections WHERE media_id=? AND person_id=?",
                (media_id, person_id),
            )
        created_at = _utc_now()
        connection.executemany(
            "INSERT INTO detections(id,media_id,frame_ms,bbox,det_score,quality,person_id,"
            "match_score,runner_up_score,status,model_id,embedding,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                (row["id"], media_id, row["frame_ms"], row["bbox"], row["det_score"],
                 row["quality"], row["person_id"], row["match_score"], row["runner_up_score"],
                 row["status"], row["model_id"], row["embedding"], created_at)
                for row in detections
            ],
        )
        connection.executemany(
            "INSERT INTO review(id,detection_id,proposed_person_id,status,created_at,updated_at) "
            "VALUES(?,?,?,'open',?,?)",
            [
                (row["id"], row["id"], row["person_id"], created_at, created_at)
                for row in detections
                if row["status"] == "review"
            ],
        )
        connection.execute(
            "UPDATE media_files SET status='done',error=NULL,scanned_at=? WHERE id=?",
            (_utc_now(), media_id),
        )
        connection.commit()


def scan_index(
    *,
    config: FacesConfig,
    settings: EngineSettings,
    adapter: FaceModelAdapter,
    control_path: Path,
    parent_pid: int,
    job_id: str | None = None,
    person_id: str | None = None,
    rescan_all: bool = False,
    priority_lowered: bool = False,
    pause_requested: Callable[[], bool] | None = None,
    frame_extractor: Callable[[Path], Iterator[tuple[int | None, bytes]]] | None = None,
) -> dict:
    previous = _scan_state(config)
    if job_id is not None and previous.get("job_id") != job_id:
        raise ScanSafetyError("The media scan job is no longer the active worker")
    state = {
        "state": "scanning", "done": 0, "total": 0, "detections": 0,
        "errors": 0, "message": None, "person_id": person_id, "rescan_all": rescan_all,
        "started_at": previous.get("started_at") or _utc_now(), "finished_at": None,
        "job_id": job_id or previous.get("job_id"),
        "parent_pid": previous.get("parent_pid"),
        "worker_pid": previous.get("worker_pid"),
        "priority_lowered": priority_lowered,
        "stop_requested": previous.get("stop_requested", False),
        "resume_on_restart": previous.get("resume_on_restart", False),
    }
    _write_scan_state(config, state)
    try:
        media_files = enumerate_indexed_media(settings, include_videos=config.scan_videos)
        references = _references(config, adapter)
        negatives = _hard_negatives(config, adapter)
        if not references:
            raise ScanSafetyError("No consented, active enrollment references match this model")
        pipeline_version = f"{_PIPELINE_VERSION}:{adapter.model_id}"
        calibration = _calibration_for_scan(
            config,
            model_id=adapter.model_id,
            pipeline_version=pipeline_version,
        )
        if not rescan_all and person_id is None:
            media_files = [
                media for media in media_files
                if _find_media_row(config, media, pipeline_version) is None
            ]
        state["total"] = len(media_files)
        state["state"] = "scanning"
        _write_scan_state(config, state)
        for media in media_files:
            if pause_requested is not None and pause_requested():
                state["state"] = "paused"
                state["message"] = "Waiting for the DigUp index owner"
                _write_scan_state(config, state)
            _wait_for_control(control_path, parent_pid)
            if state["state"] == "paused":
                state["state"] = "scanning"
                state["message"] = None
            media_id = _upsert_media_row(config, media, pipeline_version)
            _set_file_state(config, media_id, "processing")
            try:
                detections = _prepare_detections(
                    config=config,
                    adapter=adapter,
                    media=media,
                    references=references,
                    negatives=negatives,
                    calibration=calibration,
                    person_id=person_id,
                    frame_extractor=frame_extractor or (
                        lambda path: _video_frames(path, threads=config.max_threads)
                    ),
                )
                _commit_detections(
                    config, media_id=media_id, detections=detections, person_id=person_id
                )
                state["detections"] += len(detections)
            except ScanSafetyError:
                raise
            except (EnrollmentError, OSError, ValueError) as exc:
                _set_file_state(config, media_id, "failed", str(exc)[:300])
                state["errors"] += 1
            state["done"] += 1
            _write_scan_state(config, state)
        state["state"] = "completed"
        state["message"] = None
    except ScanStopped:
        state["state"] = "stopped"
        state["message"] = "Media scan stopped; completed files are retained"
        control = _read_control(control_path)
        if control.get("stop") is True:
            state["stop_requested"] = control.get("stop_requested", True) is True
            state["resume_on_restart"] = control.get("resume_on_restart") is True
        elif os.getppid() != parent_pid:
            state["resume_on_restart"] = True
    except ScanSafetyError as exc:
        state["state"] = "paused"
        state["message"] = str(exc)
        state["errors"] += 1
    except Exception:
        state["state"] = "failed"
        state["message"] = "Media scan could not complete"
        state["errors"] += 1
        raise
    finally:
        state["finished_at"] = _utc_now()
        _write_scan_state(config, state)
    return state


def set_worker_priority(
    config: FacesConfig,
    *,
    nice_fn: Callable[[int], int] | None = None,
    current_priority_fn: Callable[[], int] | None = None,
) -> bool:
    for name in (
        "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
        "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS",
    ):
        os.environ[name] = str(config.max_threads)
    if config.worker_nice == 0:
        priority_lowered = False
    else:
        nice = nice_fn or getattr(os, "nice", None)
        current_priority = current_priority_fn
        if current_priority is None and hasattr(os, "getpriority"):
            current_priority = lambda: os.getpriority(os.PRIO_PROCESS, 0)
        priority_lowered = False
        if nice is None or current_priority is None:
            log.warning(
                "Face media worker could not lower process priority; thread limits remain active"
            )
        else:
            try:
                increment = min(
                    config.worker_nice, max(0, 19 - current_priority())
                )
                if increment:
                    nice(increment)
                    priority_lowered = True
            except OSError:
                log.warning(
                    "Face media worker could not lower process priority; thread limits remain active"
                )
    try:
        import cv2
        cv2.setNumThreads(config.max_threads)
    except ImportError:
        return priority_lowered
    return priority_lowered
