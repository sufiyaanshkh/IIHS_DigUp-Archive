from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from typing import Callable
from urllib.parse import urlparse
from urllib.request import urlopen


MANIFEST_PATH = Path(__file__).with_name("models.json")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_MODEL_HOST = "media.githubusercontent.com"
_ARCHIVE_HOSTS = {"github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"}


class ModelDownloadError(RuntimeError):
    """A pinned model could not be verified and installed."""


def load_manifest(path: Path = MANIFEST_PATH, *, profile: str = "yunet_sface") -> dict:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1 or not isinstance(manifest.get("model_id"), str):
        raise ValueError("Invalid face model manifest")
    if profile == "yunet_sface":
        for role in ("detector", "recognizer"):
            model = manifest.get(role)
            if not isinstance(model, dict):
                raise ValueError(f"Missing {role} model in face model manifest")
            filename = model.get("filename")
            parsed_url = urlparse(model.get("url", ""))
            if (not isinstance(filename, str) or Path(filename).name != filename
                    or parsed_url.scheme != "https" or parsed_url.hostname != _MODEL_HOST
                    or not isinstance(model.get("sha256"), str) or not _SHA256.fullmatch(model["sha256"])
                    or not isinstance(model.get("size"), int) or model["size"] <= 0):
                raise ValueError(f"Invalid {role} model entry in face model manifest")
        return manifest
    profiles = manifest.get("profiles")
    selected = profiles.get(profile) if isinstance(profiles, dict) else None
    if not isinstance(selected, dict) or not isinstance(selected.get("model_id"), str):
        raise ValueError(f"Unknown face model profile: {profile}")
    for role in ("detector", "recognizer"):
        model = selected.get(role)
        if not isinstance(model, dict):
            raise ValueError(f"Missing {role} model in face model profile {profile}")
        filename = model.get("filename")
        if (not isinstance(filename, str) or Path(filename).name != filename
                or not isinstance(model.get("sha256"), str) or not _SHA256.fullmatch(model["sha256"])
                or not isinstance(model.get("size"), int) or model["size"] <= 0):
            raise ValueError(f"Invalid {role} model entry in face model profile {profile}")
    return selected


def model_paths(
    model_dir: Path,
    manifest: dict | None = None,
    *,
    profile: str = "yunet_sface",
) -> tuple[Path, Path]:
    loaded = manifest or load_manifest(profile=profile)
    return model_dir / loaded["detector"]["filename"], model_dir / loaded["recognizer"]["filename"]


