from __future__ import annotations

import csv
import hashlib
import io
import math
import os
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import unicodedata
import uuid
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath
from typing import Callable

from app.faces.adapter import FaceModelAdapter
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto


_RAW_IMAGE_EXTENSIONS = {
    ".cr2", ".cr3", ".nef", ".arw", ".dng", ".raf", ".orf", ".rw2", ".psd",
}
_IMAGE_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".tif", ".tiff",
} | _RAW_IMAGE_EXTENSIONS
_MAX_PEOPLE = max(1, min(20000, int(os.getenv("IIHS_FACES_MAX_PEOPLE", "5000"))))
_MAX_PHOTOS_PER_PERSON = 10
_MAX_PHOTO_BYTES = 128 * 1024 * 1024
_MAX_RAW_PHOTO_BYTES = 10 * 1024 * 1024 * 1024
_MAX_CSV_BYTES = 1024 * 1024
_MAX_IMAGE_PIXELS = 500_000_000
_MAX_DIRECTORY_ENTRIES = 10_000
_NAMESPACE = uuid.UUID("00fbab9d-355e-4be7-80e9-268fa98d34d0")


class EnrollmentError(ValueError):
    pass


@dataclass(frozen=True)
class PreparedPhoto:
    id: str
    person_id: str
    relative_path: str
    sha256: str
    status: str
    quality: dict
    embedding: tuple[float, ...] | None
    crop: bytes | None


@dataclass
class PreparedEnrollment:
    root_identity: str
    people: list[dict]
    photos: dict[str, PreparedPhoto]


def normalize_name(value: str) -> str:
    normalized = unicodedata.normalize("NFC", value).strip()
    normalized = re.sub(r"\s+", " ", normalized)
    if "," in normalized:
        family, given = (part.strip() for part in normalized.split(",", 1))
        normalized = " ".join(part for part in (given, family) if part)
    return normalized


def parse_folder_name(folder: str) -> tuple[str, str | None]:
    name = unicodedata.normalize("NFC", folder).strip()
    match = re.fullmatch(r"(.+?)__([A-Za-z0-9][A-Za-z0-9_-]{0,63})", name)
    employee_id = match.group(2).strip() if match else None
    display_name = match.group(1).strip() if match else name
    return normalize_name(display_name), employee_id


def _read_stable_file(path: Path, *, limit: int) -> bytes:
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or path.is_symlink() or before.st_size > limit:
        raise EnrollmentError("File is not a supported regular file or exceeds the size limit")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        opened = os.fstat(descriptor)
        if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
            raise EnrollmentError("File changed while it was being opened")
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            data = handle.read(limit + 1)
        after = os.fstat(descriptor)
        if (after.st_size, after.st_mtime_ns) != (opened.st_size, opened.st_mtime_ns):
            raise EnrollmentError("File changed while it was being read")
        if len(data) > limit:
            raise EnrollmentError("File exceeds the size limit")
        return data
    finally:
        os.close(descriptor)


def _load_csv(root: Path) -> dict[str, dict[str, str]] | None:
    csv_path = root / "people.csv"
    if not csv_path.exists():
        return None
    if csv_path.is_symlink():
        raise EnrollmentError("people.csv must not be a symbolic link")
    raw = _read_stable_file(csv_path, limit=_MAX_CSV_BYTES)
    try:
        text = raw.decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(text))
    except (UnicodeDecodeError, csv.Error) as exc:
        raise EnrollmentError("people.csv must be valid UTF-8 CSV") from exc
    if reader.fieldnames is None:
        raise EnrollmentError("people.csv must include a header row")
    columns = {name.strip().casefold() for name in reader.fieldnames if name}
    if not {"folder", "display_name"}.issubset(columns):
        raise EnrollmentError("people.csv requires folder and display_name columns")

    mappings: dict[str, dict[str, str]] = {}
    for row in reader:
        values = {key.strip().casefold(): (value or "").strip() for key, value in row.items() if key}
        folder = values.get("folder", "")
        display_name = normalize_name(values.get("display_name", ""))
        status_value = values.get("status", "active").casefold() or "active"
        if (not folder or not display_name or PurePosixPath(folder).is_absolute()
                or "\\" in folder or any(part in {"", ".", ".."} for part in folder.split("/"))):
            raise EnrollmentError("people.csv contains an invalid folder or display_name")
        if status_value not in {"active", "former", "opted_out"}:
            raise EnrollmentError("people.csv contains an invalid status")
        employee_id = values.get("employee_id", "").strip() or None
        email = values.get("email", "").strip().lower() or None
        if employee_id is not None and len(employee_id) > 128:
            raise EnrollmentError("people.csv contains an employee_id that is too long")
        if email is not None and (len(email) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)):
            raise EnrollmentError("people.csv contains an invalid email")
        if folder in mappings:
            raise EnrollmentError("people.csv contains a duplicate folder mapping")
        mappings[folder] = {
            "display_name": display_name,
            "employee_id": employee_id,
            "email": email,
            "status": status_value,
        }
    return mappings


