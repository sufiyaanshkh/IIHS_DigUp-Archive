from __future__ import annotations

import hashlib
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.requests import Request

from app.api.routes.local_auth import _client_ip
from app.auth.bootstrap_local import bootstrap
from app.auth.database import connect, migrate
from app.auth.local import check_rate_limit, rate_limit_retry_after
from app.auth.sessions import SESSION_COOKIE
from app.core.config import Settings
from app.main import create_app


class Phase1AuthSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.db_path = str(Path(self.tmp.name) / "auth.sqlite")
        migrate(self.db_path)
        self.settings = Settings(None, None, None, None, 43200, True, "https://testserver", True)
        self.client = TestClient(create_app(self.settings, self.db_path), base_url="https://testserver")
        self.origin = {"origin": "https://testserver"}

    def tearDown(self) -> None:
        self.client.close()
        self.tmp.cleanup()

    def test_disabled_register_skips_argon2_hashing_and_returns_403(self) -> None:
        body = {
            "display_name": "Disabled User",
            "email": "disabled@example.org",
            "password": "SyntheticPassword1!",
        }
        # Case 1: registration_enabled=0 in DB
        with patch("app.api.routes.local_auth.hash_password") as mock_hash:
            resp = self.client.post("/auth/local/register", headers=self.origin, json=body)
            self.assertEqual(resp.status_code, 403)
            mock_hash.assert_not_called()

        # Case 2: registration_enabled=1 in DB, but demo_registration_allowed=False
        db = connect(self.db_path)
        db.execute("UPDATE auth_configuration SET registration_enabled=1")
        db.close()
        disallowed_settings = Settings(None, None, None, None, 43200, True, "https://testserver", False)
        with TestClient(create_app(disallowed_settings, self.db_path), base_url="https://testserver") as client:
            with patch("app.api.routes.local_auth.hash_password") as mock_hash:
                resp = client.post("/auth/local/register", headers=self.origin, json=body)
                self.assertEqual(resp.status_code, 403)
                mock_hash.assert_not_called()

    def test_register_rate_limits_unconditionally_without_enumeration(self) -> None:
        db = connect(self.db_path)
        db.execute("UPDATE auth_configuration SET registration_enabled=1")
        db.close()
        with patch("app.api.routes.local_auth.hash_password", return_value="$argon2id$stub"):
            responses = []
            for idx in range(20):
                # Alternate between unique and duplicate emails to confirm no branching on IntegrityError.
                email = "same@example.org" if idx % 2 == 0 else f"user{idx}@example.org"
                resp = self.client.post("/auth/local/register", headers=self.origin, json={
                    "display_name": f"User {idx}",
                    "email": email,
                    "password": "SyntheticPassword1!",
                })
                self.assertEqual(resp.status_code, 201)
                responses.append(resp.json())
            self.assertEqual(len({r["message"] for r in responses}), 1)
            limited = self.client.post("/auth/local/register", headers=self.origin, json={
                "display_name": "User 21",
                "email": "user21@example.org",
                "password": "SyntheticPassword1!",
            })
            self.assertEqual(limited.status_code, 429)
            self.assertGreater(int(limited.headers["retry-after"]), 0)

    def test_check_rate_limit_prunes_by_window_seconds_and_retry_after_uses_max(self) -> None:
        db = connect(self.db_path)
        try:
            now = int(time.time())
            stale_key = hashlib.sha256(b"stale:key").hexdigest()
            db.execute(
                "INSERT INTO local_auth_attempts(key, attempts, window_start) VALUES(?, ?, ?)",
                (stale_key, 5, now - 120),
            )
            db.commit()
            # Prune with window_seconds=60 should remove the 120s-old row.
            self.assertTrue(check_rate_limit(db, "custom", "client", limit=5, window_seconds=60))
            self.assertIsNone(
                db.execute("SELECT 1 FROM local_auth_attempts WHERE key=?", (stale_key,)).fetchone()
            )

            # Insert IP bucket expiring sooner (now - 800) and identity bucket expiring later (now - 100).
            ip_key = hashlib.sha256(b"login:ip:198.51.100.5").hexdigest()
            id_key = hashlib.sha256(b"login:identity:alice@example.org").hexdigest()
            db.execute(
                "INSERT OR REPLACE INTO local_auth_attempts(key, attempts, window_start) VALUES(?, ?, ?)",
                (ip_key, 20, now - 800),
            )
            db.execute(
                "INSERT OR REPLACE INTO local_auth_attempts(key, attempts, window_start) VALUES(?, ?, ?)",
                (id_key, 20, now - 100),
            )
            db.commit()
            retry_after = rate_limit_retry_after(db, "login", "198.51.100.5", "alice@example.org", limit=20, window_seconds=900)
            self.assertIsNotNone(retry_after)
            # Must return max (~800s), not min (~100s).
            self.assertGreater(retry_after, 700)
        finally:
            db.close()

    def test_login_success_does_not_clear_ip_rate_limit_bucket(self) -> None:
        bootstrap(self.db_path, "valid@example.org", "Valid User", "ValidPass1!")
        # 19 failed logins against other accounts from the same IP.
        for idx in range(19):
            resp = self.client.post("/auth/local/login", headers=self.origin, json={
                "email": f"spray{idx}@example.org",
                "password": "WrongPassword1!",
            })
            self.assertEqual(resp.status_code, 401)

        # Valid self-login succeeds, but must NOT reset the IP bucket.
        ok = self.client.post("/auth/local/login", headers=self.origin, json={
            "email": "valid@example.org",
            "password": "ValidPass1!",
        })
        self.assertEqual(ok.status_code, 200)

        # 20th failure from this IP reaches the threshold, and 21st is blocked with 429.
        self.assertEqual(self.client.post("/auth/local/login", headers=self.origin, json={
            "email": "spray19@example.org",
            "password": "WrongPassword1!",
        }).status_code, 401)
        blocked = self.client.post("/auth/local/login", headers=self.origin, json={
            "email": "spray20@example.org",
            "password": "WrongPassword1!",
        })
        self.assertEqual(blocked.status_code, 429)

    def test_client_ip_handles_duplicate_xff_and_malformed_leftmost_tokens(self) -> None:
        app = create_app(
            Settings(None, None, None, None, 43200, True, "https://testserver",
                     trusted_proxies=("127.0.0.1/32", "10.0.0.0/8")),
            self.db_path,
        )

        def make_request(headers: list[tuple[bytes, bytes]], peer: str = "127.0.0.1") -> Request:
            return Request({
                "type": "http",
                "headers": headers,
                "client": (peer, 12345),
                "app": app,
                "state": {},
            })

        # Duplicate X-Forwarded-For headers: must read right-to-left across ALL headers.
        dup_req = make_request([
            (b"x-forwarded-for", b"198.51.100.1"),
            (b"x-forwarded-for", b"203.0.113.42, 10.1.2.3"),
        ])
        self.assertEqual(_client_ip(dup_req), "203.0.113.42")

        # Malformed attacker-controlled leftmost tokens must not defeat parsing of valid rightmost untrusted IP.
        malformed_left_req = make_request([
            (b"x-forwarded-for", b"not-an-ip, <script>, 203.0.113.99, 10.0.0.5"),
        ])
        self.assertEqual(_client_ip(malformed_left_req), "203.0.113.99")

        # Malformed rightmost token safely falls back to direct peer IP.
        malformed_right_req = make_request([
            (b"x-forwarded-for", b"203.0.113.99, bogus-token"),
        ])
        self.assertEqual(_client_ip(malformed_right_req), "127.0.0.1")

    def test_change_password_rotates_session_cookie_and_revokes_old_session(self) -> None:
        bootstrap(self.db_path, "rotate@example.org", "Rotate User", "InitialPass1!")
        login = self.client.post("/auth/local/login", headers=self.origin, json={
            "email": "rotate@example.org",
            "password": "InitialPass1!",
        })
        self.assertEqual(login.status_code, 200)
        old_cookie = self.client.cookies.get(SESSION_COOKIE)
        self.assertIsNotNone(old_cookie)
        old_sid = old_cookie.split(".", 1)[0]
        old_csrf = self.client.get("/auth/session").headers["x-csrf-token"]

        changed = self.client.post(
            "/auth/local/change-password",
            headers={**self.origin, "x-csrf-token": old_csrf},
            json={"current_password": "InitialPass1!", "new_password": "RotatedPass2!"},
        )
        self.assertEqual(changed.status_code, 204)
        self.assertIn("set-cookie", changed.headers)
        new_csrf = changed.headers.get("x-csrf-token")
        self.assertTrue(new_csrf)
        self.assertNotEqual(new_csrf, old_csrf)
        new_cookie = self.client.cookies.get(SESSION_COOKIE)
        self.assertIsNotNone(new_cookie)
        new_sid = new_cookie.split(".", 1)[0]
        self.assertNotEqual(new_sid, old_sid)

        # Old session is revoked in DB.
        with closing(sqlite3.connect(self.db_path)) as db:
            row = db.execute("SELECT revoked_at, revocation_reason FROM sessions WHERE id=?", (old_sid,)).fetchone()
            self.assertIsNotNone(row[0])
            self.assertEqual(row[1], "password_changed")

        # Old session cookie is rejected by /auth/session.
        with TestClient(create_app(self.settings, self.db_path), base_url="https://testserver") as stale_client:
            stale_client.cookies.set(SESSION_COOKIE, old_cookie)
            self.assertEqual(stale_client.get("/auth/session").status_code, 401)

        # New session cookie works and matches returned X-CSRF-Token.
        session_resp = self.client.get("/auth/session")
        self.assertEqual(session_resp.status_code, 200)
        self.assertEqual(session_resp.headers["x-csrf-token"], new_csrf)

    def test_production_disables_docs_redoc_and_openapi(self) -> None:
        prod_settings = Settings(
            None, None, None, None, 43200, True, "https://archive.example.org",
            demo_registration_allowed=False, environment="production",
        )
        with TestClient(create_app(prod_settings, self.db_path), base_url="https://archive.example.org") as prod_client:
            for path in ("/docs", "/redoc", "/openapi.json"):
                with self.subTest(path=path):
                    self.assertEqual(prod_client.get(path).status_code, 404)

        # Development keeps OpenAPI available.
        self.assertEqual(self.client.get("/openapi.json").status_code, 200)

    def test_cache_control_and_referrer_headers_on_auth_and_admin_endpoints(self) -> None:
        # Unauthenticated /auth/session
        unauth_session = self.client.get("/auth/session")
        self.assertEqual(unauth_session.status_code, 401)
        self.assertEqual(unauth_session.headers.get("cache-control"), "private, no-store")

        # Unauthenticated /api/admin/users
        unauth_admin = self.client.get("/api/admin/users")
        self.assertEqual(unauth_admin.status_code, 401)
        self.assertEqual(unauth_admin.headers.get("cache-control"), "private, no-store")

        # /auth/microsoft/callback when unconfigured (503)
        cb_503 = self.client.get("/auth/microsoft/callback", follow_redirects=False)
        self.assertEqual(cb_503.status_code, 503)
        self.assertEqual(cb_503.headers.get("cache-control"), "private, no-store")
        self.assertEqual(cb_503.headers.get("referrer-policy"), "no-referrer")

        # /auth/microsoft/callback when configured (failure redirect)
        entra_settings = Settings(
            "tenant-id", "client-id", "client-secret", "https://testserver/auth/microsoft/callback",
            43200, True, "https://testserver",
        )
        with TestClient(create_app(entra_settings, self.db_path), base_url="https://testserver") as entra_client:
            cb_redirect = entra_client.get("/auth/microsoft/callback?code=fake&state=fake", follow_redirects=False)
            self.assertEqual(cb_redirect.status_code, 303)
            self.assertEqual(cb_redirect.headers.get("cache-control"), "private, no-store")
            self.assertEqual(cb_redirect.headers.get("referrer-policy"), "no-referrer")

        # Authenticated /auth/session and /api/admin/*
        bootstrap(self.db_path, "admin@example.org", "Admin User", "AdminPass1!")
        self.assertEqual(self.client.post("/auth/local/login", headers=self.origin, json={
            "email": "admin@example.org",
            "password": "AdminPass1!",
        }).status_code, 200)
        auth_session = self.client.get("/auth/session")
        self.assertEqual(auth_session.status_code, 200)
        self.assertEqual(auth_session.headers.get("cache-control"), "private, no-store")

        for admin_path in ("/api/admin/users", "/api/admin/audit", "/api/admin/registration"):
            with self.subTest(path=admin_path):
                resp = self.client.get(admin_path)
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp.headers.get("cache-control"), "private, no-store")


if __name__ == "__main__":
    unittest.main()
