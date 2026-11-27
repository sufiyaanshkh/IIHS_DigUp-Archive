from __future__ import annotations

import os
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth.database import connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session, load_session, utc_iso
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpAdapter, MediaNotFound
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

    def test_migration_idempotency_and_wal_mode(self) -> None:
        migrate(self.db_path)
        migrate(self.db_path)
        db = connect(self.db_path)
        try:
            mode = db.execute("PRAGMA journal_mode").fetchone()[0]
            self.assertEqual(str(mode).lower(), "wal")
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
            )
            self.assertEqual(len(registered), 1)
            handle = registered[0]["id"]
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

    def test_handle_survives_restart_and_two_adapters_share_db(self) -> None:
        photo = self.root / "photo.jpg"
        photo.write_bytes(b"\xff\xd8\xff\xd9")
        eng = _engine_settings(self.root, self.index_dir)

        # Two concurrent adapter instances sharing one DB (multi-worker case)
        worker_a = DigUpAdapter(eng, handle_db_path=self.db_path)
        worker_b = DigUpAdapter(eng, handle_db_path=self.db_path)
        try:
            hit = worker_a.register_hits([{"path": str(photo), "kind": "image", "info": {}}], "sess-owner")[0]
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
            batch = [{"path": str(photo), "kind": "image", "info": {}} for _ in range(100)]
            for _ in range(50):
                registered = adapter.register_hits(batch, "sess-bulk")
                all_handles.extend(item["id"] for item in registered if item is not None)
            self.assertEqual(len(all_handles), 5000)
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
            sid = cookie.split(".", 1)[0]

            registered = app.state.digup.register_hits([{"path": str(photo), "kind": "image", "info": {}}], sid)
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

            # Session expiry cleanup on load_session and purge_expired_handles
            db = connect(self.db_path)
            cookie2 = create_session(db, "u1", settings)
            sid2 = cookie2.split(".", 1)[0]
            expired_iso = utc_iso(datetime.now(timezone.utc) - timedelta(minutes=5))
            db.execute("UPDATE sessions SET expires_at = ? WHERE id = ?", (expired_iso, sid2))
            db.commit()
            db.close()

            registered2 = app.state.digup.register_hits([{"path": str(photo), "kind": "image", "info": {}}], sid2)
            self.assertIsNotNone(registered2[0])

            db = connect(self.db_path)
            try:
                self.assertIsNone(load_session(db, cookie2))
                remaining2 = db.execute("SELECT COUNT(*) FROM media_handles WHERE session_id = ?", (sid2,)).fetchone()[0]
                self.assertEqual(remaining2, 0)
            finally:
                db.close()

    def test_routes_do_not_call_private_register_hit(self) -> None:
        backend_root = Path(__file__).resolve().parents[1] / "app"
        for rel in ("api/routes/archive.py", "faces/routes.py"):
            source = (backend_root / rel).read_text(encoding="utf-8")
            self.assertNotIn("_register_hit", source, f"{rel} should call public register_hits()")


if __name__ == "__main__":
    unittest.main()
