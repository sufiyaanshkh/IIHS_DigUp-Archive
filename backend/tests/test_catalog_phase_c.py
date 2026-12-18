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


class CatalogApiPhaseCTests(unittest.TestCase):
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
                "VALUES('emp-1', 'emp1@iihs.ac.in', 'Staff One', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.emp1_cookie = create_session(conn, "emp-1", self.settings)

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
                    (12, 1, '250825_UrbanLens_NewDelhi', 600, 600, 600.0, 'Verified', 'Complete', 'Asha', 'Festival screening reel',
                     'urban-lens', 'Urban Lens', 2025, 'New Delhi', '2025-08-15T10:00:00+00:00'),
                    (13, 3, '0908XX_Kengeri_Campus_Masterplan', 1200, 1200, 1200.0, 'Cleaned', 'Pending', 'Meera', 'Drone panorama',
                     'campus-kengeri', 'Campus & Kengeri', 2009, 'Kengeri', '2025-08-20T10:00:00+00:00'),
                    (14, 2, 'Unlabeled_Archive_Dump', 100, 100, 100.0, 'Blocked', 'Not Started', 'Ravi', 'Needs triage',
                     'other', 'Other', NULL, NULL, '2025-08-18T10:00:00+00:00'),
                    (15, 2, '2022_UrbanLens_Bengaluru_Cut', 450, 450, 450.0, 'Cleaned', 'Ingested', 'Ravi', 'Bengaluru screening',
                     'urban-lens', 'Urban Lens', 2022, 'Bengaluru', '2025-08-18T10:00:00+00:00'),
                    (16, 1, 'Undated_Pune_Field_Broll', 150, 150, 150.0, 'Pending', 'Pending', 'Asha', 'No date in folder',
                     'tesf', 'TESF', NULL, 'Pune', '2025-08-15T10:00:00+00:00'),
                    (17, 3, '2019_Campus_NoCity_Audio', 50, 50, 50.0, 'Pending', 'Pending', 'Meera', 'Studio VO',
                     'campus-kengeri', 'Campus & Kengeri', 2019, '', '2025-08-20T10:00:00+00:00')
                """
            )
            conn.commit()

    def _client_for(self, cookie: str) -> TestClient:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, cookie)
        return client

    def test_requires_authentication(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            for path in (
                "/api/catalog/timeline",
                "/api/catalog/places",
            ):
                self.assertEqual(client.get(path).status_code, 401, path)

    def test_feature_flag_disabled_returns_404(self) -> None:
        with patch.dict(os.environ, {"IIHS_CATALOG_ENABLED": "false"}, clear=False):
            with self._client_for(self.emp1_cookie) as client:
                for path in (
                    "/api/catalog/timeline",
                    "/api/catalog/places",
                ):
                    res = client.get(path)
                    self.assertEqual(res.status_code, 404, path)
                    self.assertEqual(res.json()["detail"], "Archive catalog is disabled")

    def test_timeline_descending_years_undated_bucket_and_filters(self) -> None:
        with self._client_for(self.emp1_cookie) as client:
            res = client.get("/api/catalog/timeline")
            self.assertEqual(res.status_code, 200, res.text)
            self.assertNotIn(str(self.tmp), res.text)

            body = res.json()
            self.assertEqual(body["total_folders"], 8)
            self.assertEqual(body["total_gb"], 3750.0)
            self.assertEqual(
                [bucket["year"] for bucket in body["years"]],
                ["2025", "2022", "2019", "2009", "Undated"],
            )

            bucket_2022 = next(b for b in body["years"] if b["year"] == "2022")
            self.assertEqual(bucket_2022["folder_count"], 2)
            self.assertEqual(bucket_2022["drive_count"], 1)
            self.assertEqual(bucket_2022["total_gb"], 900.0)
            self.assertEqual(bucket_2022["projects"], ["TESF", "Urban Lens"])
            self.assertEqual(bucket_2022["cities"], ["Bengaluru", "Pune"])

            bucket_undated = body["years"][-1]
            self.assertEqual(bucket_undated["year"], "Undated")
            self.assertEqual(bucket_undated["folder_count"], 2)
            self.assertEqual(bucket_undated["drive_count"], 2)
            self.assertEqual(bucket_undated["total_gb"], 250.0)
            self.assertEqual(bucket_undated["projects"], ["Other", "TESF"])
            self.assertEqual(bucket_undated["cities"], ["Pune"])

            # Verify exact folder shape on a representative folder
            folder_10 = next(
                f for b in body["years"] for f in b["folders"] if f["folder_id"] == 10
            )
            self.assertEqual(
                folder_10,
                {
                    "folder_id": 10,
                    "drive_id": 1,
                    "sheet_name": "ML1",
                    "drive_display_name": "ML1 Primary",
                    "drive_health": "Good",
                    "moved_to_nas": "Yes",
                    "folder_name": "191120_TESF_Bangalore_Workshop",
                    "effective_size_gb": 750.0,
                    "cleanup_status": "Cleaned",
                    "nas_ingest_status": "Ingested",
                    "project_slug": "tesf",
                    "project_name": "TESF",
                    "parsed_year": "2019",
                    "parsed_city": "Bengaluru",
                    "updated_by": "Asha",
                    "notes": "Keynote panels",
                },
            )

            # Filter by project slug (case-insensitive)
            res_proj = client.get("/api/catalog/timeline", params={"project": "TESF"})
            self.assertEqual(res_proj.status_code, 200)
            proj_body = res_proj.json()
            self.assertEqual(proj_body["total_folders"], 3)
            self.assertEqual(proj_body["total_gb"], 1350.0)
            self.assertEqual([b["year"] for b in proj_body["years"]], ["2022", "2019", "Undated"])

            # Filter by project display name -> no undated rows, so Undated bucket omitted
            res_ul = client.get("/api/catalog/timeline", params={"project": "urban lens"})
            self.assertEqual(res_ul.status_code, 200)
            self.assertEqual([b["year"] for b in res_ul.json()["years"]], ["2025", "2022"])

            # Filter by city (case-insensitive & slug form)
            res_city = client.get("/api/catalog/timeline", params={"city": "bengaluru"})
            self.assertEqual(res_city.status_code, 200)
            city_body = res_city.json()
            self.assertEqual(city_body["total_folders"], 2)
            self.assertEqual([b["year"] for b in city_body["years"]], ["2022", "2019"])

            res_slug_city = client.get("/api/catalog/timeline", params={"city": "new-delhi"})
            self.assertEqual(res_slug_city.status_code, 200)
            self.assertEqual(res_slug_city.json()["total_folders"], 1)
            self.assertEqual([b["year"] for b in res_slug_city.json()["years"]], ["2025"])

            # Combined project + city filter
            res_combo = client.get("/api/catalog/timeline", params={"project": "tesf", "city": "Pune"})
            self.assertEqual(res_combo.status_code, 200)
            self.assertEqual(res_combo.json()["total_folders"], 2)
            self.assertEqual([b["year"] for b in res_combo.json()["years"]], ["2022", "Undated"])

    def test_places_aggregation_ordering_unplaced_count_and_filters(self) -> None:
        with self._client_for(self.emp1_cookie) as client:
            res = client.get("/api/catalog/places")
            self.assertEqual(res.status_code, 200, res.text)
            self.assertNotIn(str(self.tmp), res.text)

            body = res.json()
            # 6 placed folders across 4 cities, 2 unplaced (folder 14 NULL city, folder 17 '' city)
            self.assertEqual(body["total_places"], 4)
            self.assertEqual(body["total_placed_folders"], 6)
            self.assertEqual(body["unplaced_folder_count"], 2)

            # Ordering: total_gb DESC, folder_count DESC, city ASC:
            # Bengaluru: 1200.0 GB, 2 folders (beats Kengeri 1200.0 GB, 1 folder via folder_count DESC)
            # Kengeri: 1200.0 GB, 1 folder
            # Pune: 600.0 GB, 2 folders (beats New Delhi 600.0 GB, 1 folder via folder_count DESC)
            # New Delhi: 600.0 GB, 1 folder
            self.assertEqual(
                [p["city"] for p in body["places"]],
                ["Bengaluru", "Kengeri", "Pune", "New Delhi"],
            )
            self.assertEqual(
                [p["slug"] for p in body["places"]],
                ["bengaluru", "kengeri", "pune", "new-delhi"],
            )

            bengaluru = body["places"][0]
            self.assertEqual(bengaluru["folder_count"], 2)
            self.assertEqual(bengaluru["drive_count"], 2)
            self.assertEqual(bengaluru["total_gb"], 1200.0)
            self.assertEqual(bengaluru["years"], ["2019", "2022"])
            self.assertEqual(bengaluru["projects"], ["TESF", "Urban Lens"])
            self.assertEqual([f["folder_id"] for f in bengaluru["folders"]], [10, 15])

            # Filter by project
            res_proj = client.get("/api/catalog/places", params={"project": "campus-kengeri"})
            self.assertEqual(res_proj.status_code, 200)
            proj_body = res_proj.json()
            self.assertEqual(proj_body["total_places"], 1)
            self.assertEqual(proj_body["total_placed_folders"], 1)
            self.assertEqual(proj_body["unplaced_folder_count"], 1)
            self.assertEqual(proj_body["places"][0]["city"], "Kengeri")

            # Filter by year
            res_year = client.get("/api/catalog/places", params={"year": "2019"})
            self.assertEqual(res_year.status_code, 200)
            year_body = res_year.json()
            self.assertEqual(year_body["total_places"], 1)
            self.assertEqual(year_body["total_placed_folders"], 1)
            self.assertEqual(year_body["unplaced_folder_count"], 1)
            self.assertEqual(year_body["places"][0]["city"], "Bengaluru")

            # Filter by project + year
            res_combo = client.get("/api/catalog/places", params={"project": "TESF", "year": "2022"})
            self.assertEqual(res_combo.status_code, 200)
            combo_body = res_combo.json()
            self.assertEqual(combo_body["total_places"], 1)
            self.assertEqual(combo_body["total_placed_folders"], 1)
            self.assertEqual(combo_body["unplaced_folder_count"], 0)
            self.assertEqual(combo_body["places"][0]["city"], "Pune")

            # Filter by year=Undated
            res_undated = client.get("/api/catalog/places", params={"year": "Undated"})
            self.assertEqual(res_undated.status_code, 200)
            undated_body = res_undated.json()
            self.assertEqual(undated_body["total_places"], 1)
            self.assertEqual(undated_body["total_placed_folders"], 1)
            self.assertEqual(undated_body["unplaced_folder_count"], 1)
            self.assertEqual(undated_body["places"][0]["city"], "Pune")


if __name__ == "__main__":
    unittest.main()
