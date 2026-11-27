from __future__ import annotations

import base64
import json
import os
import sqlite3
import tempfile
import time
import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth.database import connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session, load_session, utc_iso
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.handles import HANDLE_KEY_PURPOSE, stable_handle_id
from app.engine.supervisor import DigUpAdapter, MediaNotFound
from app.faces.adapter import FakeAdapter
from app.faces.config import FacesConfig
from app.faces.db import connect as faces_connect, initialize as init_faces_db
from app.faces.models import load_manifest
from app.faces.scanner import source_root_id
from app.main import create_app


def _settings() -> Settings:
    return Settings(None, None, None, None, 43200, True, "http://127.0.0.1:3000")


def _engine_settings(root: Path, index_dir: Path) -> EngineSettings:
    return EngineSettings(
        executable=root / "missing-digup",
        index_dir=index_dir,
        model_dir=root / "models",
        roots=(root,),
    )


def _seed_user(db_path: Path, user_id: str = "u1", email: str = "u1@example.org", role: str = "ADMIN") -> None:
    now = utc_iso()
    db = connect(db_path)
    try:
        db.execute(
            "INSERT INTO users(id, entra_tenant_id, entra_object_id, email, display_name, role, status, created_at, updated_at) "
            "VALUES (?, 't1', ?, ?, 'Test User', ?, 'ACTIVE', ?, ?)",
            (user_id, f"oid-{user_id}", email, role, now, now),
        )
        db.commit()
    finally:
        db.close()


def _create_disposable_digup_index(index_dir: Path, file_path: Path, kind: str = "image") -> None:
    index_dir.mkdir(parents=True, exist_ok=True)
    db_file = index_dir / "index.sqlite"
    st = file_path.stat()
    conn = sqlite3.connect(db_file)
    try:
        conn.execute("PRAGMA user_version = 5")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS files ("
            "id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, "
            "size INTEGER NOT NULL, mtime REAL NOT NULL, inode INTEGER NOT NULL, "
            "device INTEGER NOT NULL, state TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT OR REPLACE INTO files(path, kind, size, mtime, inode, device, state) "
            "VALUES (?, ?, ?, ?, ?, ?, 'done')",
            (str(file_path.resolve()), kind, st.st_size, st.st_mtime, st.st_ino, st.st_dev),
        )
        conn.commit()
    finally:
        conn.close()


