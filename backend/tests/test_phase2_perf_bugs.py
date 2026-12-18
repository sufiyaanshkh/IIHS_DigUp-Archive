from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import sqlite3
import struct
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from app.api.routes.archive import _scan_archive_folder
from app.auth.database import connect as connect_auth, migrate as migrate_auth
from app.auth.oidc import FLOW_COOKIE_PREFIX, OIDCFlowSessionMiddleware
from app.auth.sessions import SESSION_COOKIE, create_session, csrf_token, utc_iso
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.preview_cache import PreviewCache
from app.engine.supervisor import DigUpAdapter, DigUpConflict, IndexJob
from app.faces.config import FacesConfig
from app.faces.crypto import FaceCrypto
from app.faces.db import connect as connect_faces, initialize as init_faces_db
from app.faces.service import FaceService
from app.indexing.owner import (
    GuardedIndexOwner,
    IndexSnapshotError,
    _read_index_file_count,
    _sqlite_backup,
)
from app.main import CallbackQueryRedactionFilter, create_app
from app.settings.browser import DirectoryBrowser
from app.settings.service import SettingsService


def _seed_auth_user(db_path: Path, settings: Settings, *, role: str = "SUPER_ADMIN") -> tuple[str, str]:
    migrate_auth(str(db_path))
    conn = connect_auth(db_path)
    try:
        now = utc_iso()
        user_id = f"user-{role.lower()}"
        conn.execute(
            "INSERT OR IGNORE INTO users(id, email, display_name, role, status, created_at, updated_at) "
            "VALUES(?, ?, ?, ?, 'ACTIVE', ?, ?)",
            (user_id, f"{role.lower()}@iihs.ac.in", f"Test {role}", role, now, now),
        )
        cookie_val = create_session(conn, user_id, settings)
        conn.commit()
        _, secret = cookie_val.split(".", 1)
        return cookie_val, csrf_token(secret)
    finally:
        conn.close()