def _download_archive_models(
    model_dir: Path,
    loaded: dict,
    *,
    opener: Callable = urlopen,
) -> tuple[Path, Path]:
    archive = loaded.get("archive")
    if not isinstance(archive, dict):
        raise ModelDownloadError("Face model profile is missing archive metadata")
    parsed_url = urlparse(archive.get("url", ""))
    if (
        parsed_url.scheme != "https"
        or parsed_url.hostname not in _ARCHIVE_HOSTS
        or not isinstance(archive.get("sha256"), str)
        or not _SHA256.fullmatch(archive["sha256"])
        or not isinstance(archive.get("size"), int)
        or archive["size"] <= 0
    ):
        raise ModelDownloadError("Face model archive metadata is invalid")

    model_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    zip_fd, zip_temp_name = tempfile.mkstemp(prefix=".face-archive-", suffix=".zip", dir=model_dir)
    zip_temp_path = Path(zip_temp_name)
    zip_fd_owned = True
    try:
        os.fchmod(zip_fd, 0o600)
        digest = hashlib.sha256()
        written = 0
        zip_output = os.fdopen(zip_fd, "wb")
        zip_fd_owned = False
        with zip_output as output, opener(archive["url"], timeout=120) as response:
            while chunk := response.read(1024 * 1024):
                written += len(chunk)
                if written > archive["size"]:
                    raise ModelDownloadError("Downloaded model archive exceeds its pinned size")
                digest.update(chunk)
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        if written != archive["size"] or digest.hexdigest() != archive["sha256"]:
            raise ModelDownloadError("Downloaded model archive does not match the reviewed manifest")

        wanted = {loaded[role]["filename"]: (role, loaded[role]) for role in ("detector", "recognizer")}
        extracted: dict[str, Path] = {}
        with zipfile.ZipFile(zip_temp_path, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                posix = PurePosixPath(info.filename)
                if posix.is_absolute() or ".." in posix.parts:
                    continue
                basename = posix.name
                if basename not in wanted or basename in extracted:
                    continue
                role, spec = wanted[basename]
                destination = model_dir / basename
                out_fd, out_temp_name = tempfile.mkstemp(prefix=".face-model-", dir=model_dir)
                out_temp_path = Path(out_temp_name)
                file_digest = hashlib.sha256()
                file_written = 0
                out_fd_owned = True
                try:
                    os.fchmod(out_fd, 0o600)
                    out_file = os.fdopen(out_fd, "wb")
                    out_fd_owned = False
                    with out_file as out_handle, zf.open(info, "r") as src_handle:
                        while chunk := src_handle.read(1024 * 1024):
                            file_written += len(chunk)
                            if file_written > spec["size"]:
                                raise ModelDownloadError(f"Extracted {role} model exceeds its pinned size")
                            file_digest.update(chunk)
                            out_handle.write(chunk)
                        out_handle.flush()
                        os.fsync(out_handle.fileno())
                    if file_written != spec["size"] or file_digest.hexdigest() != spec["sha256"]:
                        raise ModelDownloadError(
                            f"Extracted {role} model does not match the reviewed manifest"
                        )
                    os.replace(out_temp_path, destination)
                    extracted[basename] = destination
                except Exception:
                    if out_fd_owned:
                        try:
                            os.close(out_fd)
                        except OSError:
                            pass
                    out_temp_path.unlink(missing_ok=True)
                    raise
        if len(extracted) != 2:
            raise ModelDownloadError("Model archive is missing required detector or recognizer files")
        return extracted[loaded["detector"]["filename"]], extracted[loaded["recognizer"]["filename"]]
    finally:
        if zip_fd_owned:
            try:
                os.close(zip_fd)
            except OSError:
                pass
        zip_temp_path.unlink(missing_ok=True)


def download_models(
    model_dir: Path,
    *,
    manifest: dict | None = None,
    profile: str = "yunet_sface",
    opener: Callable = urlopen,
) -> tuple[Path, Path]:
    loaded = manifest or load_manifest(profile=profile)
    if "archive" in loaded:
        return _download_archive_models(model_dir, loaded, opener=opener)
    model_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    paths = []
    for role in ("detector", "recognizer"):
        model = loaded[role]
        destination = model_dir / model["filename"]
        descriptor, temporary_name = tempfile.mkstemp(prefix=".face-model-", dir=model_dir)
        temporary_path = Path(temporary_name)
        digest = hashlib.sha256()
        written = 0
        fd_owned = True
        try:
            os.fchmod(descriptor, 0o600)
            output_file = os.fdopen(descriptor, "wb")
            fd_owned = False
            with output_file as output, opener(model["url"], timeout=60) as response:
                while chunk := response.read(1024 * 1024):
                    written += len(chunk)
                    if written > model["size"]:
                        raise ModelDownloadError(f"Downloaded {role} model exceeds its pinned size")
                    digest.update(chunk)
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            if written != model["size"] or digest.hexdigest() != model["sha256"]:
                raise ModelDownloadError(f"Downloaded {role} model does not match the reviewed manifest")
            os.replace(temporary_path, destination)
            paths.append(destination)
        except Exception:
            if fd_owned:
                try:
                    os.close(descriptor)
                except OSError:
                    pass
            temporary_path.unlink(missing_ok=True)
            raise
    return paths[0], paths[1]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Manage pinned face recognition models.")
    subparsers = parser.add_subparsers(dest="command", required=True)
    download = subparsers.add_parser("download", help="download and verify face recognition models")
    download.add_argument("--directory", type=Path)
    download.add_argument(
        "--profile",
        choices=("yunet_sface", "arcface_l"),
        default="yunet_sface",
        help="model profile to download (default: yunet_sface)",
    )
    args = parser.parse_args(argv)
    if args.command == "download":
        default_dir = Path(os.getenv("IIHS_FACES_DIR", "var/faces")).expanduser() / "models"
        model_dir = (args.directory or default_dir).resolve()
        for path in download_models(model_dir, profile=args.profile):
            print(f"Verified {path.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
