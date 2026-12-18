from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth.database import connect, migrate
from app.auth.local import create_local_user, hash_password
from app.auth.sessions import SESSION_COOKIE, create_session, csrf_token
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.main import create_app


class HealthAndOriginTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self._tmp.name) / "auth.sqlite")
        migrate(self.db_path)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _make_client(self, *, public_origin: str | None = "http://localhost:3000", allowed_origins: tuple[str, ...] = ()) -> TestClient:
        settings = Settings(
            tenant_id=None,
            client_id=None,
            client_secret=None,
            redirect_uri=None,
            session_max_age=3600,
            cookie_secure=False,
            public_origin=public_origin,
            allowed_origins=allowed_origins,
            environment="development",
        )
        engine_settings = EngineSettings(
            executable=Path("/nonexistent/digup"),
            index_dir=Path(self._tmp.name) / "index",
            model_dir=Path(self._tmp.name) / "models",
            roots=(),
        )
        app = create_app(settings=settings, db_path=self.db_path, engine_settings=engine_settings)
        return TestClient(app)

    def _admin_session(self, settings: Settings) -> tuple[str, str]:
        with connect(self.db_path) as conn:
            user_id = create_local_user(
                conn,
                email="admin@iihs.ac.in",
                display_name="Admin User",
                password_hash=hash_password("Str0ng!Pass#2026"),
                role="ADMIN",
                must_change_password=False,
                actor=None,
                request_id=None,
            )
            cookie_value = create_session(conn, user_id, settings)
            conn.commit()
        secret = cookie_value.split(".", 1)[1]
        return cookie_value, csrf_token(secret)

    def test_healthz_returns_ok_without_auth(self) -> None:
        client = self._make_client()
        response = client.get("/healthz")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body.get("status"), "ok")
        self.assertNotIn("roots", body)

    def test_allowed_origins_rejects_wildcard(self) -> None:
        with patch.dict(os.environ, {"IIHS_ALLOWED_ORIGINS": "*"}, clear=False):
            with self.assertRaises(ValueError):
                Settings.from_env().validate()

    def test_require_csrf_allows_configured_allowed_origin(self) -> None:
        client = self._make_client(
            public_origin="https://archive.tailnet.ts.net",
            allowed_origins=("http://localhost:3000", "http://127.0.0.1:3000"),
        )
        cookie_value, token = self._admin_session(client.app.state.settings)
        client.cookies.set(SESSION_COOKIE, cookie_value)
        response = client.post(
            "/api/engine/reload",
            headers={"Origin": "http://localhost:3000", "X-CSRF-Token": token},
        )
        # Engine is nonexistent so 503/500 is fine; what matters is it passed Origin+CSRF (not 403).
        self.assertNotEqual(response.status_code, 403)

    def test_require_csrf_distinguishes_origin_mismatch_from_csrf_invalid(self) -> None:
        client = self._make_client(
            public_origin="http://localhost:3000",
            allowed_origins=("http://localhost:3000",),
        )
        cookie_value, token = self._admin_session(client.app.state.settings)
        client.cookies.set(SESSION_COOKIE, cookie_value)

        bad_origin = client.post(
            "/api/engine/reload",
            headers={"Origin": "https://evil.example", "X-CSRF-Token": token},
        )
        self.assertEqual(bad_origin.status_code, 403)
        self.assertEqual(bad_origin.json().get("code"), "ORIGIN_MISMATCH")

        bad_csrf = client.post(
            "/api/engine/reload",
            headers={"Origin": "http://localhost:3000", "X-CSRF-Token": "wrong-token"},
        )
        self.assertEqual(bad_csrf.status_code, 403)
        self.assertEqual(bad_csrf.json().get("code"), "CSRF_INVALID")

    def test_local_login_accepts_configured_allowed_origin(self) -> None:
        client = self._make_client(
            public_origin=None,
            allowed_origins=("http://localhost:3000",),
        )
        self._admin_session(client.app.state.settings)
        resp = client.post(
            "/auth/local/login",
            json={"email": "admin@iihs.ac.in", "password": "Str0ng!Pass#2026"},
            headers={"Origin": "http://localhost:3000"},
        )
        self.assertEqual(resp.status_code, 200)


if __name__ == "__main__":
    unittest.main()