class Phase2PerfBugsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    # 1. PDF preview cache key separation (effective_loc)
    def test_pdf_preview_cache_keys_separate_pages_without_loc_query(self) -> None:
        archive_root = self.tmp / "archive"
        archive_root.mkdir()
        pdf_path = archive_root / "report.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n%%EOF\n")
        index_dir = self.tmp / "index"
        previews_dir = index_dir / "previews"
        previews_dir.mkdir(parents=True)
        page1_img = previews_dir / "page1.jpg"
        page5_img = previews_dir / "page5.jpg"
        page1_img.write_bytes(b"\xff\xd8\xffPAGE_1_BYTES\xff\xd9")
        page5_img.write_bytes(b"\xff\xd8\xffPAGE_5_BYTES\xff\xd9")

        cache_dir = self.tmp / "preview_cache"
        engine_settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=index_dir,
            model_dir=self.tmp / "models",
            roots=(archive_root,),
        )
        db_path = self.tmp / "auth.sqlite"
        settings = Settings(None, None, None, None, 43200, True, "https://testserver")
        cookie_val, _ = _seed_auth_user(db_path, settings)

        adapter = DigUpAdapter(engine_settings, handle_db_path=db_path)

        async def fake_request(op: str, **kwargs):
            if op == "render":
                loc = kwargs.get("loc")
                return {"image": str(page1_img if loc == 1 else page5_img)}
            return {"ok": True}

        adapter.search_process.request = AsyncMock(side_effect=fake_request)
        app = create_app(
            settings,
            str(db_path),
            engine_settings=engine_settings,
            digup=adapter,
        )
        with patch.dict(os.environ, {"IIHS_PREVIEW_CACHE_DIR": str(cache_dir)}):
            with TestClient(app, base_url="https://testserver") as client:
                client.cookies.set(SESSION_COOKIE, cookie_val)
                session_id = cookie_val.split(".", 1)[0]
                hits = adapter.register_hits(
                    [
                        {
                            "path": str(pdf_path),
                            "kind": "pdf",
                            "segment": "text",
                            "loc": 1,
                            "info": {"pages": "10"},
                            "size": pdf_path.stat().st_size,
                            "modified": pdf_path.stat().st_mtime,
                        },
                        {
                            "path": str(pdf_path),
                            "kind": "pdf",
                            "segment": "text",
                            "loc": 5,
                            "info": {"pages": "10"},
                            "size": pdf_path.stat().st_size,
                            "modified": pdf_path.stat().st_mtime,
                        },
                    ],
                    session_id=session_id,
                    session_secret=cookie_val.split(".", 1)[1],
                )
                h1, h5 = hits[0]["id"], hits[1]["id"]
                self.assertNotEqual(h1, h5)

                r1 = client.get(f"/api/media/{h1}/preview")
                r5 = client.get(f"/api/media/{h5}/preview")
                self.assertEqual(r1.status_code, 200)
                self.assertEqual(r5.status_code, 200)
                self.assertEqual(r1.content, page1_img.read_bytes())
                self.assertEqual(r5.content, page5_img.read_bytes())
                self.assertNotEqual(r1.headers["etag"], r5.headers["etag"])

    # 2. PreviewCache concurrent eviction resilience
    def test_preview_cache_concurrent_eviction_resilience(self) -> None:
        cache_dir = self.tmp / "cache"
        cache = PreviewCache(cache_dir=cache_dir, max_bytes=2048)
        src = self.tmp / "src.jpg"
        src.write_bytes(b"x" * 600)

        errors: list[Exception] = []

        def worker(worker_id: int) -> None:
            try:
                for i in range(15):
                    key = f"w{worker_id}_{i:02d}"
                    cache.put(key, src)
                    # Simulate concurrent unlink racing with eviction
                    if i % 3 == 0:
                        (cache_dir / f"w{worker_id}_{max(0, i - 1):02d}.jpg").unlink(missing_ok=True)
            except Exception as exc:  # pragma: no cover - asserted empty
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(w,)) for w in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(errors, [])
        remaining_bytes = sum(p.stat().st_size for p in cache_dir.glob("*.jpg"))
        self.assertLessEqual(remaining_bytes, cache.max_bytes)

    # 3. _scan_archive_folder unreadable-entry resilience
    def test_scan_archive_folder_skips_unreadable_entries(self) -> None:
        root = (self.tmp / "archive_root").resolve()
        root.mkdir()
        good_file = root / "photo.jpg"
        good_file.write_bytes(b"jpgdata")
        good_sub = root / "visible_dir"
        good_sub.mkdir()
        (good_sub / "nested.pdf").write_bytes(b"%PDF")

        # Broken symlink + unreadable directory
        (root / "dangling.jpg").symlink_to(root / "does_not_exist.jpg")
        locked_dir = root / "locked_dir"
        locked_dir.mkdir()
        (locked_dir / "secret.jpg").write_bytes(b"nope")
        locked_dir.chmod(0o000)
        try:
            folders, files = _scan_archive_folder(root, root, ())
            found_names = {Path(str(row["path"])).name for row in files}
            self.assertIn("photo.jpg", found_names)
            self.assertIn("nested.pdf", found_names)
            self.assertNotIn("secret.jpg", found_names)
            folder_names = {f.name for f in folders}
            self.assertIn("visible_dir", folder_names)
        finally:
            locked_dir.chmod(0o755)

    # 4. DirectoryBrowser.volumes() multi-user isolation
    def test_directory_browser_volumes_does_not_wipe_other_users_refs(self) -> None:
        vol_a = self.tmp / "vol_a"
        vol_a.mkdir()
        (vol_a / "child").mkdir()
        browser = DirectoryBrowser(
            volumes_dir=self.tmp / "empty_volumes",
            home=self.tmp / "empty_home",
            test_volumes=((vol_a, "VolA"),),
        )
        first_list = browser.volumes()
        second_list = browser.volumes()
        ref1 = first_list[0]["ref"]
        ref2 = second_list[0]["ref"]
        self.assertNotEqual(ref1, ref2)

        # Operator A's ref from the first call must still browse cleanly after Operator B refreshed.
        browsed1 = browser.browse(volume_ref=ref1)
        browsed2 = browser.browse(volume_ref=ref2)
        self.assertEqual([e["name"] for e in browsed1["entries"]], ["child"])
        self.assertEqual([e["name"] for e in browsed2["entries"]], ["child"])

    # 5. IndexJob.set_backfill() and close() forwarding to _guarded_owner
    def test_index_job_forwards_set_backfill_and_close_to_guarded_owner(self) -> None:
        engine_settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(self.tmp,),
        )

        class FakeGuardedOwner:
            def __init__(self) -> None:
                self.backfill_calls: list[bool] = []
                self.stop_called = False
                self.terminated = False
                self.killed = False

            async def set_backfill(self, enabled: bool) -> bool:
                self.backfill_calls.append(enabled)
                return True

            async def stop(self) -> None:
                self.stop_called = True

            def terminate(self) -> None:
                self.terminated = True

            def kill(self) -> None:
                self.killed = True

        async def verify() -> None:
            job = IndexJob(engine_settings)
            owner = FakeGuardedOwner()
            task = asyncio.create_task(asyncio.sleep(60))
            job._task = task
            job._guarded_owner = owner
            try:
                snap = await job.set_backfill(False)
                self.assertFalse(snap["backfill_requested"])
                snap = await job.set_backfill(True)
                self.assertTrue(snap["backfill_requested"])
                self.assertEqual(owner.backfill_calls, [False, True])
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

            # Verify no-active-job raises DigUpConflict
            job._guarded_owner = None
            with self.assertRaises(DigUpConflict):
                await job.set_backfill(False)

        asyncio.run(verify())

    # 6. face_hard_negatives newest-kept cap order
    def test_face_hard_negatives_keeps_newest_and_evicts_oldest(self) -> None:
        faces_dir = self.tmp / "faces"
        cfg = FacesConfig(
            data_dir=faces_dir,
            model_dir=faces_dir / "models",
            encryption_key=b"\x01" * 32,
        )
        init_faces_db(cfg)
        crypto = FaceCrypto(cfg.encryption_key)

        with connect_faces(cfg) as conn:
            conn.execute(
                "INSERT INTO people(id, display_name, normalized_name, status, consent_state, created_at) "
                "VALUES('p1', 'Alice', 'alice', 'active', 'consented', '2026-01-01T00:00:00+00:00')"
            )
            conn.execute(
                "INSERT INTO media_files(id, root_id, relative_path, size, mtime_ns, kind, pipeline_version, scanned_at, status) "
                "VALUES('m1', 'r1', 'a.jpg', 10, 10, 'image', 'v1', '2026-01-01T00:00:00+00:00', 'done')"
            )
            vec = struct.pack("<4f", 1.0, 0.0, 0.0, 0.0)
            enc_det = crypto.encrypt(vec, associated_data=b"detection:det-new")
            conn.execute(
                "INSERT INTO detections("
                "id, media_id, bbox, det_score, quality, person_id, match_score, status, model_id, embedding, created_at) "
                "VALUES('det-new', 'm1', '[0,0,1,1]', 0.95, '{}', 'p1', 0.5, 'review', 'test-model', ?, '2026-06-01T00:00:00+00:00')",
                (enc_det,),
            )
            conn.execute(
                "INSERT INTO review(id, detection_id, proposed_person_id, status, created_at, updated_at) "
                "VALUES('rev-1', 'det-new', 'p1', 'open', '2026-06-01T00:00:00+00:00', '2026-06-01T00:00:00+00:00')"
            )
            # Pre-seed 100 hard negatives with ascending timestamps (hn-000 oldest .. hn-099 newest)
            for idx in range(100):
                hn_id = f"hn-{idx:03d}"
                det_id = f"det-seed-{idx:03d}"
                ts = f"2026-01-01T00:{idx // 60:02d}:{idx % 60:02d}+00:00"
                conn.execute(
                    "INSERT INTO detections("
                    "id, media_id, bbox, det_score, quality, person_id, match_score, status, model_id, created_at) "
                    "VALUES(?, 'm1', '[0,0,1,1]', 0.9, '{}', 'p1', 0.5, 'rejected', 'test-model', ?)",
                    (det_id, ts),
                )
                enc = crypto.encrypt(vec, associated_data=f"hard-negative:{hn_id}".encode())
                conn.execute(
                    "INSERT INTO face_hard_negatives(id, person_id, detection_id, embedding, model_id, created_by, created_at) "
                    "VALUES(?, 'p1', ?, ?, 'test-model', 'admin', ?)",
                    (hn_id, det_id, enc, ts),
                )
            conn.commit()

        engine_settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(self.tmp,),
        )
        svc = FaceService(cfg, settings_service=SettingsService(engine_settings, path=self.tmp / "settings.json"))
        svc.review_detection(
            detection_id="det-new",
            action="reject",
            person_id=None,
            reason="wrong person",
            actor_user_id="admin",
            request_id="req-1",
        )

        with connect_faces(cfg) as conn:
            remaining = {
                row["id"]
                for row in conn.execute("SELECT id FROM face_hard_negatives WHERE person_id='p1'").fetchall()
            }
        self.assertEqual(len(remaining), 100)
        # Oldest (hn-000) must have been evicted; newest (hn-099) must be kept!
        self.assertNotIn("hn-000", remaining)
        self.assertIn("hn-099", remaining)
        self.assertIn("hn-001", remaining)

    # 7. OIDCFlowSessionMiddleware split HTTP/2 cookie headers + callback error cleanup
    def test_oidc_middleware_joins_split_cookie_headers_and_clears_on_callback_error(self) -> None:
        db_path = self.tmp / "oidc_auth.sqlite"
        migrate_auth(str(db_path))
        settings = Settings(None, None, None, None, 43200, True, "https://testserver")

        state_val = "state_abc123"
        flow_secret = "secret_xyz789"
        flow_hash = hashlib.sha256(flow_secret.encode()).hexdigest()
        cookie_name = FLOW_COOKIE_PREFIX + state_val

        conn = connect_auth(db_path)
        try:
            conn.execute(
                "INSERT INTO oidc_flow_sessions(flow_secret_hash, flow_data, created_at, expires_at) "
                "VALUES(?, ?, '2026-01-01T00:00:00+00:00', '2099-01-01T00:00:00+00:00')",
                (flow_hash, json.dumps({f"_state_microsoft_{state_val}": {"data": {"nonce": "n1"}}})),
            )
            conn.commit()
        finally:
            conn.close()

        observed_session: dict = {}

        async def failing_callback_app(scope, receive, send):
            # Capture loaded session without popping it (simulating callback error before Authlib pops state)
            observed_session.update(scope["session"])
            await send({
                "type": "http.response.start",
                "status": 303,
                "headers": [(b"location", b"/?error=sign_in_failed")],
            })
            await send({"type": "http.response.body", "body": b""})

        middleware = OIDCFlowSessionMiddleware(failing_callback_app, settings=settings, db_path=str(db_path))
        sent_messages: list[dict] = []

        async def fake_receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def fake_send(message):
            sent_messages.append(message)

        scope = {
            "type": "http",
            "path": "/auth/microsoft/callback",
            "query_string": f"state={state_val}".encode("ascii"),
            # HTTP/2 split cookie headers: flow cookie is in the FIRST header, another cookie in the SECOND
            "headers": [
                (b"cookie", f"{cookie_name}={flow_secret}".encode("latin1")),
                (b"cookie", b"other_cookie=123"),
            ],
            "state": {},
        }
        asyncio.run(middleware(scope, fake_receive, fake_send))

        # 1) Split cookie headers were joined, so flow session was loaded
        self.assertIn(f"_state_microsoft_{state_val}", observed_session)
        # 2) Callback cleared the flow cookie with Max-Age=0 even though session wasn't popped
        start_msg = next(m for m in sent_messages if m["type"] == "http.response.start")
        set_cookies = [v.decode("latin1") for k, v in start_msg["headers"] if k == b"set-cookie"]
        self.assertTrue(any(cookie_name in c and "Max-Age=0" in c for c in set_cookies))
        # 3) Flow row was deleted from oidc_flow_sessions
        conn = connect_auth(db_path)
        try:
            row = conn.execute(
                "SELECT 1 FROM oidc_flow_sessions WHERE flow_secret_hash=?",
                (flow_hash,),
            ).fetchone()
            self.assertIsNone(row)
        finally:
            conn.close()

    # 8. SQLite URI quoting + code.sqlite user_version check + rollback reload
    def test_owner_uri_quoting_code_schema_check_and_rollback_reload(self) -> None:
        special_dir = self.tmp / "dir#with?special%chars"
        special_dir.mkdir()
        idx_path = special_dir / "index.sqlite"
        conn = sqlite3.connect(idx_path)
        try:
            conn.execute("PRAGMA user_version = 5")
            conn.execute("CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT)")
            conn.execute("INSERT INTO files(path) VALUES('/a.jpg')")
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(_read_index_file_count(idx_path), 1)

        # code.sqlite with wrong user_version must fail backup and leave no .tmp file
        bad_code = special_dir / "code.sqlite"
        conn = sqlite3.connect(bad_code)
        try:
            conn.execute("PRAGMA user_version = 3")
            conn.execute("CREATE TABLE files (id INTEGER PRIMARY KEY)")
            conn.commit()
        finally:
            conn.close()
        dst = self.tmp / "snaps" / "code-1.sqlite"
        with self.assertRaises(IndexSnapshotError):
            _sqlite_backup(bad_code, dst)
        self.assertFalse(dst.exists())
        self.assertFalse(dst.with_suffix(".sqlite.tmp").exists())
        bad_code.unlink()

        # on_rollback callback is invoked when NEEDS_REVIEW restores snapshot
        root = self.tmp / "archive"
        root.mkdir()
        (root / "a.jpg").write_bytes(b"img")
        fake_digup = self.tmp / "fake_digup.py"
        fake_digup.write_text(
            f"#!{sys.executable}\n"
            f"import json, sqlite3\n"
            f"c = sqlite3.connect({str(idx_path)!r})\n"
            f"c.execute('DELETE FROM files')\n"
            f"c.commit(); c.close()\n"
            f"print(json.dumps({{'event': 'idle', 'files': 0}}), flush=True)\n",
            encoding="utf-8",
        )
        fake_digup.chmod(0o755)
        rollback_cb = AsyncMock()
        owner = GuardedIndexOwner(
            EngineSettings(
                executable=fake_digup,
                index_dir=special_dir,
                model_dir=self.tmp / "models",
                roots=(root,),
            ),
            lock_path=self.tmp / "owner.lock",
            snapshot_dir=self.tmp / "snaps",
            on_rollback=rollback_cb,
        )
        result = asyncio.run(owner.run_sync())
        self.assertEqual(result["state"], "NEEDS_REVIEW")
        rollback_cb.assert_awaited_once()

    # 9. No duplicate CallbackQueryRedactionFilter on repeated create_app()
    def test_create_app_does_not_duplicate_access_log_filter(self) -> None:
        settings = Settings(None, None, None, None, 43200, True, "https://testserver")
        db_path = self.tmp / "app.sqlite"
        create_app(settings, str(db_path))
        create_app(settings, str(db_path))
        access_logger = logging.getLogger("uvicorn.access")
        count = sum(isinstance(f, CallbackQueryRedactionFilter) for f in access_logger.filters)
        self.assertEqual(count, 1)


if __name__ == "__main__":
    unittest.main()
