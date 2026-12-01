from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse
from urllib.request import urlopen


MANIFEST_PATH = Path(__file__).with_name("models.json")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_MODEL_HOST = "media.githubusercontent.com"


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


def download_models(
    model_dir: Path,
    *,
    manifest: dict | None = None,
    opener: Callable = urlopen,
) -> tuple[Path, Path]:
    loaded = manifest or load_manifest()
    model_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    paths = []
    for role in ("detector", "recognizer"):
        model = loaded[role]
        destination = model_dir / model["filename"]
        descriptor, temporary_name = tempfile.mkstemp(prefix=".face-model-", dir=model_dir)
        temporary_path = Path(temporary_name)
        digest = hashlib.sha256()
        written = 0
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "wb") as output, opener(model["url"], timeout=60) as response:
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
            try:
                os.close(descriptor)
            except OSError:
                pass
            temporary_path.unlink(missing_ok=True)
            raise
    return paths[0], paths[1]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Manage pinned OpenCV Zoo face models.")
    subparsers = parser.add_subparsers(dest="command", required=True)
    download = subparsers.add_parser("download", help="download and verify the YuNet and SFace models")
    download.add_argument("--directory", type=Path)
    args = parser.parse_args(argv)
    if args.command == "download":
        default_dir = Path(os.getenv("IIHS_FACES_DIR", "var/faces")).expanduser() / "models"
        model_dir = (args.directory or default_dir).resolve()
        for path in download_models(model_dir):
            print(f"Verified {path.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