class MediaHandlesPhase1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.db_path = self.base / "auth.sqlite"
        self.root = self.base / "archive"
        self.root.mkdir()
        self.index_dir = self.base / "index"
        self.index_dir.mkdir()
        migrate(self.db_path)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_migration_idempotency_and_pragmas(self) -> None:
        migrate(self.db_path)
        migrate(self.db_path)
        db = connect(self.db_path)
        try:
            mode = db.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(str(mode).lower(), "wal")
            sync_mode = db.execute("PRAGMA synchronous").fetchone()[0]
            self.assertEqual(int(sync_mode), 1)  # NORMAL = 1
            rows = db.execute(
                "SELECT version FROM schema_migrations WHERE version = '004_media_handles.sql'"
            ).fetchall()
            self.assertEqual(len(rows), 1)
            cols = {
                row["name"]
                for row in db.execute("PRAGMA table_info(media_handles)").fetchall()
            }
            self.assertEqual(
                cols,
                {
                    "id", "session_id", "root_id", "relative_path", "file_size", "mtime_ns",
                    "kind", "segment_id", "loc", "loc_end", "code", "archive",
                    "index_generation", "created_at", "expires_at",
                },
            )
        finally:
            db.close()

    def test_no_absolute_path_or_excerpt_stored_in_db(self) -> None:
        sample = self.root / "reports" / "secret-report.pdf"
        sample.parent.mkdir(parents=True)
        sample.write_bytes(b"%PDF-1.4\nhello")
        adapter = DigUpAdapter(_engine_settings(self.root, self.index_dir), handle_db_path=self.db_path)
        try:
            secret_excerpt = "CONFIDENTIAL_EXCERPT_TOKEN_987654"
            registered = adapter.register_hits(
                [{
                    "path": str(sample),
                    "kind": "pdf",
                    "segment": "page",
                    "segment_id": 42,
                    "loc": 3,
                    "loc_end": 3,
                    "excerpt": secret_excerpt,
                    "info": {"pages": "10"},
                }],
                "sess-1",
                session_secret="secret-1",
            )
            self.assertEqual(len(registered), 1)
            handle = registered[0]["id"]
            self.assertEqual(len(handle), 32)
            self.assertEqual(registered[0]["excerpt"], secret_excerpt)
        finally:
            adapter._handles.close()

        db = connect(self.db_path)
        try:
            row = db.execute("SELECT * FROM media_handles WHERE id = ?", (handle,)).fetchone()
            self.assertIsNotNone(row)
            serialized = " ".join(str(row[key]) for key in row.keys())
            self.assertNotIn(str(self.root.resolve()), serialized)
            self.assertNotIn(str(sample.resolve()), serialized)
            self.assertNotIn(secret_excerpt, serialized)
            self.assertEqual(row["relative_path"], "reports/secret-report.pdf")
            self.assertEqual(row["segment_id"], 42)
            self.assertEqual(row["loc"], 3.0)
        finally:
            db.close()

    def test_stable_handle_id_upsert_and_cross_session_isolation(self) -> None:
        photo = self.root / "stable.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        adapter = DigUpAdapter(_engine_settings(self.root, self.index_dir), handle_db_path=self.db_path)
        try:
            raw = {"path": str(photo), "kind": "image", "segment_id": 7, "loc": 0, "info": {}}
            with patch("app.engine.supervisor.time.time", return_value=1_000_000.0):
                first = adapter.register_hits([raw], "sess-a", session_secret="secret-a")[0]
            with patch("app.engine.supervisor.time.time", return_value=1_000_500.0):
                second = adapter.register_hits([raw], "sess-a", session_secret="secret-a")[0]
            with patch("app.engine.supervisor.time.time", return_value=1_000_500.0):
                other = adapter.register_hits([raw], "sess-b", session_secret="secret-b")[0]

            self.assertEqual(first["id"], second["id"])
            self.assertEqual(len(first["id"]), 32)
            self.assertNotIn("stable.jpg", first["id"])
            self.assertNotEqual(first["id"], other["id"])

            db = connect(self.db_path)
            try:
                rows_a = db.execute(
                    "SELECT created_at, expires_at FROM media_handles WHERE session_id = 'sess-a'"
                ).fetchall()
                self.assertEqual(len(rows_a), 1)
                self.assertEqual(rows_a[0]["created_at"], 1_000_000.0)
                self.assertEqual(rows_a[0]["expires_at"], 1_000_500.0 + adapter.settings.handle_ttl_seconds)
            finally:
                db.close()

            with patch("app.engine.handles.time.time", return_value=1_000_600.0):
                self.assertEqual(adapter.media(first["id"], session_id="sess-a").path, photo.resolve())
                with self.assertRaises(MediaNotFound):
                    adapter.media(first["id"], session_id="sess-b")
        finally:
            adapter._handles.close()

    def test_removed_root_or_new_exclusion_returns_404_for_existing_handle(self) -> None:
        _seed_user(self.db_path, "u1", "u1@example.org")
        subdir = self.root / "restricted"
        subdir.mkdir()
        photo = subdir / "item.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        settings = _settings()
        eng = _engine_settings(self.root, self.index_dir)

        app = create_app(settings, str(self.db_path), engine_settings=eng)
        with TestClient(app, base_url="http://127.0.0.1:8000") as client:
            db = connect(self.db_path)
            cookie = create_session(db, "u1", settings)
            db.commit()
            db.close()
            sid, secret = cookie.split(".", 1)

            handle = app.state.digup.register_hits(
                [{"path": str(photo), "kind": "image", "info": {}}],
                sid,
                session_secret=secret,
            )[0]["id"]
            self.assertEqual(client.get(f"/api/media/{handle}", cookies={SESSION_COOKIE: cookie}).status_code, 200)

            # New exclusion makes existing handle return 404
            app.state.digup.settings = replace(app.state.digup.settings, excluded_folders=(subdir,))
            self.assertEqual(client.get(f"/api/media/{handle}", cookies={SESSION_COOKIE: cookie}).status_code, 404)

            # Removing the root makes existing handle return 404
            app.state.digup.settings = replace(app.state.digup.settings, roots=(), excluded_folders=())
            self.assertEqual(client.get(f"/api/media/{handle}", cookies={SESSION_COOKIE: cookie}).status_code, 404)

    def test_lru_entry_respects_expires_at(self) -> None:
        photo = self.root / "ttl.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        eng = replace(_engine_settings(self.root, self.index_dir), handle_ttl_seconds=60)
        adapter = DigUpAdapter(eng, handle_db_path=self.db_path)
        try:
            with patch("app.engine.supervisor.time.time", return_value=2_000_000.0):
                handle = adapter.register_hits(
                    [{"path": str(photo), "kind": "image", "info": {}}],
                    "sess-ttl",
                    session_secret="secret-ttl",
                )[0]["id"]
            # Handle is warm in the LRU; reading past expires_at must fail and evict it
            with patch("app.engine.handles.time.time", return_value=2_000_061.0):
                with self.assertRaises(MediaNotFound):
                    adapter.media(handle, session_id="sess-ttl")
            self.assertNotIn(handle, adapter._handles._lru)
        finally:
            adapter._handles.close()

    def test_handle_survives_restart_and_two_adapters_share_db(self) -> None:
        photo = self.root / "photo.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        eng = _engine_settings(self.root, self.index_dir)

        # Two concurrent adapter instances sharing one DB (multi-worker case)
        worker_a = DigUpAdapter(eng, handle_db_path=self.db_path)
        worker_b = DigUpAdapter(eng, handle_db_path=self.db_path)
        try:
            hit = worker_a.register_hits(
                [{"path": str(photo), "kind": "image", "info": {}}],
                "sess-owner",
                session_secret="secret-owner",
            )[0]
            self.assertIsNotNone(hit)
            handle = hit["id"]

            ref_b = worker_b.media(handle, session_id="sess-owner")
            self.assertEqual(ref_b.path, photo.resolve())
            with self.assertRaises(MediaNotFound):
                worker_b.media(handle, session_id="sess-other")
        finally:
            worker_a._handles.close()
            worker_b._handles.close()

        # Simulate full process restart with a brand-new adapter instance
        restarted = DigUpAdapter(eng, handle_db_path=self.db_path)
        try:
            ref = restarted.media(handle, session_id="sess-owner")
            self.assertEqual(ref.path, photo.resolve())
            with self.assertRaises(MediaNotFound):
                restarted.media(handle, session_id="sess-other")
        finally:
            restarted._handles.close()

    def test_no_eviction_with_5000_handles(self) -> None:
        photo = self.root / "bulk.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        adapter = DigUpAdapter(_engine_settings(self.root, self.index_dir), handle_db_path=self.db_path)
        try:
            all_handles: list[str] = []
            for batch_idx in range(50):
                batch = [
                    {"path": str(photo), "kind": "image", "segment_id": batch_idx * 100 + i, "info": {}}
                    for i in range(100)
                ]
                registered = adapter.register_hits(batch, "sess-bulk", session_secret="secret-bulk")
                all_handles.extend(item["id"] for item in registered if item is not None)
            self.assertEqual(len(set(all_handles)), 5000)
            # First handle (evicted from 512-entry LRU) and last handle must both resolve
            self.assertEqual(adapter.media(all_handles[0], session_id="sess-bulk").path, photo.resolve())
            self.assertEqual(adapter.media(all_handles[2500], session_id="sess-bulk").path, photo.resolve())
            self.assertEqual(adapter.media(all_handles[-1], session_id="sess-bulk").path, photo.resolve())
        finally:
            adapter._handles.close()

    def test_handles_deleted_on_logout_and_session_expiry(self) -> None:
        _seed_user(self.db_path, "u1", "u1@example.org")
        photo = self.root / "logout.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        settings = _settings()
        eng = _engine_settings(self.root, self.index_dir)

        app = create_app(settings, str(self.db_path), engine_settings=eng)
        with TestClient(app, base_url="http://127.0.0.1:8000") as client:
            db = connect(self.db_path)
            cookie = create_session(db, "u1", settings)
            db.commit()
            db.close()
            sid, secret = cookie.split(".", 1)

            registered = app.state.digup.register_hits(
                [{"path": str(photo), "kind": "image", "info": {}}],
                sid,
                session_secret=secret,
            )
            handle = registered[0]["id"]
            self.assertEqual(client.get(f"/api/media/{handle}", cookies={SESSION_COOKIE: cookie}).status_code, 200)

            csrf = client.get("/auth/session", cookies={SESSION_COOKIE: cookie}).headers["x-csrf-token"]
            logout_resp = client.post(
                "/auth/logout",
                cookies={SESSION_COOKIE: cookie},
                headers={"origin": "http://127.0.0.1:3000", "x-csrf-token": csrf},
            )
            self.assertEqual(logout_resp.status_code, 204)

            db = connect(self.db_path)
            try:
                remaining = db.execute("SELECT COUNT(*) FROM media_handles WHERE session_id = ?", (sid,)).fetchone()[0]
                self.assertEqual(remaining, 0)
            finally:
                db.close()
            with self.assertRaises(MediaNotFound):
                app.state.digup.media(handle, session_id=sid)

            # Session expiry cleanup on load_session
            db = connect(self.db_path)
            cookie2 = create_session(db, "u1", settings)
            sid2, secret2 = cookie2.split(".", 1)
            expired_iso = utc_iso(datetime.now(timezone.utc) - timedelta(minutes=5))
            db.execute("UPDATE sessions SET expires_at = ? WHERE id = ?", (expired_iso, sid2))
            db.commit()
            db.close()

            registered2 = app.state.digup.register_hits(
                [{"path": str(photo), "kind": "image", "info": {}}],
                sid2,
                session_secret=secret2,
            )
            self.assertIsNotNone(registered2[0])

            db = connect(self.db_path)
            try:
                self.assertIsNone(load_session(db, cookie2))
                remaining2 = db.execute("SELECT COUNT(*) FROM media_handles WHERE session_id = ?", (sid2,)).fetchone()[0]
                self.assertEqual(remaining2, 0)
            finally:
                db.close()

    def test_faces_endpoints_work_across_restart(self) -> None:
        _seed_user(self.db_path, "u1", "u1@example.org", role="ADMIN")
        photo = self.root / "group.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        st = photo.stat()
        _create_disposable_digup_index(self.index_dir, photo, kind="image")

        faces_dir = self.base / "faces"
        faces_key = base64.urlsafe_b64encode(b"k" * 32).decode("ascii")
        faces_cfg = FacesConfig(
            data_dir=faces_dir.resolve(),
            model_dir=(faces_dir / "models").resolve(),
            encryption_key=b"k" * 32,
        )
        init_faces_db(faces_cfg)
        now = utc_iso()
        with faces_connect(faces_cfg) as fdb:
            fdb.execute(
                "INSERT INTO people(id, display_name, normalized_name, status, consent_state, created_at) "
                "VALUES ('p1', 'Priya Sharma', 'priya sharma', 'active', 'consented', ?)",
                (now,),
            )
            fdb.execute(
                "INSERT INTO media_files(id, root_id, relative_path, size, mtime_ns, kind, pipeline_version, scanned_at, status) "
                "VALUES ('m1', ?, 'group.jpg', ?, ?, 'image', '1', ?, 'done')",
                (source_root_id(self.root.resolve()), st.st_size, st.st_mtime_ns, now),
            )
            model_id = load_manifest()["model_id"]
            fdb.execute(
                "INSERT INTO detections(id, media_id, frame_ms, bbox, det_score, quality, person_id, match_score, runner_up_score, status, model_id, created_at) "
                "VALUES ('d-auto', 'm1', NULL, ?, 0.95, 0.9, 'p1', 0.85, 0.2, 'confirmed', ?, ?)",
                (json.dumps([0.1, 0.1, 0.3, 0.3]), model_id, now),
            )
            fdb.execute(
                "INSERT INTO detections(id, media_id, frame_ms, bbox, det_score, quality, person_id, match_score, runner_up_score, status, model_id, created_at) "
                "VALUES ('d-rev', 'm1', NULL, ?, 0.92, 0.85, 'p1', 0.55, 0.45, 'review', ?, ?)",
                (json.dumps([0.5, 0.1, 0.2, 0.2]), model_id, now),
            )
            fdb.execute(
                "INSERT INTO review(id, detection_id, proposed_person_id, status, created_at, updated_at) "
                "VALUES ('d-rev', 'd-rev', 'p1', 'open', ?, ?)",
                (now, now),
            )
            fdb.commit()

        settings = _settings()
        eng = _engine_settings(self.root, self.index_dir)
        env = {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_DIR": str(faces_dir),
            "IIHS_FACES_KEY": faces_key,
        }

        with patch.dict(os.environ, env, clear=False):
            app1 = create_app(settings, str(self.db_path), engine_settings=eng, face_adapter=FakeAdapter())
            with TestClient(app1, base_url="http://127.0.0.1:8000") as client1:
                db = connect(self.db_path)
                cookie = create_session(db, "u1", settings)
                db.commit()
                db.close()

                # Person-only gallery mints persistent handle
                gallery = client1.post(
                    "/api/search",
                    json={"query": "", "people": ["p1"]},
                    cookies={SESSION_COOKIE: cookie},
                )
                self.assertEqual(gallery.status_code, 200)
                handle = gallery.json()["hits"][0]["id"]

                # Review queue also mints persistent handle
                review1 = client1.get("/api/faces/review", cookies={SESSION_COOKIE: cookie})
                self.assertEqual(review1.status_code, 200)
                review_media_id = review1.json()["detections"][0]["media_id"]

            # Restart with fresh FastAPI app on same DBs
            app2 = create_app(settings, str(self.db_path), engine_settings=eng, face_adapter=FakeAdapter())
            with TestClient(app2, base_url="http://127.0.0.1:8000") as client2:
                # /api/media/{handle}/faces works across restart
                faces_resp = client2.get(f"/api/media/{handle}/faces", cookies={SESSION_COOKIE: cookie})
                self.assertEqual(faces_resp.status_code, 200)
                self.assertEqual(faces_resp.json()["faces"][0]["person_id"], "p1")

                # Review handle from before restart resolves after restart
                review_meta = client2.get(f"/api/media/{review_media_id}", cookies={SESSION_COOKIE: cookie})
                self.assertEqual(review_meta.status_code, 200)

                # /api/faces/review works after restart and returns same stable handle
                review2 = client2.get("/api/faces/review", cookies={SESSION_COOKIE: cookie})
                self.assertEqual(review2.status_code, 200)
                self.assertEqual(review2.json()["detections"][0]["media_id"], review_media_id)

                # /api/media/{handle}/faces/{person_id}/reject works across restart
                csrf = client2.get("/auth/session", cookies={SESSION_COOKIE: cookie}).headers["x-csrf-token"]
                reject_resp = client2.post(
                    f"/api/media/{handle}/faces/p1/reject",
                    cookies={SESSION_COOKIE: cookie},
                    headers={"origin": "http://127.0.0.1:3000", "x-csrf-token": csrf},
                )
                self.assertEqual(reject_resp.status_code, 200)
                self.assertTrue(reject_resp.json()["rejected"])

    def test_handle_key_derivation_uses_purpose_label(self) -> None:
        common = dict(
            root_id="root-abc",
            relative_path="folder/photo.jpg",
            file_size=1234,
            mtime_ns=987654321,
            kind="image",
            segment_id=5,
            loc=0.0,
            loc_end=None,
            code=False,
            archive=False,
        )
        default_id = stable_handle_id("session-secret-1", **common)
        explicit_id = stable_handle_id("session-secret-1", purpose=HANDLE_KEY_PURPOSE, **common)
        other_label_id = stable_handle_id("session-secret-1", purpose="other-purpose-v1", **common)
        self.assertEqual(HANDLE_KEY_PURPOSE, "media-handle-v1")
        self.assertEqual(default_id, explicit_id)
        self.assertNotEqual(default_id, other_label_id)
        self.assertEqual(len(default_id), 32)
        self.assertEqual(len(other_label_id), 32)

    def test_routes_do_not_call_private_register_hit(self) -> None:
        backend_root = Path(__file__).resolve().parents[1] / "app"
        for rel in ("api/routes/archive.py", "faces/routes.py"):
            source = (backend_root / rel).read_text(encoding="utf-8")
            self.assertNotIn("_register_hit", source, f"{rel} should call public register_hits()")

    def test_all_media_routes_return_404_for_unknown_expired_and_wrong_session(self) -> None:
        _seed_user(self.db_path, "u1", "u1@example.org", role="ADMIN")
        _seed_user(self.db_path, "u2", "u2@example.org", role="ADMIN")
        photo = self.root / "sample.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")

        faces_dir = self.base / "faces-404"
        faces_key = base64.urlsafe_b64encode(b"z" * 32).decode("ascii")
        settings = _settings()
        eng = replace(_engine_settings(self.root, self.index_dir), handle_ttl_seconds=60)
        env = {
            "IIHS_FACES_ENABLED": "true",
            "IIHS_FACES_DIR": str(faces_dir),
            "IIHS_FACES_KEY": faces_key,
        }

        with patch.dict(os.environ, env, clear=False):
            app = create_app(settings, str(self.db_path), engine_settings=eng, face_adapter=FakeAdapter())
            with TestClient(app, base_url="http://127.0.0.1:8000") as client:
                db = connect(self.db_path)
                cookie1 = create_session(db, "u1", settings)
                cookie2 = create_session(db, "u2", settings)
                db.commit()
                db.close()
                sid1, secret1 = cookie1.split(".", 1)
                csrf1 = client.get("/auth/session", cookies={SESSION_COOKIE: cookie1}).headers["x-csrf-token"]
                csrf2 = client.get("/auth/session", cookies={SESSION_COOKIE: cookie2}).headers["x-csrf-token"]

                with patch("app.engine.supervisor.time.time", return_value=3_000_000.0):
                    handle = app.state.digup.register_hits(
                        [{"path": str(photo), "kind": "image", "info": {}}],
                        sid1,
                        session_secret=secret1,
                    )[0]["id"]

                def endpoints(h: str) -> list[tuple[str, str]]:
                    return [
                        ("GET", f"/api/media/{h}"),
                        ("GET", f"/api/media/{h}/faces"),
                        ("POST", f"/api/media/{h}/faces/p1/reject"),
                        ("GET", f"/api/media/{h}/image-metadata"),
                        ("GET", f"/api/media/{h}/checksum"),
                        ("GET", f"/api/media/{h}/preview"),
                        ("GET", f"/api/media/{h}/frame?at=0"),
                        ("GET", f"/api/media/{h}/download"),
                        ("GET", f"/api/media/{h}/stream"),
                    ]

                # 1. Unknown handle -> 404 on every route
                for method, path in endpoints("unknown-handle-does-not-exist"):
                    with self.subTest(case="unknown", method=method, path=path):
                        resp = (
                            client.post(
                                path,
                                cookies={SESSION_COOKIE: cookie1},
                                headers={"origin": "http://127.0.0.1:3000", "x-csrf-token": csrf1},
                            )
                            if method == "POST"
                            else client.get(path, cookies={SESSION_COOKIE: cookie1})
                        )
                        self.assertEqual(resp.status_code, 404)

                # 2. Wrong session -> 404 on every route
                with patch("app.engine.handles.time.time", return_value=3_000_010.0):
                    for method, path in endpoints(handle):
                        with self.subTest(case="wrong_session", method=method, path=path):
                            resp = (
                                client.post(
                                    path,
                                    cookies={SESSION_COOKIE: cookie2},
                                    headers={"origin": "http://127.0.0.1:3000", "x-csrf-token": csrf2},
                                )
                                if method == "POST"
                                else client.get(path, cookies={SESSION_COOKIE: cookie2})
                            )
                            self.assertEqual(resp.status_code, 404)

                # 3. Expired handle -> 404 on every route
                with patch("app.engine.handles.time.time", return_value=3_000_100.0):
                    for method, path in endpoints(handle):
                        with self.subTest(case="expired", method=method, path=path):
                            resp = (
                                client.post(
                                    path,
                                    cookies={SESSION_COOKIE: cookie1},
                                    headers={"origin": "http://127.0.0.1:3000", "x-csrf-token": csrf1},
                                )
                                if method == "POST"
                                else client.get(path, cookies={SESSION_COOKIE: cookie1})
                            )
                            self.assertEqual(resp.status_code, 404)

    def test_preview_and_frame_return_415_only_for_unsupported_kinds(self) -> None:
        _seed_user(self.db_path, "u1", "u1@example.org", role="ADMIN")
        audio = self.root / "clip.mp3"
        audio.write_bytes(b"ID3audio")
        photo = self.root / "still.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        settings = _settings()
        eng = _engine_settings(self.root, self.index_dir)

        app = create_app(settings, str(self.db_path), engine_settings=eng)
        with TestClient(app, base_url="http://127.0.0.1:8000") as client:
            db = connect(self.db_path)
            cookie = create_session(db, "u1", settings)
            db.commit()
            db.close()
            sid, secret = cookie.split(".", 1)

            registered = app.state.digup.register_hits(
                [
                    {"path": str(audio), "kind": "audio", "info": {}},
                    {"path": str(photo), "kind": "image", "info": {}},
                ],
                sid,
                session_secret=secret,
            )
            audio_handle = registered[0]["id"]
            photo_handle = registered[1]["id"]

            self.assertEqual(
                client.get(f"/api/media/{audio_handle}/preview", cookies={SESSION_COOKIE: cookie}).status_code,
                415,
            )
            self.assertEqual(
                client.get(f"/api/media/{photo_handle}/frame?at=0", cookies={SESSION_COOKIE: cookie}).status_code,
                415,
            )
            self.assertEqual(
                client.get("/api/media/nonexistent/preview", cookies={SESSION_COOKIE: cookie}).status_code,
                404,
            )

    def test_sliding_ttl_throttled_and_capped_at_24h(self) -> None:
        photo = self.root / "sliding.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        eng = replace(_engine_settings(self.root, self.index_dir), handle_ttl_seconds=1800)
        adapter = DigUpAdapter(eng, handle_db_path=self.db_path)
        try:
            t0 = 4_000_000.0
            with patch("app.engine.supervisor.time.time", return_value=t0):
                handle = adapter.register_hits(
                    [{"path": str(photo), "kind": "image", "info": {}}],
                    "sess-slide",
                    session_secret="secret-slide",
                )[0]["id"]

            def db_expires() -> float:
                db = connect(self.db_path)
                try:
                    return float(
                        db.execute("SELECT expires_at FROM media_handles WHERE id = ?", (handle,)).fetchone()[0]
                    )
                finally:
                    db.close()

            self.assertEqual(db_expires(), t0 + 1800.0)

            # Read when >= 50% TTL remains (remaining=1300 >= 900): must NOT write to SQLite
            with patch("app.engine.handles.time.time", return_value=t0 + 500.0), \
                    patch.object(adapter._handles, "_open", wraps=adapter._handles._open) as open_spy:
                adapter.media(handle, session_id="sess-slide")
                open_spy.assert_not_called()
            self.assertEqual(db_expires(), t0 + 1800.0)

            # Read when < 50% TTL remains (remaining=800 < 900): extends to now + 1800
            with patch("app.engine.handles.time.time", return_value=t0 + 1000.0):
                ref = adapter.media(handle, session_id="sess-slide")
                self.assertEqual(ref.expires_at, t0 + 2800.0)
            self.assertEqual(db_expires(), t0 + 2800.0)

            # Subsequent read with >= 50% TTL remaining (remaining=1700 >= 900): must NOT write
            with patch("app.engine.handles.time.time", return_value=t0 + 1100.0), \
                    patch.object(adapter._handles, "_open", wraps=adapter._handles._open) as open_spy:
                adapter.media(handle, session_id="sess-slide")
                open_spy.assert_not_called()
            self.assertEqual(db_expires(), t0 + 2800.0)

            # Advance near the 24h ceiling (created_at + 86400)
            max_cap = t0 + 86400.0
            db = connect(self.db_path)
            try:
                db.execute("UPDATE media_handles SET expires_at = ? WHERE id = ?", (max_cap - 500.0, handle))
            finally:
                db.close()
            adapter._handles.clear_lru()

            # Read at max_cap - 600 (remaining=100 < 900): extends only to max_cap, not max_cap + 1200
            with patch("app.engine.handles.time.time", return_value=max_cap - 600.0):
                ref = adapter.media(handle, session_id="sess-slide")
                self.assertEqual(ref.expires_at, max_cap)
            self.assertEqual(db_expires(), max_cap)

            # Already at 24h cap (remaining=200 < 900): must NOT write
            with patch("app.engine.handles.time.time", return_value=max_cap - 200.0), \
                    patch.object(adapter._handles, "_open", wraps=adapter._handles._open) as open_spy:
                adapter.media(handle, session_id="sess-slide")
                open_spy.assert_not_called()
            self.assertEqual(db_expires(), max_cap)

            # Past 24h cap -> expired
            with patch("app.engine.handles.time.time", return_value=max_cap + 1.0):
                with self.assertRaises(MediaNotFound):
                    adapter.media(handle, session_id="sess-slide")
        finally:
            adapter._handles.close()


if __name__ == "__main__":
    unittest.main()
