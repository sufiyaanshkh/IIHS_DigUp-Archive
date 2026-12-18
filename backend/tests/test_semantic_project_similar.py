from __future__ import annotations

import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.auth.database import connect as auth_connect
from app.auth.sessions import SESSION_COOKIE, create_session
from app.catalog.db import connect as catalog_connect, init_db as init_catalog_db
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.engine.supervisor import DigUpAdapter, DigUpTimeout, DigUpUnavailable, MediaReference
from app.main import create_app
from app.schemas.archive import SearchRequest
from app.services.semantic_search import (
    extract_file_semantic_terms,
    filter_hits_for_project,
    resolve_project_scope,
)


def _create_index_db(path: Path, *, user_version: int = 5, rows: list[tuple[str, str]] | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as conn:
        conn.executescript(
            f"""
            CREATE TABLE files(
                id INTEGER PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                kind TEXT NOT NULL,
                size INTEGER NOT NULL,
                mtime REAL NOT NULL,
                inode INTEGER NOT NULL,
                device INTEGER NOT NULL,
                state TEXT NOT NULL DEFAULT 'done',
                detail TEXT,
                info TEXT,
                indexed_at REAL
            );
            CREATE TABLE segments(
                id INTEGER PRIMARY KEY,
                file INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
                kind TEXT NOT NULL,
                modality TEXT NOT NULL,
                loc REAL,
                loc_end REAL,
                excerpt TEXT,
                vec BLOB
            );
            PRAGMA user_version = {int(user_version)};
            """
        )
        for idx, (file_path, excerpt) in enumerate(rows or [], start=1):
            conn.execute(
                "INSERT INTO files(id, path, kind, size, mtime, inode, device, state) "
                "VALUES(?, ?, 'image', 100, 1000.0, ?, 1, 'done')",
                (idx, file_path, idx),
            )
            conn.execute(
                "INSERT INTO segments(id, file, kind, modality, loc, loc_end, excerpt) "
                "VALUES(?, ?, 'image', 'vision', NULL, NULL, ?)",
                (idx, idx, excerpt),
            )
        conn.commit()


class SemanticSearchUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.workspace = Path(self.tmp.name)
        self.root = self.workspace / "archive_root"
        self.root.mkdir()
        self.index_dir = self.workspace / "index"
        self.index_dir.mkdir()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_search_request_allows_blank_query_when_project_slug_set(self) -> None:
        req = SearchRequest(query="", project_slug="tnussp")
        self.assertEqual(req.query, "")
        self.assertEqual(req.project_slug, "tnussp")

        with self.assertRaises(ValidationError):
            SearchRequest(query="   ", project_slug="   ")

    def test_extract_file_semantic_terms_reads_v5_sqlite_and_rejects_other_versions(self) -> None:
        folder = self.root / "TNUSSP_Trichy_2023"
        folder.mkdir()
        photo = folder / "IMG_20230512_0042_wastewater_treatment_plant.jpg"
        photo.write_bytes(b"jpg-bytes")

        ref = MediaReference(
            path=photo,
            root=self.root,
            hit={"kind": "image", "excerpt": "field inspection near aeration basin"},
            session_id="sess-1",
            expires_at=9999999999.0,
        )

        # Schema v5 -> reads indexed caption/transcript
        _create_index_db(
            self.index_dir / "index.sqlite",
            user_version=5,
            rows=[(str(photo), "faecal sludge co-treatment unit in Trichy")],
        )
        query_text, terms = extract_file_semantic_terms(self.index_dir, ref)
        self.assertIn("faecal sludge co-treatment unit in Trichy", query_text)
        self.assertIn("wastewater", query_text.lower())
        self.assertNotIn("img", [t.lower() for t in terms])
        self.assertNotIn("0042", [t.lower() for t in terms])
        self.assertNotIn(str(self.root), query_text)
        self.assertNotIn(str(self.workspace), query_text)
        self.assertLessEqual(len(query_text), 240)

        # Wrong schema version (v4) -> skips DB read and falls back safely
        wrong_index = self.workspace / "index_v4"
        _create_index_db(
            wrong_index / "index.sqlite",
            user_version=4,
            rows=[(str(photo), "MUST_NOT_BE_READ_FROM_V4")],
        )
        query_v4, terms_v4 = extract_file_semantic_terms(wrong_index, ref)
        self.assertNotIn("MUST_NOT_BE_READ_FROM_V4", query_v4)
        self.assertIn("field inspection near aeration basin", query_v4)
        self.assertIn("wastewater", query_v4.lower())
        self.assertTrue(len(terms_v4) > 0)

        # Missing index DB -> falls back cleanly without error
        missing_index = self.workspace / "no_index"
        query_missing, terms_missing = extract_file_semantic_terms(missing_index, ref)
        self.assertIn("wastewater", query_missing.lower())
        self.assertIn("tnussp", query_missing.lower())
        self.assertNotIn(str(self.root), query_missing)
        self.assertTrue(len(terms_missing) > 0)

    def test_extract_file_semantic_terms_caps_at_240_chars_and_never_leaks_paths(self) -> None:
        folder = self.root / "Urban_Housing_Survey"
        folder.mkdir()
        doc = folder / "DSC_9911_affordable_housing_policy_brief.pdf"
        doc.write_bytes(b"%PDF-1.4")

        long_excerpt = f"Located at {self.root}/secret/path " + ("urban infrastructure resilience analysis " * 20)
        ref = MediaReference(
            path=doc,
            root=self.root,
            hit={"kind": "pdf", "excerpt": long_excerpt},
            session_id="sess-1",
            expires_at=9999999999.0,
        )
        query_text, terms = extract_file_semantic_terms(self.workspace / "absent", ref)
        self.assertLessEqual(len(query_text), 240)
        self.assertNotIn(str(self.root), query_text)
        self.assertNotIn(str(self.workspace), query_text)
        for term in terms:
            self.assertNotIn(str(self.root), term)
            self.assertNotIn(str(self.workspace), term)

    def test_resolve_project_scope_respects_catalog_disabled(self) -> None:
        cat_db = self.workspace / "catalog.sqlite"
        init_catalog_db(cat_db)
        with closing(catalog_connect(cat_db)) as conn:
            conn.execute(
                "INSERT INTO drives(id, sheet_name, display_name, updated_at) VALUES(1, 'D1', 'Drive 1', 'now')"
            )
            conn.execute(
                "INSERT INTO drive_folders(drive_id, folder_name, project_slug, project_name, updated_at) "
                "VALUES(1, 'TNUSSP_Trichy_2022', 'tnussp', 'TNUSSP', 'now')"
            )
            conn.commit()

        scope = resolve_project_scope(cat_db, "tnussp")
        self.assertIsNotNone(scope)
        assert scope is not None
        self.assertEqual(scope.project_name, "TNUSSP")
        self.assertEqual(scope.folder_names, ["TNUSSP_Trichy_2022"])

        with patch.dict(os.environ, {"IIHS_CATALOG_ENABLED": "false"}):
            self.assertIsNone(resolve_project_scope(cat_db, "tnussp"))

    def test_filter_hits_for_project_prioritizes_folder_and_project_matches(self) -> None:
        hits = [
            {"name": "unrelated_campus.jpg", "folder": "Campus_2023", "excerpt": "library courtyard"},
            {"name": "panel_talk.jpg", "folder": "Events", "excerpt": "TNUSSP sanitation discussion"},
            {"name": "site_visit.jpg", "folder": "TNUSSP_Trichy_2022", "excerpt": "treatment plant"},
        ]
        filtered = filter_hits_for_project(hits, "TNUSSP", ["TNUSSP_Trichy_2022"])
        self.assertEqual([h["name"] for h in filtered], ["site_visit.jpg", "panel_talk.jpg"])


class SemanticProjectAndSimilarApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.workspace = Path(self.tmp.name)
        self.root = self.workspace / "media"
        self.root.mkdir()
        self.code_root = self.workspace / "code"
        self.code_root.mkdir()
        self.index_dir = self.workspace / "index"
        self.index_dir.mkdir()
        self.auth_db = self.workspace / "auth.sqlite"
        self.catalog_db = self.workspace / "catalog.sqlite"
        self.settings = Settings(None, None, None, None, 43200, True, "http://testserver")

        # Create media files
        self.tnussp_dir = self.root / "TNUSSP_Trichy_2022"
        self.tnussp_dir.mkdir()
        self.tnussp_img1 = self.tnussp_dir / "IMG_1001_sanitation_worker_interview.jpg"
        self.tnussp_img1.write_bytes(b"jpg-1")
        self.tnussp_img2 = self.tnussp_dir / "IMG_1002_water_treatment_tank.jpg"
        self.tnussp_img2.write_bytes(b"jpg-2")

        self.other_dir = self.root / "Campus_Fest_2023"
        self.other_dir.mkdir()
        self.other_img = self.other_dir / "DSC_2001_stage_performance.jpg"
        self.other_img.write_bytes(b"jpg-3")

        self.code_file = self.code_root / "pipeline_worker.py"
        self.code_file.write_text("def run_pipeline():\n    return True\n", encoding="utf-8")

        # Seed catalog.sqlite
        init_catalog_db(self.catalog_db)
        with closing(catalog_connect(self.catalog_db)) as conn:
            conn.execute(
                "INSERT INTO drives(id, sheet_name, display_name, updated_at) VALUES(1, 'D1', 'Drive 1', 'now')"
            )
            conn.execute(
                "INSERT INTO drive_folders(drive_id, folder_name, project_slug, project_name, updated_at) "
                "VALUES(1, 'TNUSSP_Trichy_2022', 'tnussp', 'TNUSSP', 'now')"
            )
            conn.execute(
                "INSERT INTO drive_folders(drive_id, folder_name, project_slug, project_name, updated_at) "
                "VALUES(1, 'TNUSSP_Coimbatore_Workshop', 'tnussp', 'TNUSSP', 'now')"
            )
            conn.commit()

        # Seed read-only DigUp v5 index.sqlite
        _create_index_db(
            self.index_dir / "index.sqlite",
            user_version=5,
            rows=[
                (str(self.tnussp_img1), "sanitation worker discussing faecal sludge management"),
            ],
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _build_app(self, mock_search_return=None):
        engine = EngineSettings(
            executable=self.workspace / "missing-digup",
            index_dir=self.index_dir,
            model_dir=self.workspace / "models",
            roots=(self.root,),
            code_roots=(self.code_root,),
        )
        adapter = DigUpAdapter(engine)
        if mock_search_return is not None:
            if isinstance(mock_search_return, Exception):
                adapter.search_process.request = AsyncMock(side_effect=mock_search_return)
            else:
                adapter.search_process.request = AsyncMock(return_value=mock_search_return)
        app = create_app(self.settings, str(self.auth_db), engine_settings=engine, digup=adapter)
        app.state.catalog_db_path = self.catalog_db
        return app, adapter

    def _login(self, client: TestClient, *, user_id: str = "reader", role: str = "EMPLOYEE") -> str:
        db = auth_connect(self.auth_db)
        db.execute(
            "INSERT OR REPLACE INTO users(id,entra_tenant_id,entra_object_id,email,display_name,role,status,created_at,updated_at) "
            "VALUES(?,'tenant',?,?,'Test User',?,'ACTIVE','now','now')",
            (user_id, user_id, f"{user_id}@iihs.ac.in", role),
        )
        cookie = create_session(db, user_id, self.settings)
        db.commit()
        db.close()
        client.cookies.set(SESSION_COOKIE, cookie)
        return cookie

    def test_project_search_with_semantic_query_and_blank_query(self) -> None:
        ts_2022 = datetime(2022, 6, 15, tzinfo=timezone.utc).timestamp()
        ts_2023 = datetime(2023, 8, 10, tzinfo=timezone.utc).timestamp()
        raw_hits = [
            {
                "path": str(self.other_img),
                "kind": "image",
                "segment": "image",
                "loc": None,
                "loc_end": None,
                "info": {},
                "excerpt": "stage lights and performance",
                "score": 0.95,
                "modified": ts_2023,
                "size": self.other_img.stat().st_size,
            },
            {
                "path": str(self.tnussp_img1),
                "kind": "image",
                "segment": "image",
                "loc": None,
                "loc_end": None,
                "info": {},
                "excerpt": "sanitation worker interview",
                "score": 0.88,
                "modified": ts_2022,
                "size": self.tnussp_img1.stat().st_size,
            },
            {
                "path": str(self.tnussp_img2),
                "kind": "image",
                "segment": "image",
                "loc": None,
                "loc_end": None,
                "info": {},
                "excerpt": "water treatment tank",
                "score": 0.80,
                "modified": ts_2023,
                "size": self.tnussp_img2.stat().st_size,
            },
        ]
        app, adapter = self._build_app({"meaning": True, "strong": 2, "ms": {"total": 12}, "hits": raw_hits})

        with TestClient(app) as client:
            self._login(client)

            # 1. Project slug + semantic query
            resp = client.post(
                "/api/search",
                json={"query": "sanitation interview", "project_slug": "tnussp", "limit": 10},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertEqual(data["mode"], "hybrid")
            self.assertEqual(data["total"], 2)
            self.assertEqual(
                [h["name"] for h in data["hits"]],
                [self.tnussp_img1.name, self.tnussp_img2.name],
            )
            # Verify DigUp was called in hybrid mode with widened limit
            call_kwargs = adapter.search_process.request.call_args.kwargs
            self.assertEqual(call_kwargs["q"], "sanitation interview")
            self.assertTrue(call_kwargs["meaning"])
            self.assertGreaterEqual(call_kwargs["limit"], 60)

            # 2. Project slug + blank query
            resp_blank = client.post(
                "/api/search",
                json={"query": "", "project_slug": "tnussp", "limit": 10},
            )
            self.assertEqual(resp_blank.status_code, 200)
            blank_data = resp_blank.json()
            self.assertEqual(blank_data["total"], 2)
            blank_kwargs = adapter.search_process.request.call_args.kwargs
            self.assertIn("TNUSSP", blank_kwargs["q"])
            self.assertTrue(blank_kwargs["meaning"])

            # 3. Respects modified_from / modified_to
            resp_dated = client.post(
                "/api/search",
                json={
                    "query": "",
                    "project_slug": "tnussp",
                    "modified_from": "2023-01-01",
                    "modified_to": "2023-12-31",
                },
            )
            self.assertEqual(resp_dated.status_code, 200)
            self.assertEqual([h["name"] for h in resp_dated.json()["hits"]], [self.tnussp_img2.name])

    def test_project_search_unknown_slug_returns_404(self) -> None:
        app, _ = self._build_app({"meaning": True, "strong": 0, "hits": []})
        with TestClient(app) as client:
            self._login(client)
            resp = client.post("/api/search", json={"query": "water", "project_slug": "nonexistent-slug"})
            self.assertEqual(resp.status_code, 404)

    def test_media_similar_returns_semantic_hits_excluding_self_and_no_abs_paths(self) -> None:
        raw_hits = [
            {
                "path": str(self.tnussp_img1),
                "kind": "image",
                "segment": "image",
                "loc": None,
                "loc_end": None,
                "info": {},
                "excerpt": "sanitation worker interview",
                "score": 0.99,
                "modified": 1700000000.0,
                "size": self.tnussp_img1.stat().st_size,
            },
            {
                "path": str(self.tnussp_img2),
                "kind": "image",
                "segment": "image",
                "loc": None,
                "loc_end": None,
                "info": {},
                "excerpt": "water treatment tank",
                "score": 0.87,
                "modified": 1700000100.0,
                "size": self.tnussp_img2.stat().st_size,
            },
        ]
        app, adapter = self._build_app({"meaning": True, "strong": 2, "ms": {"total": 15}, "hits": raw_hits})

        with TestClient(app) as client:
            # Unauthenticated -> 401
            unauth = client.get("/api/media/some-handle/similar")
            self.assertEqual(unauth.status_code, 401)

            self._login(client)
            search_resp = client.post("/api/search", json={"query": "sanitation", "mode": "hybrid"})
            self.assertEqual(search_resp.status_code, 200)
            source_handle = search_resp.json()["hits"][0]["id"]

            similar_resp = client.get(f"/api/media/{source_handle}/similar?limit=5")
            self.assertEqual(similar_resp.status_code, 200)
            self.assertEqual(similar_resp.headers.get("cache-control"), "private, no-store")

            body = similar_resp.json()
            self.assertEqual(body["source_handle"], source_handle)
            self.assertEqual(body["source_name"], self.tnussp_img1.name)
            self.assertEqual(body["mode"], "hybrid")
            self.assertTrue(len(body["derived_terms"]) > 0)
            # Self excluded
            self.assertEqual(body["total"], 1)
            self.assertEqual([h["name"] for h in body["hits"]], [self.tnussp_img2.name])
            self.assertNotEqual(body["hits"][0]["id"], source_handle)

            # Never exposes absolute paths anywhere in response JSON
            raw_json = similar_resp.text
            self.assertNotIn(str(self.root), raw_json)
            self.assertNotIn(str(self.workspace), raw_json)

            # Unknown handle -> 404
            missing = client.get("/api/media/does-not-exist/similar")
            self.assertEqual(missing.status_code, 404)

    def test_media_similar_rejects_unauthorized_code_handle(self) -> None:
        code_hit = {
            "path": str(self.code_file),
            "kind": "code",
            "segment": "lines",
            "loc": 1,
            "loc_end": 2,
            "info": {},
            "excerpt": "def run_pipeline():",
            "score": 0.9,
            "modified": 1700000000.0,
            "size": self.code_file.stat().st_size,
        }
        app, adapter = self._build_app({"meaning": True, "strong": 1, "hits": [code_hit]})

        with TestClient(app) as client:
            # Login as EMPLOYEE and register a code handle under their session directly to test RBAC gate
            self._login(client, user_id="emp1", role="EMPLOYEE")
            # Fetch session_id from DB
            db = auth_connect(self.auth_db)
            row = db.execute("SELECT id FROM sessions WHERE user_id = 'emp1'").fetchone()
            db.close()
            session_id = row[0]
            registered = adapter.register_hits([code_hit], session_id, code=True)
            code_handle = registered[0]["id"]

            resp = client.get(f"/api/media/{code_handle}/similar")
            self.assertEqual(resp.status_code, 403)

    def test_media_similar_maps_engine_errors(self) -> None:
        raw_hit = {
            "path": str(self.tnussp_img1),
            "kind": "image",
            "segment": "image",
            "loc": None,
            "loc_end": None,
            "info": {},
            "excerpt": "sanitation worker",
            "score": 0.9,
            "modified": 1700000000.0,
            "size": self.tnussp_img1.stat().st_size,
        }
        app, adapter = self._build_app({"meaning": True, "strong": 1, "hits": [raw_hit]})
        with TestClient(app) as client:
            self._login(client)
            handle = client.post("/api/search", json={"query": "sanitation"}).json()["hits"][0]["id"]

            adapter.search_process.request = AsyncMock(side_effect=DigUpTimeout("timed out"))
            self.assertEqual(client.get(f"/api/media/{handle}/similar").status_code, 504)

            adapter.search_process.request = AsyncMock(side_effect=DigUpUnavailable("down"))
            self.assertEqual(client.get(f"/api/media/{handle}/similar").status_code, 503)


if __name__ == "__main__":
    unittest.main()