def _open_image(data: bytes):
    try:
        import numpy as np
        from PIL import Image, ImageOps
        import pillow_heif
        import cv2
    except ImportError as exc:
        raise EnrollmentError("Pillow, pillow-heif, OpenCV, and NumPy are required for enrollment") from exc

    pillow_heif.register_heif_opener()
    Image.MAX_IMAGE_PIXELS = _MAX_IMAGE_PIXELS
    try:
        with Image.open(io.BytesIO(data)) as source:
            if source.width * source.height > _MAX_IMAGE_PIXELS:
                raise EnrollmentError("Image dimensions exceed the enrollment limit")
            image = ImageOps.exif_transpose(source)
            image.load()
            rgb = image.convert("RGB")
            array = np.asarray(rgb)
            bgr = cv2.cvtColor(array, cv2.COLOR_RGB2BGR)
            return rgb.copy(), bgr
    except (OSError, ValueError, Image.DecompressionBombError, cv2.error) as exc:
        raise EnrollmentError("Image could not be decoded") from exc


def _hash_stable_file(path: Path, *, limit: int) -> str:
    """Compute SHA-256 of a regular file in 4 MB chunks without buffering multi-GB files in RAM."""
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or path.is_symlink() or before.st_size > limit:
        raise EnrollmentError("File is not a supported regular file or exceeds the size limit")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        opened = os.fstat(descriptor)
        if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
            raise EnrollmentError("File changed while it was being opened")
        hasher = hashlib.sha256()
        total = 0
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            while True:
                chunk = handle.read(4 * 1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise EnrollmentError("File exceeds the size limit")
                hasher.update(chunk)
        after = os.fstat(descriptor)
        if (after.st_size, after.st_mtime_ns) != (opened.st_size, opened.st_mtime_ns):
            raise EnrollmentError("File changed while it was being read")
        return hasher.hexdigest()
    finally:
        os.close(descriptor)


def _decode_raw_if_needed(photo_path: Path) -> bytes:
    if photo_path.suffix.casefold() in _RAW_IMAGE_EXTENSIONS:
        sips = shutil.which("sips")
        if sips is not None:
            with tempfile.TemporaryDirectory(prefix="digup-enroll-raw-") as directory:
                converted = Path(directory) / "converted.jpg"
                try:
                    result = subprocess.run(
                        [sips, "-s", "format", "jpeg", "-Z", "2048", str(photo_path), "--out", str(converted)],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=60,
                        check=False,
                    )
                except (OSError, subprocess.TimeoutExpired) as exc:
                    raise EnrollmentError("RAW image could not be decoded") from exc
                if result.returncode == 0 and converted.is_file():
                    return _read_stable_file(converted, limit=_MAX_PHOTO_BYTES)
    return _read_stable_file(photo_path, limit=_MAX_PHOTO_BYTES)


def _sharpness(bgr) -> float:
    import cv2

    try:
        height, width = bgr.shape[:2]
        # Normalize large HD/RAW face crops to max 256px so crisp studio portraits
        # are not falsely flagged as blurry due to smooth high-resolution gradients.
        max_dim = max(height, width)
        sample = bgr
        if max_dim > 256:
            scale = 256.0 / float(max_dim)
            sample = cv2.resize(
                bgr,
                (max(1, int(round(width * scale))), max(1, int(round(height * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        gray = cv2.cvtColor(sample, cv2.COLOR_BGR2GRAY)
        return float(cv2.Laplacian(gray, cv2.CV_64F).var())
    except cv2.error as exc:
        raise EnrollmentError("Image sharpness could not be measured") from exc


def _detect(adapter: FaceModelAdapter, image):
    import cv2

    try:
        return tuple(adapter.detect(image))
    except cv2.error as exc:
        raise EnrollmentError("Face detector failed to process an image") from exc


def _embedding(adapter: FaceModelAdapter, image, face) -> tuple[float, ...]:
    import cv2

    try:
        aligned = adapter.align_crop(image, face)
        embedding = tuple(float(value) for value in adapter.embed(aligned))
    except cv2.error as exc:
        raise EnrollmentError("Face embedding could not be generated") from exc
    if (len(embedding) != adapter.embedding_dim or not embedding
            or not all(math.isfinite(value) for value in embedding)):
        raise EnrollmentError("Face adapter returned an invalid embedding")
    return embedding


def _cosine(left: tuple[float, ...], right: tuple[float, ...]) -> float:
    if len(left) != len(right):
        return -1.0
    left_norm = math.sqrt(sum(value * value for value in left))
    right_norm = math.sqrt(sum(value * value for value in right))
    if left_norm == 0 or right_norm == 0:
        return -1.0
    return sum(a * b for a, b in zip(left, right, strict=True)) / (left_norm * right_norm)


def _crop_image(rgb, face) -> bytes:
    x, y, width, height = face.bbox
    margin_x = width * 0.18
    margin_y = height * 0.18
    left = max(0, int(x - margin_x))
    top = max(0, int(y - margin_y))
    right = min(rgb.width, int(x + width + margin_x))
    bottom = min(rgb.height, int(y + height + margin_y))
    if right <= left or bottom <= top:
        raise EnrollmentError("Detected face has invalid crop bounds")
    output = io.BytesIO()
    rgb.crop((left, top, right, bottom)).save(output, format="JPEG", quality=86, optimize=True)
    return output.getvalue()


def _pose(face, threshold: float) -> str:
    if len(face.landmarks) < 6:
        return "unknown"
    left_eye, right_eye, nose = face.landmarks[:2], face.landmarks[2:4], face.landmarks[4:6]
    eye_distance = math.dist(left_eye, right_eye)
    if eye_distance <= 0:
        return "unknown"
    midpoint_x = (left_eye[0] + right_eye[0]) / 2
    return "profile" if abs(nose[0] - midpoint_x) / eye_distance > threshold else "frontal"


def _lighting(bgr, bbox: tuple[float, float, float, float]) -> tuple[float, float]:
    import cv2

    try:
        x, y, width, height = bbox
        image_height, image_width = bgr.shape[:2]
        left = max(0, int(x))
        top = max(0, int(y))
        right = min(image_width, int(x + width))
        bottom = min(image_height, int(y + height))
        if right <= left or bottom <= top:
            raise EnrollmentError("Detected face has invalid lighting bounds")
        gray = cv2.cvtColor(bgr[top:bottom, left:right], cv2.COLOR_BGR2GRAY)
        mean, deviation = cv2.meanStdDev(gray)
        return float(mean[0][0] / 255.0), float(deviation[0][0] / 255.0)
    except cv2.error as exc:
        raise EnrollmentError("Face lighting metrics could not be calculated") from exc


def _filter_enrollment_detections(detections, config: FacesConfig):
    """Filter low-confidence detector floor noise and tiny background faces."""
    if len(detections) <= 1:
        return detections
    strong = tuple(
        face for face in detections if float(face.score) >= config.min_detector_score
    )
    if not strong:
        return (max(detections, key=lambda face: float(face.score)),)
    if len(strong) == 1:
        return strong
    areas = [max(0.0, float(f.bbox[2])) * max(0.0, float(f.bbox[3])) for f in strong]
    max_area = max(areas)
    primary = tuple(
        face
        for face, area in zip(strong, areas)
        if min(max(0.0, float(face.bbox[2])), max(0.0, float(face.bbox[3]))) >= config.min_face_size
        or (max_area > 0.0 and area >= 0.15 * max_area)
    )
    selected = primary if primary else strong
    if len(selected) > 1:
        ranked = sorted(
            selected,
            key=lambda f: max(0.0, float(f.bbox[2])) * max(0.0, float(f.bbox[3])),
            reverse=True,
        )
        largest_area = max(0.0, float(ranked[0].bbox[2])) * max(0.0, float(ranked[0].bbox[3]))
        second_area = max(0.0, float(ranked[1].bbox[2])) * max(0.0, float(ranked[1].bbox[3]))
        if second_area > 0.0 and largest_area >= 4.0 * second_area:
            return (ranked[0],)
    return selected


def prepare_enrollment(
    root: Path,
    *,
    root_identity: str,
    config: FacesConfig,
    adapter: FaceModelAdapter,
    progress: Callable[[int, int], None] | None = None,
    cancelled: threading.Event | None = None,
) -> PreparedEnrollment:
    try:
        with os.scandir(root) as iterator:
            entries = []
            for entry in iterator:
                if len(entries) >= _MAX_DIRECTORY_ENTRIES:
                    raise EnrollmentError("Enrollment folder contains too many directory entries")
                entries.append(entry)
            entries.sort(key=lambda item: item.name.casefold())
    except OSError as exc:
        raise EnrollmentError("Enrollment folder cannot be listed") from exc

    mappings = _load_csv(root)
    folders: list[tuple[str, Path, list[os.DirEntry]]] = []
    folder_index_by_key: dict[str, int] = {}
    for entry in entries:
        if entry.name.startswith(".") or entry.name.casefold() == "people.csv" or entry.is_symlink():
            continue
        try:
            if entry.is_dir(follow_symlinks=False):
                folder_path = Path(entry.path)
                try:
                    with os.scandir(folder_path) as children:
                        photos = []
                        for child in children:
                            if len(photos) >= _MAX_DIRECTORY_ENTRIES:
                                raise EnrollmentError(
                                    "A person folder contains too many directory entries"
                                )
                            if (not child.name.startswith(".")
                                    and Path(child.name).suffix.casefold() in _IMAGE_EXTENSIONS
                                    and not child.is_symlink()
                                    and child.is_file(follow_symlinks=False)):
                                photos.append(child)
                        photos.sort(key=lambda child: child.name.casefold())
                except OSError as exc:
                    raise EnrollmentError("A person folder cannot be listed") from exc
                key = entry.name.casefold()
                if key in folder_index_by_key:
                    folders[folder_index_by_key[key]][2].extend(photos)
                else:
                    folder_index_by_key[key] = len(folders)
                    folders.append((entry.name, folder_path, photos))
            elif (
                entry.is_file(follow_symlinks=False)
                and Path(entry.name).suffix.casefold() in _IMAGE_EXTENSIONS
            ):
                stem = Path(entry.name).stem.strip()
                if not stem:
                    continue
                key = stem.casefold()
                if key in folder_index_by_key:
                    folders[folder_index_by_key[key]][2].append(entry)
                else:
                    folder_index_by_key[key] = len(folders)
                    folders.append((stem, root, [entry]))
        except OSError as exc:
            raise EnrollmentError("An enrollment folder entry could not be inspected") from exc
    if len(folders) > _MAX_PEOPLE:
        raise EnrollmentError("Enrollment folder contains too many person folders")

    candidates: list[dict] = []
    prepared_photos: dict[str, PreparedPhoto] = {}
    total = sum(
        min(len(photo_entries), _MAX_PHOTOS_PER_PERSON)
        for folder_name, _, photo_entries in folders
        if (mappings is None or folder_name in mappings)
        and (mappings is None or mappings[folder_name]["status"] != "opted_out")
    )
    done = 0
    for folder_name, folder_path, photo_entries in folders:
        if cancelled is not None and cancelled.is_set():
            raise EnrollmentError("Enrollment preview was stopped")
        folder_key = folder_name
        mapping = mappings.get(folder_key) if mappings is not None else None
        display_name, employee_id = parse_folder_name(folder_name)
        status_value = "active"
        email = None
        if mappings is not None:
            if mapping is None:
                candidates.append({
                    "id": str(uuid.uuid5(_NAMESPACE, f"{root_identity}:{folder_name}")),
                    "folder": folder_name,
                    "display_name": display_name,
                    "employee_id": employee_id,
                    "email": None,
                    "status": "active",
                    "photos_found": 0,
                    "usable_photos": 0,
                    "issues": ["not_listed_in_people_csv"],
                    "photos": [],
                    "skipped": True,
                })
                continue
            display_name = mapping["display_name"]
            employee_id = mapping["employee_id"]
            email = mapping["email"]
            status_value = mapping["status"]

        person_id = str(uuid.uuid5(_NAMESPACE, f"{root_identity}:{folder_name}"))
        limited_entries = photo_entries[:_MAX_PHOTOS_PER_PERSON]
        if status_value == "opted_out":
            candidates.append({
                "id": person_id,
                "folder": folder_name,
                "display_name": display_name,
                "employee_id": employee_id,
                "email": email,
                "status": status_value,
                "photos_found": len(photo_entries),
                "usable_photos": 0,
                "issues": ["opted_out"],
                "photos": [],
                "skipped": True,
            })
            continue
        candidate = {
            "id": person_id,
            "folder": folder_name,
            "display_name": display_name,
            "employee_id": employee_id,
            "email": email,
            "status": status_value,
            "photos_found": len(photo_entries),
            "usable_photos": 0,
            "issues": [],
            "photos": [],
            "skipped": False,
        }
        if len(photo_entries) > _MAX_PHOTOS_PER_PERSON:
            candidate["issues"].append("photo_limit_exceeded")
        if not limited_entries:
            candidate["issues"].append("no_supported_photos")

        for entry in limited_entries:
            if cancelled is not None and cancelled.is_set():
                raise EnrollmentError("Enrollment preview was stopped")
            photo_path = Path(entry.path)
            relative_path = entry.name if photo_path.parent == root else f"{folder_name}/{entry.name}"
            photo_result = {
                "id": "",
                "relative_path": relative_path,
                "face_count": 0,
                "face_size": None,
                "sharpness": None,
                "pose_estimate": "unknown",
                "detector_score": None,
                "status": "unreadable",
                "reason": "unreadable_file",
                "crop_id": None,
            }
            try:
                file_limit = (
                    _MAX_RAW_PHOTO_BYTES
                    if photo_path.suffix.casefold() in _RAW_IMAGE_EXTENSIONS
                    else _MAX_PHOTO_BYTES
                )
                digest = _hash_stable_file(photo_path, limit=file_limit)
                decoded_bytes = _decode_raw_if_needed(photo_path)
                rgb, image = _open_image(decoded_bytes)
                sharpness = _sharpness(image)
                detections = _filter_enrollment_detections(_detect(adapter, image), config)
                photo_result["face_count"] = len(detections)
                photo_status = "ok"
                reason = None
                embedding = None
                crop = None
                lighting_mean: float | None = None
                lighting_std: float | None = None
                face = detections[0] if len(detections) == 1 else None
                if len(detections) == 0:
                    photo_status, reason = "no_face", "no_face_detected"
                elif len(detections) > 1:
                    photo_status, reason = "multiple_faces", "multiple_faces_detected"
                else:
                    width = max(0.0, face.bbox[2])
                    height = max(0.0, face.bbox[3])
                    face_size = int(min(width, height))
                    left = max(0, int(face.bbox[0]))
                    top = max(0, int(face.bbox[1]))
                    right = min(image.shape[1], int(face.bbox[0] + width))
                    bottom = min(image.shape[0], int(face.bbox[1] + height))
                    if right > left and bottom > top:
                        sharpness = _sharpness(image[top:bottom, left:right])
                    pose = _pose(face, config.profile_pose_ratio)
                    lighting_mean, lighting_std = _lighting(image, face.bbox)
                    photo_result["face_size"] = face_size
                    photo_result["pose_estimate"] = pose
                    photo_result["detector_score"] = round(float(face.score), 4)
                    if face_size < config.min_face_size:
                        photo_status, reason = "too_small", "face_below_minimum_size"
                    elif sharpness < config.min_sharpness:
                        photo_status, reason = "blurry", "sharpness_below_minimum"
                    elif pose == "profile":
                        photo_status, reason = "profile", "profile_pose"
                    elif face.score < config.min_detector_score:
                        photo_status, reason = "low_confidence", "detector_confidence_below_minimum"
                    else:
                        embedding = _embedding(adapter, image, face)
                    crop = _crop_image(rgb, face)
                photo_result["sharpness"] = round(sharpness, 2)
                photo_id = str(uuid.uuid5(
                    _NAMESPACE, f"{person_id}:{relative_path}:{digest}"
                ))
                photo_result.update({
                    "id": photo_id,
                    "status": photo_status,
                    "reason": reason,
                    "crop_id": photo_id if crop is not None else None,
                })
                if photo_status == "ok":
                    candidate["usable_photos"] += 1
                prepared_photos[photo_id] = PreparedPhoto(
                    id=photo_id,
                    person_id=person_id,
                    relative_path=relative_path,
                    sha256=digest,
                    status=photo_status,
                    quality={
                        "face_count": len(detections),
                        "face_size": photo_result["face_size"],
                        "sharpness": photo_result["sharpness"],
                        "pose_estimate": photo_result["pose_estimate"],
                        "detector_score": photo_result["detector_score"],
                        "lighting_mean": lighting_mean,
                        "lighting_std": lighting_std,
                        "reason": reason,
                    },
                    embedding=embedding,
                    crop=crop,
                )
            except (EnrollmentError, OSError) as exc:
                photo_result["reason"] = str(exc) if isinstance(exc, EnrollmentError) else "file_unavailable"
            candidate["photos"].append(photo_result)
            done += 1
            if progress is not None:
                progress(done, total)
        candidates.append(candidate)

    _flag_name_collisions(candidates)
    _flag_similarity(candidates, prepared_photos, config)
    return PreparedEnrollment(root_identity, candidates, prepared_photos)


def _flag_name_collisions(people: list[dict]) -> None:
    groups: dict[str, list[dict]] = {}
    for person in people:
        if person["skipped"]:
            continue
        key = normalize_name(person["display_name"]).casefold()
        groups.setdefault(key, []).append(person)
    for group in groups.values():
        if len(group) < 2:
            continue
        employee_ids = [item["employee_id"] for item in group]
        if all(employee_ids) and len({value.casefold() for value in employee_ids}) == len(group):
            continue
        for person in group:
            person["issues"].append("name_collision_requires_employee_id")


def _flag_similarity(
    people: list[dict],
    photos: dict[str, PreparedPhoto],
    config: FacesConfig,
) -> None:
    embedding_owners: list[tuple[dict, str, tuple[float, ...]]] = []
    for person in people:
        embeddings = [
            (photo, photos[photo["id"]].embedding)
            for photo in person["photos"]
            if photo["id"] in photos and photos[photo["id"]].embedding is not None
        ]
        if len(embeddings) > 1:
            for photo, embedding in embeddings:
                others = [other for other_photo, other in embeddings if other_photo is not photo]
                if others and min(_cosine(embedding, other) for other in others) < config.same_person_min_similarity:
                    photo["status"] = "inconsistent"
                    photo["reason"] = "embedding_differs_from_other_photos"
                    person["usable_photos"] -= 1
                    prepared = photos[photo["id"]]
                    photos[photo["id"]] = replace(prepared, status="inconsistent")
                    if "inconsistent_photos" not in person["issues"]:
                        person["issues"].append("inconsistent_photos")
        embedding_owners.extend(
            (person, photo["id"], embedding)
            for photo, embedding in embeddings
        )

    for index, (left_person, _, left_embedding) in enumerate(embedding_owners):
        for right_person, _, right_embedding in embedding_owners[index + 1:]:
            if left_person["id"] == right_person["id"]:
                continue
            if _cosine(left_embedding, right_embedding) >= config.duplicate_warning_similarity:
                for person in (left_person, right_person):
                    if "possible_duplicate_or_mislabel" not in person["issues"]:
                        person["issues"].append("possible_duplicate_or_mislabel")


def flag_existing_similarities(
    enrollment: PreparedEnrollment,
    existing_embeddings: list[tuple[str, tuple[float, ...]]],
    threshold: float,
) -> None:
    for person in enrollment.people:
        candidate_embeddings = [
            enrollment.photos[photo["id"]].embedding
            for photo in person["photos"]
            if photo["id"] in enrollment.photos
            and enrollment.photos[photo["id"]].embedding is not None
        ]
        if any(
            _cosine(candidate, existing) >= threshold
            for candidate in candidate_embeddings
            for _existing_person_id, existing in existing_embeddings
        ):
            person["issues"].append("possible_duplicate_or_mislabel")
