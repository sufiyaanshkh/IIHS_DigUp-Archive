from __future__ import annotations

import csv
import io
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.auth.database import connect as auth_connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.catalog.classifier import (
    _PROJECT_RULES,
    classify_folder,
    extract_month,
    extract_year,
)
from app.catalog.db import connect as catalog_connect, init_db
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.main import create_app
from tests.test_catalog_phase_a import _build_xlsx


def _multipart_upload(filename: str, payload: bytes) -> tuple[bytes, dict[str, str]]:
    boundary = "----IIHSTestBoundaryEquip123"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n"
    ).encode("utf-8") + payload + f"\r\n--{boundary}--\r\n".encode("utf-8")
    return body, {"Content-Type": f"multipart/form-data; boundary={boundary}"}


def _sample_equipment_workbook() -> bytes:
    ml_bangalore = [
        [
            "Item Name",
            "Usage",
            "Qty",
            "Serial Number",
            "Warranty",
            "Status",
            "Issue",
            "Physical Location",
            "Last Verified",
            "Assigned To",
            "Verified By",
            "PO Number",
            "Invoice Number",
            "Comments",
        ],
        ["Cameras"],
        [
            "Sony A7S III",
            "High",
            1,
            "SN-CAM-001",
            "2026-03-01",
            "Good",
            "",
            "ML Cabinet A1",
            "230906",
            "Asha",
            "Ravi",
            "PO-101",
            "INV-201",
            "=SUM(A1:A2)",
        ],
        [
            "Canon C200",
            "Medium",
            1,
            "SN-CAM-002",
            "",
            "Needs repair",
            "ND filter jammed",
            "ML Cabinet A2",
            datetime.now(timezone.utc).date().isoformat(),
            "Meera",
            "Asha",
            "",
            "",
            "Send to service center",
        ],
        ["Hard drives"],
        [
            "Lacie 28 (4TB)",
            "High",
            1,
            "LAC-28-SN",
            "",
            "Working",
            "",
            "ML Vault Shelf 2",
            "2024-01-15",
            "Archive Team",
            "Asha",
            "",
            "",
            "",
        ],
        [
            "SCMOOC-1",
            "Low",
            1,
            "SCM-01-SN",
            "",
            "Good",
            "",
            "ML Vault Shelf 3",
            "2024-02-10",
            "Archive Team",
            "Asha",
            "",
            "",
            "",
        ],
        ["SSD"],
        [
            "Samsung T7 2TB",
            "High",
            1,
            "SSD-001",
            "",
            "Good",
            "",
            "ML Locker B4",
            "2024-03-01",
            "Ravi",
            "Asha",
            "",
            "",
            "Linked to SSD allocation",
        ],
        ["Collaborators"],
        ["Slum Jagattu"],
        [
            "Zoom H5 Recorder",
            "Medium",
            1,
            "ZH5-99",
            "",
            "Missing",
            "Not returned after shoot",
            "Field",
            "",
            "External Crew",
            "",
            "",
            "",
            "",
        ],
    ]

    campus_sheet = [
        ["Item Name", "Qty", "Serial Number", "Status", "Location", "Last Verified"],
        ["Hard drives"],
        ["C8 Campus HDD", 1, "C8-SN-08", "Good", "Kengeri Media Room", "230815"],
    ]

    dead_sheet = [
        ["Item Name", "Qty", "Serial Number", "Status", "Comments"],
        ["Old MacBook Pro 2015", 1, "MBP-DEAD-1", "Discarded", "Swollen battery"],
    ]

    delhi_sheet = [
        ["Item Name", "Qty", "Serial Number", "Status", "Location"],
        ["Wireless Microphones"],
        ["Rode Wireless Go II", 2, "RODE-DL-1", "Working", "Delhi Office Rack 1"],
    ]

    chennai_sheet = [
        ["Item Name", "Qty", "Serial Number", "Status", "Location"],
        ["Tripods"],
        ["Manfrotto 504X", 1, "MAN-CH-1", "Good", "Chennai Store"],
    ]

    ufp_sheet = [
        ["Item Name", "Qty", "Serial Number", "Status", "Location"],
        ["Cards"],
        ["SanDisk Extreme 128GB", 4, "SD-UFP-1", "Good", "UFP Studio"],
    ]

    workstations_sheet = [
        ["Item Name", "Qty", "Serial Number", "Status", "Location"],
        ["Macs and laptops"],
        ["iMac Pro Edit Bay 1", 1, "IMAC-WS-1", "Working", "ML Edit Suite 1"],
    ]

    skipped_wishlist = [["Item", "Estimated Cost"], ["RED Komodo", 500000]]
    skipped_purchase = [["PO", "Vendor"], ["PO-999", "ABC"]]
    skipped_asset_id = [["Asset ID", "Prefix"], ["IIHS-ML", "ML"]]

    return _build_xlsx(
        [
            ("ML Equipment | Bangalore List", ml_bangalore),
            ("Campus Equipment List", campus_sheet),
            ("Dead | Discarded Assets", dead_sheet),
            ("ML Equipment | Delhi | List", delhi_sheet),
            ("ML Equipment | Chennai | List", chennai_sheet),
            ("UFP Equipment", ufp_sheet),
            ("201210_Workstations at ML", workstations_sheet),
            ("Wishlist 2018", skipped_wishlist),
            ("Purchase 2022", skipped_purchase),
            ("Asset ID", skipped_asset_id),
        ]
    )


