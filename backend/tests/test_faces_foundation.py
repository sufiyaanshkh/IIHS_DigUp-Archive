from __future__ import annotations

import base64
import builtins
import hashlib
import io
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth.authorization import AuthenticatedSession, current_session
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.faces.adapter import DetectedFace, FakeAdapter
from app.faces.config import FacesConfig, enabled_from_env
from app.faces.crypto import FaceCrypto, FaceCryptoError
from app.faces.db import connect, initialize
from app.faces.models import download_models, load_manifest
from app.main import create_app


class FaceFoundationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def config(self, root: Path | None = None) -> FacesConfig:
        directory = root or self.root / "faces"
        return FacesConfig(directory, directory / "models", b"k" * 32)

    def app(self):
        return create_app(
            Settings(None, None, None, None, 43200, True, "http://testserver"),
            str(self.root / "auth.sqlite"),
            engine_settings=EngineSettings(
                executable=self.root / "synthetic-digup",
                index_dir=self.root / "disposable-index",
                model_dir=self.root / "models",
                roots=(),
            ),
        )

    def test_face_database_migrates_idempotently_with_private_wal_storage(self) -> None:
        config = self.config()
        database_path = initialize(config)
        initialize(config)

        with connect(config) as connection:
            migrations = connection.execute("SELECT version FROM face_migrations").fetchall()
            self.assertEqual([row["version"] for row in migrations], [1, 2, 3, 4])
            self.assertEqual(connection.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            for table in (
                "people", "enrollment_images", "media_files", "detections",
                "review", "pipeline_meta", "face_audit", "face_hard_negatives",
            ):
                self.assertIsNotNone(connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
                ).fetchone())
            review_columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(review)")
            }
            self.assertTrue({"reviewed_by", "reviewed_at"} <= review_columns)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(database_path.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(database_path.parent.stat().st_mode), 0o700)

    def test_encryption_round_trips_and_rejects_wrong_keys_or_tampering(self) -> None:
        encrypted = FaceCrypto(b"a" * 32).encrypt(b"synthetic embedding", associated_data=b"person-1")
        self.assertNotEqual(encrypted, b"synthetic embedding")
        self.assertEqual(
            FaceCrypto(b"a" * 32).decrypt(encrypted, associated_data=b"person-1"),
            b"synthetic embedding",
        )
        with self.assertRaises(FaceCryptoError):
            FaceCrypto(b"b" * 32).decrypt(encrypted, associated_data=b"person-1")
        with self.assertRaises(FaceCryptoError):
            FaceCrypto(b"a" * 32).decrypt(encrypted[:-1] + bytes([encrypted[-1] ^ 1]))
        with self.assertRaises(FaceCryptoError):
            FaceCrypto(b"short")

    def test_feature_flag_is_off_by_default_and_rejects_invalid_values(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(enabled_from_env())
        with patch.dict(os.environ, {"IIHS_FACES_ENABLED": "maybe"}):
            with self.assertRaisesRegex(ValueError, "must be a boolean"):
                enabled_from_env()

    def test_feature_off_registers_no_routes_and_imports_no_heavy_libraries(self) -> None:
        original_import = builtins.__import__

        def guarded_import(name, *args, **kwargs):
            if name.split(".", 1)[0] in {"cv2", "numpy", "onnx"}:
                raise AssertionError(f"heavy face library imported while feature is disabled: {name}")
            return original_import(name, *args, **kwargs)

        with patch.dict(os.environ, {"IIHS_FACES_ENABLED": "false"}), \
                patch("builtins.__import__", side_effect=guarded_import):
            application = self.app()
        self.assertNotIn("/api/faces/status", application.openapi()["paths"])

    def test_enabled_service_requires_a_valid_encryption_key(self) -> None:
        with patch.dict(os.environ, {"IIHS_FACES_ENABLED": "true", "IIHS_FACES_KEY": ""}):
            with self.assertRaisesRegex(ValueError, "IIHS_FACES_KEY"):
                self.app()

    def test_status_is_authenticated_role_gated_and_returns_only_counts(self) -> None:
        key = base64.b64encode(b"z" * 32).decode("ascii")
        with patch.dict(os.environ, {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_KEY": key,
            "IIHS_FACES_DIR": str(self.root / "face-data"),
        }):
            application = self.app()
        actor = AuthenticatedSession("admin", "session", "ADMIN", "", "", "", False)
        application.dependency_overrides[current_session] = lambda: actor
        with TestClient(application, base_url="http://testserver") as client:
            response = client.get("/api/faces/status")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            set(response.json()), {"enabled", "model_id", "counts", "worker_state", "scan"}
        )
        self.assertTrue(response.json()["enabled"])
        self.assertEqual(response.json()["counts"], {
            "people": 0, "enrollment_images": 0, "media_files": 0,
            "media_files_by_status": {}, "detections": 0, "pending_review": 0,
        })
        self.assertEqual(response.json()["worker_state"], "idle")
        self.assertEqual(response.json()["scan"]["state"], "idle")
        application.dependency_overrides[current_session] = lambda: AuthenticatedSession(
            "employee", "session", "EMPLOYEE", "", "", "", False
        )
        with TestClient(application, base_url="http://testserver") as client:
            self.assertEqual(client.get("/api/faces/status").status_code, 403)

    def test_fake_adapter_satisfies_model_adapter_contract(self) -> None:
        detection = DetectedFace((1.0, 2.0, 3.0, 4.0), (0.1, 0.2), 0.99)
        adapter = FakeAdapter((detection,), (0.25, 0.75))
        image = object()
        self.assertEqual(adapter.model_id, "fake-test-adapter")
        self.assertEqual(adapter.embedding_dim, 2)
        self.assertEqual(adapter.detect(image), (detection,))
        self.assertIs(adapter.align_crop(image, detection), image)
        self.assertEqual(adapter.embed(image), (0.25, 0.75))

    def test_model_manifest_is_pinned_and_download_verifies_sha_before_install(self) -> None:
        manifest = load_manifest()
        self.assertEqual(manifest["detector"]["license"], "MIT")
        self.assertEqual(manifest["recognizer"]["license"], "Apache-2.0")
        payload = b"synthetic-model-bytes"
        entry = {
            "filename": "test.onnx",
            "url": "https://media.githubusercontent.com/example/test.onnx",
            "sha256": hashlib.sha256(payload).hexdigest(),
            "size": len(payload),
        }
        fixture_manifest = {"schema_version": 1, "model_id": "test", "detector": entry,
                            "recognizer": {**entry, "filename": "test-recognizer.onnx"}}

        def opener(_url, *, timeout):
            self.assertEqual(timeout, 60)
            return io.BytesIO(payload)

        directory = self.root / "downloaded-models"
        detector, recognizer = download_models(directory, manifest=fixture_manifest, opener=opener)
        self.assertEqual(detector.read_bytes(), payload)
        self.assertEqual(recognizer.read_bytes(), payload)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(detector.stat().st_mode), 0o600)

    def test_model_hash_mismatch_never_installs_a_model(self) -> None:
        payload = b"not-the-model"
        entry = {
            "filename": "test.onnx",
            "url": "https://media.githubusercontent.com/example/test.onnx",
            "sha256": "0" * 64,
            "size": len(payload),
        }
        manifest = {"schema_version": 1, "model_id": "test", "detector": entry,
                    "recognizer": {**entry, "filename": "test-recognizer.onnx"}}
        with self.assertRaisesRegex(RuntimeError, "does not match"):
            download_models(self.root / "models", manifest=manifest,
                            opener=lambda _url, **_kwargs: io.BytesIO(payload))
        self.assertFalse((self.root / "models" / "test.onnx").exists())
