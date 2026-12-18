from __future__ import annotations

import os
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.auth.database import connect as auth_connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.catalog.db import connect as catalog_connect, init_db
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.main import create_app


class CatalogApiPhaseBTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.auth_db = self.tmp / "auth.sqlite"
        self.catalog_db = self.tmp / "catalog.sqlite"
        migrate(self.auth_db)

        self.settings = replace(
            Settings.from_env(),
            environment="development",
            public_origin="https://testserver",
            allowed_origins=("https://testserver",),
        )
        self.engine_settings = EngineSettings(
            executable=self.tmp / "digup",
            index_dir=self.tmp / "index",
            model_dir=self.tmp / "models",
            roots=(),
        )
        self.fake_digup = MagicMock()
        self.fake_digup.settings = self.engine_settings
        self.fake_digup.index_job = MagicMock()
        self.fake_digup.index_job.after_sync = None
        self.fake_digup.close = AsyncMock()

        self.app = create_app(
            settings=self.settings,
            db_path=str(self.auth_db),
            engine_settings=self.engine_settings,
            digup=self.fake_digup,
            settings_path=str(self.tmp / "settings.json"),
        )
        with closing(auth_connect(self.auth_db)) as conn:
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('admin-1', 'admin@iihs.ac.in', 'Archive Admin', 'ADMIN', 'ACTIVE', 'now', 'now')"
            )
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-1', 'emp1@iihs.ac.in', 'Staff One', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-2', 'emp2@iihs.ac.in', 'Staff Two', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.admin_cookie = create_session(conn, "admin-1", self.settings)
            self.emp1_cookie = create_session(conn, "emp-1", self.settings)
            self.emp2_cookie = create_session(conn, "emp-2", self.settings)

        self._seed_catalog()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _seed_catalog(self) -> None:
        init_db(self.catalog_db)
        with closing(catalog_connect(self.catalog_db)) as conn:
            conn.execute(
                """
                INSERT INTO drives(
                    id, sheet_name, display_name, category, capacity_gb, utilised_gb, available_gb,
                    utilisation_pct, health, format, moved_to_nas, nas_link, freefilesync_done,
                    updated_by, updated_date, drive_footage, comments, anomalies_json, updated_at
                ) VALUES
                    (1, 'ML1', 'ML1 Primary', 'Media Lab', 4000, 2500, 1500, 62.5, 'Good', 'exFAT', 'Yes',
                     'nas://ml1', 'Done', 'Asha', '2025-08-15', 'TESF & Urban Lens masters', 'Primary vault', '[]', '2025-08-15T10:00:00+00:00'),
                    (2, 'ML2', 'ML2 Field', 'Media Lab', 4000, 1800, 2200, 45.0, 'OK', 'exFAT', 'No',
                     '', 'Pending', 'Ravi', '2025-08-18', 'TESF rural interviews', 'Field backup drive', '[]', '2025-08-18T10:00:00+00:00'),
                    (3, 'C1', 'C1 Campus', 'Campus', 2000, 1600, 400, 80.0, 'Critical', 'NTFS', 'No',
                     '', 'No', 'Meera', '2025-08-20', 'Kengeri aerial drone shoots', 'Replace enclosure soon', '[]', '2025-08-20T10:00:00+00:00')
                """
            )
            conn.execute(
                """
                INSERT INTO drive_folders(
                    id, drive_id, folder_name, size_pre_gb, size_post_gb, effective_size_gb,
                    cleanup_status, nas_ingest_status, updated_by, notes,
                    project_slug, project_name, parsed_year, parsed_city, updated_at
                ) VALUES
                    (10, 1, '191120_TESF_Bangalore_Workshop', 800, 750, 750.0, 'Cleaned', 'Ingested', 'Asha', 'Keynote panels',
                     'tesf', 'TESF', 2019, 'Bengaluru', '2025-08-15T10:00:00+00:00'),
                    (11, 2, '2022_TESF_Pune_Schools', 500, 450, 450.0, 'Pending', 'Queued', 'Ravi', 'Classroom interviews',
                     'tesf', 'TESF', 2022, 'Pune', '2025-08-18T10:00:00+00:00'),
                    (12, 1, '250825_UrbanLens_Jaipur', 600, 600, 600.0, 'Verified', 'Complete', 'Asha', 'Festival screening reel',
                     'urban-lens', 'Urban Lens', 2025, 'Jaipur', '2025-08-15T10:00:00+00:00'),
                    (13, 3, '0908XX_Kengeri_Campus_Masterplan', 1200, 1200, 1200.0, 'Cleaned', 'Pending', 'Meera', 'Drone panorama',
                     'campus-kengeri', 'Campus & Kengeri', 2009, 'Kengeri', '2025-08-20T10:00:00+00:00'),
                    (14, 2, 'Unlabeled_Archive_Dump', 100, 100, 100.0, 'Blocked', 'Not Started', 'Ravi', 'Needs triage',
                     'other', 'Other', NULL, NULL, '2025-08-18T10:00:00+00:00')
                """
            )
            conn.commit()

    def _client_for(self, cookie: str) -> tuple[TestClient, dict[str, str]]:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, cookie)
        csrf = client.get("/auth/session").headers["x-csrf-token"]
        return client, {"origin": "https://testserver", "x-csrf-token": csrf}

    def test_requires_authentication(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            for path in (
                "/api/catalog/projects",
                "/api/catalog/projects/tesf",
                "/api/catalog/offline-search?q=tesf",
                "/api/catalog/saved-filters",
            ):
                self.assertEqual(client.get(path).status_code, 401, path)
            self.assertEqual(
                client.post("/api/catalog/saved-filters", json={"name": "Preset"}).status_code,
                401,
            )
            self.assertEqual(client.delete("/api/catalog/saved-filters/1").status_code, 401)

    def test_feature_flag_disabled_returns_404(self) -> None:
        with patch.dict(os.environ, {"IIHS_CATALOG_ENABLED": "false"}, clear=False):
            client, headers = self._client_for(self.emp1_cookie)
            with client:
                for path in (
                    "/api/catalog/projects",
                    "/api/catalog/projects/tesf",
                    "/api/catalog/offline-search?q=tesf",
                    "/api/catalog/saved-filters",
                ):
                    res = client.get(path)
                    self.assertEqual(res.status_code, 404, path)
                    self.assertEqual(res.json()["detail"], "Archive catalog is disabled")

                res_post = client.post(
                    "/api/catalog/saved-filters",
                    headers=headers,
                    json={"name": "Disabled test"},
                )
                self.assertEqual(res_post.status_code, 404)

                res_del = client.delete("/api/catalog/saved-filters/1", headers=headers)
                self.assertEqual(res_del.status_code, 404)

    def test_projects_atlas_list_and_detail(self) -> None:
        client, _ = self._client_for(self.emp1_cookie)
        with client:
            res = client.get("/api/catalog/projects")
            self.assertEqual(res.status_code, 200, res.text)
            self.assertNotIn(str(self.tmp), res.text)
            projects = res.json()["projects"]

            # Ordered by total_gb DESC, name ASC:
            # campus-kengeri (1200.0, 'Campus & Kengeri') vs tesf (1200.0, 'TESF') -> Campus & Kengeri first!
            # then urban-lens (600.0), then other (100.0)
            self.assertEqual(
                [p["slug"] for p in projects],
                ["campus-kengeri", "tesf", "urban-lens", "other"],
            )

            tesf = next(p for p in projects if p["slug"] == "tesf")
            self.assertEqual(tesf["name"], "TESF")
            self.assertEqual(tesf["drive_count"], 2)
            self.assertEqual(tesf["folder_count"], 2)
            self.assertEqual(tesf["total_gb"], 1200.0)
            self.assertEqual(tesf["nas_ingested_folders"], 1)
            self.assertEqual(tesf["cleanup_complete_folders"], 1)
            self.assertEqual(tesf["years"], ["2019", "2022"])
            self.assertEqual(tesf["cities"], ["Bengaluru", "Pune"])
            self.assertEqual(tesf["drive_names"], ["ML1 Primary", "ML2 Field"])

            # Detail endpoint 200
            detail_res = client.get("/api/catalog/projects/tesf")
            self.assertEqual(detail_res.status_code, 200, detail_res.text)
            detail = detail_res.json()
            self.assertEqual(detail["project"], tesf)
            self.assertEqual([d["sheet_name"] for d in detail["drives"]], ["ML1", "ML2"])
            self.assertEqual(len(detail["folders"]), 2)
            first_folder = detail["folders"][0]
            self.assertEqual(first_folder["folder_name"], "191120_TESF_Bangalore_Workshop")
            self.assertEqual(first_folder["drive_sheet_name"], "ML1")
            self.assertEqual(first_folder["drive_display_name"], "ML1 Primary")
            self.assertEqual(first_folder["drive_health"], "Good")
            self.assertEqual(first_folder["moved_to_nas"], "Yes")

            # Unknown slug -> 404
            missing = client.get("/api/catalog/projects/does-not-exist")
            self.assertEqual(missing.status_code, 404)

    def test_offline_search_tokens_filters_and_limit_bounds(self) -> None:
        client, _ = self._client_for(self.emp1_cookie)
        with client:
            # Multi-token match spanning project_name + notes + drive_footage/comments
            res = client.get("/api/catalog/offline-search", params={"q": "tesf keynote vault"})
            self.assertEqual(res.status_code, 200, res.text)
            body = res.json()
            self.assertEqual(body["query"], "tesf keynote vault")
            self.assertEqual(body["total"], 1)
            self.assertEqual(len(body["matches"]), 1)
            match = body["matches"][0]
            self.assertEqual(match["folder_id"], 10)
            self.assertEqual(match["drive_id"], 1)
            self.assertEqual(match["sheet_name"], "ML1")
            self.assertEqual(match["drive_display_name"], "ML1 Primary")
            self.assertEqual(match["drive_health"], "Good")
            self.assertEqual(match["moved_to_nas"], "Yes")
            self.assertEqual(match["effective_size_gb"], 750.0)
            self.assertEqual(match["parsed_year"], "2019")
            self.assertEqual(match["parsed_city"], "Bengaluru")
            self.assertEqual(match["updated_by"], "Asha")
            self.assertEqual(match["notes"], "Keynote panels")

            # Match by sheet_name + comments + parsed_city
            res_c1 = client.get("/api/catalog/offline-search", params={"q": "c1 enclosure kengeri"})
            self.assertEqual(res_c1.status_code, 200)
            self.assertEqual([m["folder_id"] for m in res_c1.json()["matches"]], [13])

            # Non-matching second token eliminates match
            res_none = client.get("/api/catalog/offline-search", params={"q": "tesf nonexistenttoken"})
            self.assertEqual(res_none.status_code, 200)
            self.assertEqual(res_none.json()["total"], 0)
            self.assertEqual(res_none.json()["matches"], [])

            # Filter by project, city, year
            res_proj = client.get("/api/catalog/offline-search", params={"project": "tesf"})
            self.assertEqual(res_proj.status_code, 200)
            self.assertEqual(res_proj.json()["total"], 2)

            res_city = client.get(
                "/api/catalog/offline-search",
                params={"project": "TESF", "city": "pune", "year": "2022"},
            )
            self.assertEqual(res_city.status_code, 200)
            self.assertEqual([m["folder_id"] for m in res_city.json()["matches"]], [11])

            # Nullable parsed_year returned as None
            res_null = client.get("/api/catalog/offline-search", params={"q": "triage"})
            self.assertEqual(res_null.status_code, 200)
            self.assertEqual(len(res_null.json()["matches"]), 1)
            self.assertIsNone(res_null.json()["matches"][0]["parsed_year"])
            self.assertIsNone(res_null.json()["matches"][0]["parsed_city"])

            # Limit slices matches while total reflects full count
            res_lim = client.get("/api/catalog/offline-search", params={"limit": 2})
            self.assertEqual(res_lim.status_code, 200)
            self.assertEqual(res_lim.json()["total"], 5)
            self.assertEqual(len(res_lim.json()["matches"]), 2)

            # Limit bounds validation
            self.assertEqual(client.get("/api/catalog/offline-search", params={"limit": 0}).status_code, 422)
            self.assertEqual(client.get("/api/catalog/offline-search", params={"limit": 51}).status_code, 422)

    def test_saved_filters_crud_csrf_idor_limit_rate_limit_and_audit(self) -> None:
        emp1_client, emp1_headers = self._client_for(self.emp1_cookie)
        emp2_client, emp2_headers = self._client_for(self.emp2_cookie)

        with emp1_client, emp2_client:
            # Missing CSRF on POST -> 403
            no_csrf = emp1_client.post(
                "/api/catalog/saved-filters",
                json={"name": "No CSRF"},
            )
            self.assertEqual(no_csrf.status_code, 403)

            # Validation errors -> 422
            self.assertEqual(
                emp1_client.post("/api/catalog/saved-filters", headers=emp1_headers, json={"name": "   "}).status_code,
                422,
            )
            self.assertEqual(
                emp1_client.post(
                    "/api/catalog/saved-filters",
                    headers=emp1_headers,
                    json={"name": "A" * 81},
                ).status_code,
                422,
            )
            self.assertEqual(
                emp1_client.post(
                    "/api/catalog/saved-filters",
                    headers=emp1_headers,
                    json={"name": "Too many people", "people_ids": [f"p{i}" for i in range(26)]},
                ).status_code,
                422,
            )

            # Create preset -> 201
            create_res = emp1_client.post(
                "/api/catalog/saved-filters",
                headers=emp1_headers,
                json={
                    "name": "TESF Bengaluru Videos",
                    "query": "keynote",
                    "kind": "video",
                    "people_ids": ["person-1", "person-2"],
                    "project_slug": "tesf",
                    "year": "2019",
                    "city": "Bengaluru",
                },
            )
            self.assertEqual(create_res.status_code, 201, create_res.text)
            created = create_res.json()["filter"]
            self.assertEqual(created["name"], "TESF Bengaluru Videos")
            self.assertEqual(created["query"], "keynote")
            self.assertEqual(created["kind"], "video")
            self.assertEqual(created["people_ids"], ["person-1", "person-2"])
            self.assertEqual(created["project_slug"], "tesf")
            self.assertEqual(created["year"], "2019")
            self.assertEqual(created["city"], "Bengaluru")
            self.assertTrue(created["created_at"])
            filter_id = created["id"]

            # Owner sees their preset
            list1 = emp1_client.get("/api/catalog/saved-filters")
            self.assertEqual(list1.status_code, 200)
            self.assertEqual([f["id"] for f in list1.json()["filters"]], [filter_id])

            # Cross-user isolation: emp2 sees empty list and gets 404 attempting to delete emp1's preset
            list2 = emp2_client.get("/api/catalog/saved-filters")
            self.assertEqual(list2.status_code, 200)
            self.assertEqual(list2.json()["filters"], [])

            idor_del = emp2_client.delete(f"/api/catalog/saved-filters/{filter_id}", headers=emp2_headers)
            self.assertEqual(idor_del.status_code, 404)

            # Missing CSRF on DELETE -> 403
            no_csrf_del = emp1_client.delete(f"/api/catalog/saved-filters/{filter_id}")
            self.assertEqual(no_csrf_del.status_code, 403)

            # Rate limit -> 429
            with patch("app.catalog.routes.check_rate_limit", return_value=False):
                rl_post = emp1_client.post(
                    "/api/catalog/saved-filters",
                    headers=emp1_headers,
                    json={"name": "Rate limited"},
                )
                self.assertEqual(rl_post.status_code, 429)
                rl_del = emp1_client.delete(
                    f"/api/catalog/saved-filters/{filter_id}",
                    headers=emp1_headers,
                )
                self.assertEqual(rl_del.status_code, 429)

            # Owner deletes preset -> 200
            del_res = emp1_client.delete(f"/api/catalog/saved-filters/{filter_id}", headers=emp1_headers)
            self.assertEqual(del_res.status_code, 200, del_res.text)
            self.assertEqual(del_res.json(), {"deleted": True, "id": filter_id})

            # Deleting again -> 404
            self.assertEqual(
                emp1_client.delete(f"/api/catalog/saved-filters/{filter_id}", headers=emp1_headers).status_code,
                404,
            )

            # Verify catalog_audit rows
            with closing(catalog_connect(self.catalog_db)) as cconn:
                audit_rows = cconn.execute(
                    "SELECT actor_user_id, action, target_type, target_id FROM catalog_audit ORDER BY id ASC"
                ).fetchall()
            self.assertEqual(
                [(r["actor_user_id"], r["action"], r["target_type"], r["target_id"]) for r in audit_rows],
                [
                    ("emp-1", "catalog.saved_filter.created", "saved_filter", str(filter_id)),
                    ("emp-1", "catalog.saved_filter.deleted", "saved_filter", str(filter_id)),
                ],
            )

    def test_saved_filters_50_preset_per_user_limit(self) -> None:
        emp1_client, emp1_headers = self._client_for(self.emp1_cookie)
        emp2_client, emp2_headers = self._client_for(self.emp2_cookie)

        with emp1_client, emp2_client:
            # Bypass rate limit so we can create 50 presets in a single test run
            with patch("app.catalog.routes.check_rate_limit", return_value=True):
                for i in range(50):
                    res = emp1_client.post(
                        "/api/catalog/saved-filters",
                        headers=emp1_headers,
                        json={"name": f"Preset {i + 1}"},
                    )
                    self.assertEqual(res.status_code, 201, f"Failed at {i + 1}: {res.text}")

                # 51st fails with HTTP 400
                overflow = emp1_client.post(
                    "/api/catalog/saved-filters",
                    headers=emp1_headers,
                    json={"name": "Preset 51"},
                )
                self.assertEqual(overflow.status_code, 400)

                # Another user is unaffected by emp1's 50-preset cap
                emp2_res = emp2_client.post(
                    "/api/catalog/saved-filters",
                    headers=emp2_headers,
                    json={"name": "Emp2 Preset 1"},
                )
                self.assertEqual(emp2_res.status_code, 201)


if __name__ == "__main__":
    unittest.main()