class ClassifierExpandedTests(unittest.TestCase):
    def test_project_rules_expanded_to_35_plus_and_match_new_slugs(self) -> None:
        self.assertGreaterEqual(len(_PROJECT_RULES), 35)
        cases = [
            ("2023_ASSURE_Green_Schools_Workshop", "assure"),
            ("2021_KNOW_Uganda_Interviews", "know"),
            ("2024_CDRI_GLOF_Sikkim_Field", "cdri-glof"),
            ("2020_RwD_DRLA_Kerala_Floods", "rwd-drla"),
            ("2018_CARIAA_CRDP_Adaptation", "cariaa-crdp"),
            ("2022_IPCC_AR6_SUP_Briefing", "sup-ipcc"),
            ("2023_PublicTexts@IIHS_Launch", "publics-publictexts"),
            ("2021_IIHS_Screens_Cinemascope", "iihs-screens-dwf"),
            ("2022_LTUEO_Biodiversity_Survey", "ltueo-biodiversity"),
            ("2021_Clean_Chikkaballapura_SWM", "clean-chikkaballapura"),
            ("2023_Dravya_Water_Film", "dravya"),
            ("2023_GCEW_UN-Habitat_Dialogue", "gcew-un"),
            ("2019_RMKU_UPHSSP_Lucknow", "rmku-uphssp"),
            ("2022_JBF_Childcare_Bengaluru", "jbf-childcare"),
            ("2020_Ford_Foundation_Lakes", "ford-lakes"),
            ("2023_GIZ_Swissnex_Summit", "giz-swissnex"),
            ("2021_IRGs_Symposium", "irgs"),
            ("2024_BUP_MUP_Deemed_University", "bup-mup-du"),
            ("2022_TASEP_TOD_GIS_Mapping", "tasep-tod-gis"),
            ("2020_CDF_AMRUT_Training", "cdf-amrut"),
            ("2021_Hixon_Webinars_Series", "hixon-webinars"),
            # Existing canonical slugs remain intact
            ("191120_TESF_Bangalore_Workshop", "tesf"),
            ("250825_UrbanLens_Jaipur", "urban-lens"),
            ("0908XX_Kengeri_Campus_Masterplan", "campus-kengeri"),
            ("2024_Board_Meeting_Notes", "board-institutional"),
            ("2023_Media_Lab_Showreel", "media-lab-films"),
        ]
        for folder_name, expected_slug in cases:
            result = classify_folder(folder_name)
            self.assertEqual(result["project_slug"], expected_slug, folder_name)

    def test_extract_year_and_month_new_formats(self) -> None:
        self.assertEqual(extract_year("10XXXX_Interviews"), 2010)
        self.assertIsNone(extract_month("10XXXX_Interviews"))

        self.assertEqual(extract_year("2201_EB Coffee Table Book"), 2022)
        self.assertEqual(extract_month("2201_EB Coffee Table Book"), 1)

        self.assertEqual(extract_year("2022_06_05 Graduation day"), 2022)
        self.assertEqual(extract_month("2022_06_05 Graduation day"), 6)

        self.assertEqual(extract_year("250813-250814 Board Meet"), 2025)
        self.assertEqual(extract_month("250813-250814 Board Meet"), 8)

        self.assertEqual(extract_year("UFP 2016-17"), 2016)
        self.assertIsNone(extract_month("UFP 2016-17"))

        self.assertEqual(extract_year("2024-27 Strategic Plan"), 2024)
        self.assertIsNone(extract_month("2024-27 Strategic Plan"))

        # Explicit 4-digit year 2012 must not be misread as YYMM 2020-12
        self.assertEqual(extract_year("2012_TESF_Workshop"), 2012)
        self.assertIsNone(extract_month("2012_TESF_Workshop"))

        # Month names
        self.assertEqual(extract_year("Feb 2014 Seminar"), 2014)
        self.assertEqual(extract_month("Feb 2014 Seminar"), 2)
        self.assertEqual(extract_year("September 2023 Workshop"), 2023)
        self.assertEqual(extract_month("September 2023 Workshop"), 9)
        self.assertEqual(extract_year("August 2021 Field Visit"), 2021)
        self.assertEqual(extract_month("August 2021 Field Visit"), 8)

        classified = classify_folder("2022_06_05_ASSURE_Bengaluru")
        self.assertEqual(classified["project_slug"], "assure")
        self.assertEqual(classified["parsed_year"], 2022)
        self.assertEqual(classified["parsed_month"], 6)
        self.assertEqual(classified["parsed_city"], "Bengaluru")


