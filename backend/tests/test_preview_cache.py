from __future__ import annotations

import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from app.auth.database import connect, migrate
from app.auth.local import create_local_user, hash_password
from app.auth.sessions import SESSION_COOKIE, create_session, csrf_token
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpAdapter
from app.main import create_app


class PreviewCacheAndEtagTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmp.name)
        self.db_path = str(self.tmp_path / "auth.sqlite")
        self.cache_dir = self.tmp_path / "preview_cache"
        self.media_root = self.tmp_path / "media"
        self.media_root.mkdir(parents=True)
        self.sample_img = self.media_root / "photo.jpg"
        self.sample_img.write_bytes(b"\xff\xd8\xff\xe0fake-jpeg-source")
        self.rendered_img = self.tmp_path / "rendered.jpg"
        self.rendered_img.write_bytes(b"\xff\xd8\xff\xe0rendered-jpeg-bytes")
        migrate(self.db_path)

        self.settings = Settings(
            tenant_id=None,
            client_id=None,
            client_secret=None,
            redirect_uri=None,
            session_max_age=3600,
            cookie_secure=False,
            public_origin="http://localhost:3000",
            allowed_origins=("http://localhost:3000",),
            environment="development",
        )
        self.engine_settings = EngineSettings(
            executable=Path("/nonexistent/digup"),
            index_dir=self.tmp_path / "index",
            model_dir=self.tmp_path / "models",
            roots=(self.media_root,),
        )
        self.adapter = DigUpAdapter(self.engine_settings, handle_db_path=self.db_path)
        self.render_mock = AsyncMock(return_value=self.rendered_img)
        self.adapter.render = self.render_mock  # type: ignore[method-assign]

        self._old_cache_env = os.environ.get("IIHS_PREVIEW_CACHE_DIR")
        os.environ["IIHS_PREVIEW_CACHE_DIR"] = str(self.cache_dir)
        self.app = create_app(
            settings=self.settings,
            db_path=self.db_path,
            engine_settings=self.engine_settings,
            digup=self.adapter,
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        if self._old_cache_env is None:
            os.environ.pop("IIHS_PREVIEW_CACHE_DIR", None)
        else:
            os.environ["IIHS_PREVIEW_CACHE_DIR"] = self._old_cache_env
        self._tmp.cleanup()

    def _create_session(self, email: str) -> tuple[str, str, str]:
        with connect(self.db_path) as conn:
            user_id = create_local_user(
                conn,
                email=email,
                display_name=email,
                password_hash=hash_password("Str0ng!Pass#2026"),
                role="ADMIN",
                must_change_password=False,
                actor=None,
                request_id=None,
            )
            cookie_value = create_session(conn, user_id, self.settings)
            conn.commit()
        sid, secret = cookie_value.split(".", 1)
        return cookie_value, sid, csrf_token(secret)

    def _register_sample_handle(self, sid: str, secret: str) -> str:
        hits = self.adapter.register_hits(
            [{"path": str(self.sample_img), "kind": "image", "segment": "visual", "loc": 0, "score": 1.0}],
            sid,
            session_secret=secret,
        )
        return hits[0]["id"]

    def test_preview_rejects_disallowed_pixels_with_400(self) -> None:
        cookie, sid, _ = self._create_session("a@iihs.ac.in")
        handle = self._register_sample_handle(sid, cookie.split(".", 1)[1])
        self.client.cookies.set(SESSION_COOKIE, cookie)
        resp = self.client.get(f"/api/media/{handle}/preview?pixels=500")
        self.assertEqual(resp.status_code, 400)

    def test_preview_uses_disk_cache_and_etag_304_and_checks_auth_first(self) -> None:
        cookie1, sid1, _ = self._create_session("owner@iihs.ac.in")
        cookie2, _sid2, _ = self._create_session("other@iihs.ac.in")
        handle = self._register_sample_handle(sid1, cookie1.split(".", 1)[1])

        self.client.cookies.set(SESSION_COOKIE, cookie1)
        first = self.client.get(f"/api/media/{handle}/preview?pixels=320")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers.get("cache-control"), "private, max-age=3600")
        etag = first.headers.get("etag")
        self.assertIsNotNone(etag)
        self.assertEqual(self.render_mock.await_count, 1)
        self.assertEqual(stat.S_IMODE(self.cache_dir.stat().st_mode), 0o700)

        # Second request hits disk cache without re-rendering
        second = self.client.get(f"/api/media/{handle}/preview?pixels=320")
        self.assertEqual(second.status_code, 200)
        self.assertEqual(self.render_mock.await_count, 1)

        # Conditional request returns 304 for the owning session
        not_modified = self.client.get(
            f"/api/media/{handle}/preview?pixels=320",
            headers={"If-None-Match": etag},
        )
        self.assertEqual(not_modified.status_code, 304)

        # Another session with the same handle + ETag MUST get 404 (never 304)
        self.client.cookies.set(SESSION_COOKIE, cookie2)
        unauthorized = self.client.get(
            f"/api/media/{handle}/preview?pixels=320",
            headers={"If-None-Match": etag},
        )
        self.assertEqual(unauthorized.status_code, 404)

    def test_logout_clears_browser_cache(self) -> None:
        cookie, _sid, token = self._create_session("logout@iihs.ac.in")
        self.client.cookies.set(SESSION_COOKIE, cookie)
        resp = self.client.post(
            "/auth/logout",
            headers={"Origin": "http://localhost:3000", "X-CSRF-Token": token},
        )
        self.assertEqual(resp.status_code, 204)
        self.assertEqual(resp.headers.get("clear-site-data"), '"cache"')


if __name__ == "__main__":
    unittest.main()
