from __future__ import annotations

import base64
import builtins
import hashlib
import io
import os
import sqlite3
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth.authorization import AuthenticatedSession, active_session, current_session
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.faces.adapter import DetectedFace, FakeAdapter
from app.faces.config import FacesConfig, enabled_from_env
from app.faces.crypto import FaceCrypto, FaceCryptoError
from app.faces import db as face_db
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
            self.assertEqual([row["version"] for row in migrations], [1, 2, 3, 4, 5])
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
            people_columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(people)")
            }
            self.assertTrue({"consent_basis_note", "former_at"} <= people_columns)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(database_path.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(database_path.parent.stat().st_mode), 0o700)

    def test_v5_migration_backfills_former_person_retention_timestamp(self) -> None:
        config = self.config()
        config.data_dir.mkdir(parents=True)
        database_path = config.data_dir / "faces.sqlite"
        with sqlite3.connect(database_path) as connection:
            connection.execute(
                "CREATE TABLE face_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
            )
            scripts = (
                face_db._SCHEMA_V1,
                face_db._SCHEMA_V2,
                face_db._SCHEMA_V3,
                face_db._SCHEMA_V4,
            )
            for version, script in enumerate(scripts, start=1):
                face_db._execute_script(connection, script)
                connection.execute(
                    "INSERT INTO face_migrations(version,applied_at) VALUES(?,?)",
                    (version, f"v{version}"),
                )
            connection.execute(
                "INSERT INTO people(id,display_name,normalized_name,status,created_at) "
                "VALUES('former','Synthetic Former','synthetic former','former',"
                "'2001-02-03T04:05:06+00:00')"
            )

        initialize(config)

        with connect(config) as connection:
            row = connection.execute(
                "SELECT consent_basis_note,former_at FROM people WHERE id='former'"
            ).fetchone()
            self.assertIsNone(row["consent_basis_note"])
            self.assertEqual(row["former_at"], "2001-02-03T04:05:06+00:00")
            self.assertEqual(
                connection.execute("SELECT MAX(version) FROM face_migrations").fetchone()[0],
                5,
            )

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
            audit_response = client.get("/api/faces/audit")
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
        self.assertEqual(audit_response.status_code, 200)
        audit_event = audit_response.json()["events"][0]
        self.assertEqual(audit_event["action"], "face_audit.viewed")
        self.assertNotIn("details", audit_event)
        application.dependency_overrides[current_session] = lambda: AuthenticatedSession(
            "employee", "session", "EMPLOYEE", "", "", "", False
        )
        with TestClient(application, base_url="http://testserver") as client:
            self.assertEqual(client.get("/api/faces/status").status_code, 403)
            self.assertEqual(client.get("/api/faces/audit").status_code, 403)

    def test_kill_switch_route_requires_admin_csrf_and_disables_face_endpoints(self) -> None:
        key = base64.b64encode(b"k" * 32).decode("ascii")
        with patch.dict(os.environ, {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_KEY": key,
            "IIHS_FACES_DIR": str(self.root / "kill-route-face-data"),
        }):
            application = self.app()
        admin = AuthenticatedSession("admin", "session", "ADMIN", "", "", "csrf-test", False)
        application.dependency_overrides[active_session] = lambda: admin
        application.dependency_overrides[current_session] = lambda: admin
        headers = {"origin": "http://testserver", "x-csrf-token": "csrf-test"}
        with TestClient(application, base_url="http://testserver") as client:
            no_csrf = client.post(
                "/api/faces/kill-switch",
                json={"confirmation": "PURGE ALL FACE DATA"},
            )
            wrong_confirmation = client.post(
                "/api/faces/kill-switch",
                headers=headers,
                json={"confirmation": "wrong"},
            )
            purged = client.post(
                "/api/faces/kill-switch",
                headers=headers,
                json={"confirmation": "PURGE ALL FACE DATA"},
            )
            status = client.get("/api/faces/status")
            blocked_people = client.get("/api/faces/people")
            audit_response = client.get("/api/faces/audit")

        self.assertEqual(no_csrf.status_code, 403)
        self.assertEqual(wrong_confirmation.status_code, 422)
        self.assertEqual(purged.status_code, 200)
        self.assertFalse(status.json()["enabled"])
        self.assertEqual(blocked_people.status_code, 503)
        self.assertIn(
            "face_kill_switch.activated",
            {event["action"] for event in audit_response.json()["events"]},
        )
        reviewer = AuthenticatedSession("reviewer", "session", "REVIEWER", "", "", "", False)
        application.dependency_overrides[active_session] = lambda: reviewer
        application.dependency_overrides[current_session] = lambda: reviewer
        with TestClient(application, base_url="http://testserver") as client:
            self.assertEqual(client.get("/api/faces/people").status_code, 403)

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

    def test_arcface_profile_manifest_and_noncommercial_gate(self) -> None:
        from app.faces.adapter import ArcFaceAdapter, FaceModelUnavailable

        manifest = load_manifest(profile="arcface_l")
        self.assertEqual(manifest["model_id"], "insightface-buffalo-l-scrfd10g-w600k-r50")
        self.assertEqual(manifest["detector"]["filename"], "det_10g.onnx")
        self.assertEqual(manifest["recognizer"]["filename"], "w600k_r50.onnx")
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS", None)
            with self.assertRaisesRegex(FaceModelUnavailable, "IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS"):
                ArcFaceAdapter(self.root / "missing-models")
        with patch.dict(os.environ, {"IIHS_FACES_ALLOW_NONCOMMERCIAL_MODELS": "true"}, clear=False):
            with self.assertRaisesRegex(FaceModelUnavailable, "not installed"):
                ArcFaceAdapter(self.root / "missing-models")

    def test_config_parses_model_profile_and_auto_accept_threshold(self) -> None:
        key = base64.b64encode(b"k" * 32).decode()
        with patch.dict(os.environ, {
            "IIHS_FACES_KEY": key,
            "IIHS_FACES_MODEL": "arcface_l",
            "IIHS_FACES_AUTO_ACCEPT_THRESHOLD": "0.45",
            "IIHS_FACES_AUTO_ACCEPT_MARGIN": "0.10",
        }, clear=False):
            config = FacesConfig.from_env()
        self.assertEqual(config.model_profile, "arcface_l")
        self.assertAlmostEqual(config.auto_accept_threshold, 0.45)
        self.assertAlmostEqual(config.auto_accept_margin, 0.10)