class CatalogEquipmentAndTimelineApiTests(unittest.TestCase):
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
                "VALUES('admin-1', 'admin@iihs.ac.in', 'Admin User', 'ADMIN', 'ACTIVE', 'now', 'now')"
            )
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-1', 'emp@iihs.ac.in', 'Employee User', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.admin_cookie = create_session(conn, "admin-1", self.settings)
            self.emp_cookie = create_session(conn, "emp-1", self.settings)

        self._seed_storage_catalog()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _seed_storage_catalog(self) -> None:
        init_db(self.catalog_db)
        with closing(catalog_connect(self.catalog_db)) as conn:
            conn.execute(
                """
                INSERT INTO drives(
                    id, sheet_name, display_name, category, capacity_gb, utilised_gb, available_gb,
                    utilisation_pct, health, format, moved_to_nas, nas_link, freefilesync_done,
                    updated_by, updated_date, drive_footage, comments, anomalies_json, updated_at
                ) VALUES
                    (1, 'Lacie 28', 'Lacie 28', 'Media Lab', 4000, 2000, 2000, 50.0, 'Good', 'exFAT', 'No',
                     '', 'Pending', 'Asha', '2025-01-10', 'Mixed projects', '', '[]', '2025-01-10T00:00:00+00:00'),
                    (2, 'C8', 'C8', 'Campus', 2000, 1200, 800, 60.0, 'Good', 'exFAT', 'No',
                     '', 'Done', 'Ravi', '2025-01-12', 'Campus footage', '', '[]', '2025-01-12T00:00:00+00:00'),
                    (3, 'SCMOOC-1', 'SCMOOC-1', 'Media Lab', 4000, 1000, 3000, 25.0, 'Good', 'exFAT', 'Yes',
                     'nas://scmooc1', 'Done', 'Asha', '2025-01-15', 'SCMOOC', '', '[]', '2025-01-15T00:00:00+00:00')
                """
            )
            conn.execute(
                """
                INSERT INTO drive_folders(
                    id, drive_id, folder_name, size_pre_gb, size_post_gb, effective_size_gb,
                    cleanup_status, nas_ingest_status, updated_by, notes,
                    project_slug, project_name, parsed_year, parsed_month, parsed_city, updated_at
                ) VALUES
                    (101, 1, '2201_EB Coffee Table Book', 120, 120, 120.0, 'Pending', 'Pending', 'Asha', '',
                     'other', 'Other', NULL, NULL, NULL, '2025-01-10T00:00:00+00:00'),
                    (102, 1, '2022_06_05_ASSURE_Graduation_Bengaluru', 300, 300, 300.0, 'Cleaned', 'Ingested', 'Asha', '',
                     'other', 'Other', 2022, NULL, NULL, '2025-01-10T00:00:00+00:00'),
                    (103, 1, '2022_Dravya_Undated_Month', 80, 80, 80.0, 'Pending', 'Pending', 'Asha', '',
                     'other', 'Other', 2022, NULL, NULL, '2025-01-10T00:00:00+00:00'),
                    (104, 2, '10XXXX_Interviews_CDRI_Sikkim', 50, 50, 50.0, 'Pending', 'Pending', 'Ravi', '',
                     'other', 'Other', NULL, NULL, NULL, '2025-01-12T00:00:00+00:00')
                """
            )
            conn.execute(
                """
                INSERT INTO ssd_allocations(
                    id, item_id, item_name, size_label, assigned_to, status,
                    backup_on_hdd, notes, available_storage, updated_at
                ) VALUES
                    (10, 'SSD-001', 'Samsung T7', '2TB', 'Ravi', 'In Use', 'Lacie 28', '', '800GB', '2025-01-10T00:00:00+00:00')
                """
            )
            conn.commit()

    def _client_for(self, cookie: str) -> TestClient:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, cookie)
        return client

    def _csrf_headers(self, client: TestClient) -> dict[str, str]:
        res = client.get("/auth/session")
        self.assertEqual(res.status_code, 200)
        return {
            "x-csrf-token": res.headers["x-csrf-token"],
            "origin": "https://testserver",
        }

    def test_safe_migration_adds_parsed_month_to_legacy_db(self) -> None:
        legacy_db = self.tmp / "legacy_catalog.sqlite"
        with closing(sqlite3.connect(legacy_db)) as conn:
            conn.execute(
                """
                CREATE TABLE drive_folders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    drive_id INTEGER NOT NULL,
                    folder_name TEXT NOT NULL,
                    project_slug TEXT NOT NULL DEFAULT 'other',
                    project_name TEXT NOT NULL DEFAULT 'Other',
                    parsed_year INTEGER,
                    parsed_city TEXT,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                "INSERT INTO drive_folders(drive_id, folder_name, parsed_year, updated_at) "
                "VALUES (1, '2201_Legacy', 2022, 'now')"
            )
            conn.commit()

        init_db(legacy_db)
        with closing(sqlite3.connect(legacy_db)) as conn:
            cols = {row[1] for row in conn.execute("PRAGMA table_info(drive_folders)").fetchall()}
            self.assertIn("parsed_month", cols)
            count = conn.execute("SELECT COUNT(*) FROM drive_folders").fetchone()[0]
            self.assertEqual(count, 1)

    def test_reclassify_and_timeline_month_breakdown(self) -> None:
        with self._client_for(self.admin_cookie) as client:
            headers = self._csrf_headers(client)
            res = client.post("/api/catalog/reclassify", headers=headers)
            self.assertEqual(res.status_code, 200, res.text)
            body = res.json()
            self.assertEqual(body["total_folders"], 4)
            self.assertEqual(body["updated_count"], 4)
            self.assertGreaterEqual(body["project_count"], 3)

            tl_res = client.get("/api/catalog/timeline")
            self.assertEqual(tl_res.status_code, 200, tl_res.text)
            tl = tl_res.json()
            self.assertEqual([y["year"] for y in tl["years"]], ["2022", "2010"])

            y2022 = tl["years"][0]
            self.assertEqual(y2022["date_from"], "2022-01-01")
            self.assertEqual(y2022["date_to"], "2022-12-31")
            self.assertEqual(y2022["folder_count"], 3)
            self.assertEqual(y2022["total_gb"], 500.0)
            self.assertEqual(
                [(m["month"], m["label"], m["folder_count"], m["total_gb"]) for m in y2022["months"]],
                [
                    (1, "Jan", 1, 120.0),
                    (6, "Jun", 1, 300.0),
                    (None, "Undated", 1, 80.0),
                ],
            )
            self.assertEqual(y2022["months"][1]["date_from"], "2022-06-01")
            self.assertEqual(y2022["months"][1]["date_to"], "2022-06-30")

            y2010 = tl["years"][1]
            self.assertEqual(y2010["date_from"], "2010-01-01")
            self.assertEqual(y2010["date_to"], "2010-12-31")
            self.assertEqual(y2010["projects"], ["CDRI & GLOF Sikkim"])

    def test_equipment_import_linking_crud_verify_and_csv_export(self) -> None:
        workbook = _sample_equipment_workbook()
        body_bytes, mp_headers = _multipart_upload("IIHS_Equipment_Inventory.xlsx", workbook)

        with self._client_for(self.admin_cookie) as client:
            csrf_headers = self._csrf_headers(client)
            imp_res = client.post(
                "/api/catalog/import-equipment",
                content=body_bytes,
                headers={**csrf_headers, **mp_headers},
            )
            self.assertEqual(imp_res.status_code, 200, imp_res.text)
            imp = imp_res.json()["import"]
            self.assertEqual(imp["item_count"], 12)
            self.assertEqual(imp["dead_count"], 1)
            self.assertEqual(imp["linked_drives"], 3)  # Lacie 28, SCMOOC-1, C8
            self.assertEqual(imp["linked_ssds"], 1)  # SSD-001
            self.assertEqual(imp["skipped_sheets_count"], 3)

            # Verify overview & SSDs enrichment from equipment_items
            ov = client.get("/api/catalog/overview").json()
            lacie_drive = next(d for d in ov["drives"] if d["sheet_name"] == "Lacie 28")
            self.assertEqual(lacie_drive["equipment_location"], "ML Vault Shelf 2")
            self.assertEqual(lacie_drive["equipment_serial"], "LAC-28-SN")

            ssds = client.get("/api/catalog/ssds").json()["ssds"]
            self.assertEqual(ssds[0]["equipment_location"], "ML Locker B4")
            self.assertEqual(ssds[0]["equipment_serial"], "SSD-001")

            # List equipment (excludes dead by default)
            eq_res = client.get("/api/catalog/equipment")
            self.assertEqual(eq_res.status_code, 200, eq_res.text)
            eq = eq_res.json()
            self.assertEqual(len(eq["items"]), 11)
            self.assertEqual(eq["summary"]["total"], 12)
            self.assertEqual(eq["summary"]["dead"], 1)
            self.assertEqual(eq["summary"]["needs_servicing"], 1)
            self.assertEqual(eq["summary"]["missing"], 1)
            self.assertEqual(eq["summary"]["linked_storage"], 4)
            self.assertIn("Bangalore ML", eq["locations"])
            self.assertIn("Kengeri Campus", eq["locations"])
            self.assertIn("Delhi", eq["locations"])
            self.assertIn("Chennai", eq["locations"])
            self.assertIn("UFP", eq["locations"])
            self.assertIn("Workstations", eq["locations"])
            self.assertIn("Cameras", eq["categories"])
            self.assertIn("Slum Jagattu", eq["categories"])

            # Check YYMMDD normalization on Sony A7S III (230906 -> 2023-09-06)
            sony = next(i for i in eq["items"] if i["item_name"] == "Sony A7S III")
            self.assertEqual(sony["category"], "Cameras")
            self.assertEqual(sony["last_verified_date"], "2023-09-06")
            self.assertTrue(sony["is_stale_verification"])

            # include_dead=true brings in the dead asset
            eq_dead = client.get("/api/catalog/equipment", params={"include_dead": "true"}).json()
            self.assertEqual(len(eq_dead["items"]), 12)

            # Filter by location + stale_only
            stale_cam = client.get(
                "/api/catalog/equipment",
                params={"location": "Bangalore ML", "category": "Cameras", "stale_only": "true"},
            ).json()
            self.assertEqual([i["item_name"] for i in stale_cam["items"]], ["Sony A7S III"])

            # 1-click Verify Today
            ver_res = client.post(
                f"/api/catalog/equipment/{sony['id']}/verify",
                headers=csrf_headers,
            )
            self.assertEqual(ver_res.status_code, 200, ver_res.text)
            verified_item = ver_res.json()["item"]
            today_iso = datetime.now(timezone.utc).date().isoformat()
            self.assertEqual(verified_item["last_verified_date"], today_iso)
            self.assertEqual(verified_item["verified_by"], "admin@iihs.ac.in")
            self.assertFalse(verified_item["is_stale_verification"])

            # PATCH equipment item
            patch_res = client.patch(
                f"/api/catalog/equipment/{sony['id']}",
                json={
                    "status": "Needs Servicing",
                    "assigned_to": "Kiran",
                    "physical_location": "ML Studio B",
                    "issue": "Sensor cleaning",
                    "comments": "Scheduled next week",
                },
                headers=csrf_headers,
            )
            self.assertEqual(patch_res.status_code, 200, patch_res.text)
            patched = patch_res.json()["item"]
            self.assertEqual(patched["status"], "Needs Servicing")
            self.assertEqual(patched["assigned_to"], "Kiran")
            self.assertEqual(patched["physical_location"], "ML Studio B")

            # Export CSV with formula injection sanitization
            csv_res = client.get("/api/catalog/equipment/export.csv")
            self.assertEqual(csv_res.status_code, 200)
            self.assertEqual(csv_res.headers.get("cache-control"), "private, no-store")
            rows = list(csv.DictReader(io.StringIO(csv_res.text)))
            self.assertEqual(len(rows), 12)

            # Verify audit rows recorded in catalog_audit
            with closing(catalog_connect(self.catalog_db)) as conn:
                actions = {
                    r[0] for r in conn.execute("SELECT action FROM catalog_audit").fetchall()
                }
            self.assertTrue(
                {
                    "catalog.equipment.import",
                    "catalog.equipment.verified",
                    "catalog.equipment.updated",
                }.issubset(actions)
            )

    def test_csv_formula_injection_sanitized(self) -> None:
        workbook = _sample_equipment_workbook()
        body_bytes, mp_headers = _multipart_upload("equip.xlsx", workbook)
        with self._client_for(self.admin_cookie) as client:
            csrf_headers = self._csrf_headers(client)
            imp_res = client.post(
                "/api/catalog/import-equipment",
                content=body_bytes,
                headers={**csrf_headers, **mp_headers},
            )
            self.assertEqual(imp_res.status_code, 200)
            csv_res = client.get("/api/catalog/equipment/export.csv")
            rows = list(csv.DictReader(io.StringIO(csv_res.text)))
            sony_row = next(r for r in rows if r["item_name"] == "Sony A7S III")
            self.assertEqual(sony_row["comments"], "'=SUM(A1:A2)")

    def test_rbac_csrf_and_feature_flag_disabled(self) -> None:
        # Unauthenticated rejected
        with TestClient(self.app, base_url="https://testserver") as anon:
            self.assertEqual(anon.get("/api/catalog/equipment").status_code, 401)
            self.assertEqual(anon.post("/api/catalog/reclassify").status_code, 401)

        # EMPLOYEE cannot write (403)
        with self._client_for(self.emp_cookie) as emp:
            emp_csrf = self._csrf_headers(emp)
            self.assertEqual(emp.get("/api/catalog/equipment").status_code, 200)
            self.assertEqual(emp.post("/api/catalog/reclassify", headers=emp_csrf).status_code, 403)
            self.assertEqual(emp.post("/api/catalog/equipment/1/verify", headers=emp_csrf).status_code, 403)
            self.assertEqual(emp.patch("/api/catalog/equipment/1", json={"status": "Good"}, headers=emp_csrf).status_code, 403)

        # Admin without CSRF rejected (403)
        with self._client_for(self.admin_cookie) as admin:
            self.assertEqual(admin.post("/api/catalog/reclassify").status_code, 403)
            self.assertEqual(admin.post("/api/catalog/equipment/1/verify").status_code, 403)

        # Feature flag disabled returns 404
        with patch.dict(os.environ, {"IIHS_CATALOG_ENABLED": "false"}, clear=False):
            with self._client_for(self.admin_cookie) as admin:
                csrf_headers = self._csrf_headers(admin)
                self.assertEqual(admin.get("/api/catalog/equipment").status_code, 404)
                self.assertEqual(admin.get("/api/catalog/equipment/export.csv").status_code, 404)
                self.assertEqual(admin.post("/api/catalog/reclassify", headers=csrf_headers).status_code, 404)
                self.assertEqual(admin.post("/api/catalog/equipment/1/verify", headers=csrf_headers).status_code, 404)


if __name__ == "__main__":
    unittest.main()
