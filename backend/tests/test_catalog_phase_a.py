from __future__ import annotations

import csv
import io
import os
import tempfile
import unittest
import zipfile
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch
from xml.sax.saxutils import escape

from fastapi.testclient import TestClient

from app.auth.database import connect as auth_connect, migrate
from app.auth.sessions import SESSION_COOKIE, create_session
from app.catalog.classifier import classify_folder
from app.catalog.db import connect as catalog_connect
from app.core.config import Settings
from app.core.engine_config import EngineSettings
from app.main import create_app


def _col_letter(index: int) -> str:
    result = ""
    n = index + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        result = chr(ord("A") + rem) + result
    return result


def _build_xlsx(sheets: list[tuple[str, list[list[object]]]]) -> bytes:
    """Build a valid OOXML .xlsx workbook in memory using Python stdlib only."""
    shared_strings: list[str] = []
    ss_index: dict[str, int] = {}

    def intern(text: str) -> int:
        if text not in ss_index:
            ss_index[text] = len(shared_strings)
            shared_strings.append(text)
        return ss_index[text]

    sheet_xmls: list[tuple[str, str]] = []
    for sheet_idx, (sheet_name, rows) in enumerate(sheets, start=1):
        row_parts: list[str] = []
        for r_num, row in enumerate(rows, start=1):
            cell_parts: list[str] = []
            for c_idx, val in enumerate(row):
                if val is None or val == "":
                    continue
                ref = f"{_col_letter(c_idx)}{r_num}"
                if isinstance(val, (int, float)):
                    cell_parts.append(f'<c r="{ref}"><v>{val}</v></c>')
                else:
                    sval = str(val)
                    if sval.startswith("#") and sval in ("#NAME?", "#DIV/0!", "#REF!", "#VALUE!", "#N/A"):
                        cell_parts.append(f'<c r="{ref}" t="e"><v>{escape(sval)}</v></c>')
                    else:
                        idx = intern(sval)
                        cell_parts.append(f'<c r="{ref}" t="s"><v>{idx}</v></c>')
            if cell_parts:
                row_parts.append(f'<row r="{r_num}">{"".join(cell_parts)}</row>')
        xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetData>{"".join(row_parts)}</sheetData>'
            "</worksheet>"
        )
        sheet_xmls.append((sheet_name, xml))

    workbook_sheets = "".join(
        f'<sheet name="{escape(name)}" sheetId="{idx}" r:id="rId{idx}"/>'
        for idx, (name, _) in enumerate(sheet_xmls, start=1)
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{workbook_sheets}</sheets>"
        "</workbook>"
    )
    rels_items = "".join(
        f'<Relationship Id="rId{idx}" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
        f'Target="worksheets/sheet{idx}.xml"/>'
        for idx in range(1, len(sheet_xmls) + 1)
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f"{rels_items}"
        "</Relationships>"
    )
    ss_items = "".join(f"<si><t>{escape(s)}</t></si>" for s in shared_strings)
    ss_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f"{ss_items}"
        "</sst>"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", rels_xml)
        zf.writestr("xl/sharedStrings.xml", ss_xml)
        for idx, (_, xml) in enumerate(sheet_xmls, start=1):
            zf.writestr(f"xl/worksheets/sheet{idx}.xml", xml)
    return buf.getvalue()


def _sample_workbook() -> bytes:
    overview_rows = [
        [
            "Drive Name",
            "Capacity (TB)",
            "Utilised (GB)",
            "Available (GB)",
            "Health",
            "Format",
            "Moved to NAS",
            "NAS Link",
            "FreeFileSync",
            "Updated By",
            "Updated Date",
            "Drive Footage",
            "Comments",
        ],
        [
            "ML1",
            4,
            2500,
            1500,
            "Good",
            "exFAT",
            "Yes",
            "nas://media/ml1",
            "Done",
            "Asha",
            "2025-08-15",
            "TESF & Urban Lens",
            "=SUM(A1:A2)",  # Formula-like string for CSV injection test
        ],
        [
            "C1",
            2,
            1960,
            40,
            "OK",
            "NTFS",
            "No",
            "",
            "Pending",
            "Ravi",
            "2025-08-20",
            "Kengeri Campus shoots",
            "Near full campus drive",
        ],
        [
            "ML_BAD",
            1,
            1200,
            -200,
            "Critical",
            "HFS+",
            "No",
            "",
            "No",
            "Meera",
            "2025-08-21",
            "Legacy archive",
            "#NAME?",
        ],
    ]

    ml1_rows = [
        ["Capacity (TB)", "Utilised (GB)", "Available (GB)", "Health", "Format", "Updated By", "Updated Date"],
        [4, 2500, 1500, "Good", "exFAT", "Asha", "2025-08-15"],
        [],
        ["Folder Name", "Size Pre (GB)", "Size Post (GB)", "Cleanup Status", "NAS Ingest Status", "Updated By", "Notes"],
        ["191120_TESF_Bangalore", 800, 750, "Cleaned", "Ingested", "Asha", "Primary interviews"],
        ["250825_UrbanLens_Jaipur", 600, None, "Pending", "Queued", "Asha", "Festival footage"],
    ]

    c1_rows = [
        ["Capacity (TB)", "Utilised (GB)", "Available (GB)", "Health", "Format", "Updated By", "Updated Date"],
        [2, 1960, 40, "OK", "NTFS", "Ravi", "2025-08-20"],
        [],
        ["Folder Name", "Size Pre (GB)", "Size Post (GB)", "Cleanup Status", "NAS Ingest Status", "Updated By", "Notes"],
        ["0908XX_Kengeri_Campus_Masterplan", 1200, 1180, "Cleaned", "Pending", "Ravi", "Aerials"],
    ]

    ml_bad_rows = [
        ["Capacity (TB)", "Utilised (GB)", "Available (GB)", "Health", "Format", "Updated By", "Updated Date"],
        [1, 1200, -200, "Critical", "HFS+", "Meera", "2025-08-21"],
        [],
        ["Folder Name", "Size Pre (GB)", "Size Post (GB)", "Cleanup Status", "NAS Ingest Status", "Updated By", "Notes"],
        ["2023_CLAPs_Kathmandu_Field", "#DIV/0!", None, "Blocked", "Not Started", "Meera", "Needs recovery"],
    ]

    ssd_rows = [
        ["Item ID", "Item Name", "Size", "Assigned To", "Status", "Backup on HDD", "Available Storage", "Notes"],
        ["SSD-01", "SanDisk Extreme Pro 2TB", "2 TB", "Asha", "IN USE", "Yes - ML1", "420 GB", "Field kit A"],
        ["SSD-02", "Samsung T7 1TB", "1 TB", "", "FREE", "No", "930 GB", "Ready for checkout"],
    ]

    return _build_xlsx(
        [
            ("Overview", overview_rows),
            ("ML1", ml1_rows),
            ("C1", c1_rows),
            ("ML_BAD", ml_bad_rows),
            ("SSD Allocation", ssd_rows),
        ]
    )


class CatalogClassifierTests(unittest.TestCase):
    def test_year_city_and_project_classification(self) -> None:
        r1 = classify_folder("191120_TESF_Bangalore_Workshop")
        self.assertEqual(r1["parsed_year"], 2019)
        self.assertEqual(r1["parsed_city"], "Bengaluru")
        self.assertEqual(r1["project_slug"], "tesf")
        self.assertEqual(r1["project_name"], "TESF")

        r2 = classify_folder("250825_UrbanLens_Jaipur")
        self.assertEqual(r2["parsed_year"], 2025)
        self.assertEqual(r2["parsed_city"], "Jaipur")
        self.assertEqual(r2["project_slug"], "urban-lens")

        r3 = classify_folder("0908XX_Kengeri_Site_Survey")
        self.assertEqual(r3["parsed_year"], 2009)
        self.assertEqual(r3["parsed_city"], "Kengeri")
        self.assertEqual(r3["project_slug"], "campus-kengeri")

        r4 = classify_folder("CLAPs_Climigration_2024_Cape_Town")
        self.assertEqual(r4["parsed_year"], 2024)
        self.assertEqual(r4["parsed_city"], "Cape Town")
        self.assertEqual(r4["project_slug"], "claps-climigration")

        r5 = classify_folder("UFP_2022_New_Delhi_Orientation")
        self.assertEqual(r5["parsed_year"], 2022)
        self.assertEqual(r5["parsed_city"], "New Delhi")
        self.assertEqual(r5["project_slug"], "ufp")

        r6 = classify_folder("Unlabeled_Misc_Dump")
        self.assertIsNone(r6["parsed_year"])
        self.assertIsNone(r6["parsed_city"])
        self.assertEqual(r6["project_slug"], "other")
        self.assertEqual(r6["project_name"], "Other")

        # Fallback to campus drive naming when folder has no project token
        r7 = classify_folder("Day_01_Footage", drive_name="FC2")
        self.assertEqual(r7["project_slug"], "campus-kengeri")


class CatalogApiPhaseATests(unittest.TestCase):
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
                "VALUES('op-1', 'operator@iihs.ac.in', 'Archive Operator', 'ARCHIVE_OPERATOR', 'ACTIVE', 'now', 'now')"
            )
            conn.execute(
                "INSERT INTO users(id, email, display_name, role, status, created_at, updated_at) "
                "VALUES('emp-1', 'employee@iihs.ac.in', 'Staff Member', 'EMPLOYEE', 'ACTIVE', 'now', 'now')"
            )
            conn.commit()
            self.admin_cookie = create_session(conn, "admin-1", self.settings)
            self.operator_cookie = create_session(conn, "op-1", self.settings)
            self.employee_cookie = create_session(conn, "emp-1", self.settings)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _client_for(self, cookie: str) -> tuple[TestClient, dict[str, str]]:
        client = TestClient(self.app, base_url="https://testserver")
        client.cookies.set(SESSION_COOKIE, cookie)
        csrf = client.get("/auth/session").headers["x-csrf-token"]
        return client, {"origin": "https://testserver", "x-csrf-token": csrf}

    def test_requires_authentication(self) -> None:
        with TestClient(self.app, base_url="https://testserver") as client:
            for path in ("/api/catalog/status", "/api/catalog/overview", "/api/catalog/ssds", "/api/catalog/export.csv"):
                res = client.get(path)
                self.assertEqual(res.status_code, 401, path)

    def test_feature_flag_disabled_returns_disabled_status_and_404_elsewhere(self) -> None:
        with patch.dict(os.environ, {"IIHS_CATALOG_ENABLED": "false"}, clear=False):
            client, headers = self._client_for(self.admin_cookie)
            with client:
                status_res = client.get("/api/catalog/status")
                self.assertEqual(status_res.status_code, 200)
                self.assertEqual(status_res.json()["enabled"], False)
                self.assertEqual(status_res.json()["drive_count"], 0)

                for path in ("/api/catalog/overview", "/api/catalog/drives/1", "/api/catalog/ssds", "/api/catalog/export.csv"):
                    res = client.get(path)
                    self.assertEqual(res.status_code, 404, path)
                    self.assertEqual(res.json()["detail"], "Archive catalog is disabled")

                imp = client.post(
                    "/api/catalog/import",
                    headers=headers,
                    files={"file": ("drives.xlsx", _sample_workbook(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
                )
                self.assertEqual(imp.status_code, 404)

    def test_import_overview_detail_patches_rbac_csrf_audit_and_csv_export(self) -> None:
        admin_client, admin_headers = self._client_for(self.admin_cookie)
        emp_client, emp_headers = self._client_for(self.employee_cookie)
        op_client, op_headers = self._client_for(self.operator_cookie)

        workbook_bytes = _sample_workbook()

        with admin_client, emp_client, op_client:
            # Employee cannot import
            emp_imp = emp_client.post(
                "/api/catalog/import",
                headers=emp_headers,
                files={"file": ("iihs.xlsx", workbook_bytes, "application/octet-stream")},
            )
            self.assertEqual(emp_imp.status_code, 403)

            # Admin without CSRF cannot import
            no_csrf = admin_client.post(
                "/api/catalog/import",
                files={"file": ("iihs.xlsx", workbook_bytes, "application/octet-stream")},
            )
            self.assertEqual(no_csrf.status_code, 403)

            # Admin imports valid workbook
            imp_res = admin_client.post(
                "/api/catalog/import",
                headers=admin_headers,
                files={"file": ("IIHS_Drive_Inventory.xlsx", workbook_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            )
            self.assertEqual(imp_res.status_code, 200, imp_res.text)
            imp_body = imp_res.json()
            self.assertEqual(imp_body["import"]["filename"], "IIHS_Drive_Inventory.xlsx")
            self.assertEqual(imp_body["import"]["drive_count"], 3)
            self.assertEqual(imp_body["import"]["folder_count"], 4)
            self.assertEqual(imp_body["import"]["ssd_count"], 2)
            # C1: near_full; ML_BAD: formula_error + capacity_overflow + drive_health_critical -> 4 anomalies
            self.assertEqual(imp_body["anomalies_count"], 4)

            # Status reflects counts
            st = emp_client.get("/api/catalog/status")
            self.assertEqual(st.status_code, 200)
            st_data = st.json()
            self.assertTrue(st_data["enabled"])
            self.assertEqual(st_data["drive_count"], 3)
            self.assertEqual(st_data["folder_count"], 4)
            self.assertEqual(st_data["ssd_count"], 2)
            self.assertEqual(st_data["anomaly_count"], 4)
            self.assertEqual(st_data["last_import_filename"], "IIHS_Drive_Inventory.xlsx")

            # Employee can read overview, drive detail, ssds, export.csv
            ov_res = emp_client.get("/api/catalog/overview")
            self.assertEqual(ov_res.status_code, 200)
            ov = ov_res.json()
            self.assertTrue(ov["enabled"])
            summary = ov["summary"]
            self.assertEqual(summary["total_capacity_tb"], 7.0)
            self.assertEqual(summary["media_lab_capacity_tb"], 5.0)
            self.assertEqual(summary["campus_capacity_tb"], 2.0)
            self.assertEqual(summary["drive_count"], 3)
            self.assertEqual(summary["folder_count"], 4)
            self.assertEqual(summary["ssd_count"], 2)
            self.assertEqual(summary["nas_migrated_count"], 1)
            self.assertEqual(summary["health_counts"]["Good"], 1)
            self.assertEqual(summary["health_counts"]["OK"], 1)
            self.assertEqual(summary["health_counts"]["Critical"], 1)
            self.assertEqual(len(ov["anomalies"]), 4)
            self.assertGreaterEqual(len(ov["projects"]), 3)
            # No filesystem path leaked
            self.assertNotIn(str(self.tmp), ov_res.text)

            # Drive detail
            ml1 = next(d for d in ov["drives"] if d["sheet_name"] == "ML1")
            ml_bad = next(d for d in ov["drives"] if d["sheet_name"] == "ML_BAD")
            detail_res = emp_client.get(f"/api/catalog/drives/{ml1['id']}")
            self.assertEqual(detail_res.status_code, 200)
            detail = detail_res.json()
            self.assertEqual(len(detail["folders"]), 2)
            tesf_folder = detail["folders"][0]
            self.assertEqual(tesf_folder["project_slug"], "tesf")
            self.assertEqual(tesf_folder["parsed_year"], 2019)
            self.assertEqual(tesf_folder["parsed_city"], "Bengaluru")
            self.assertEqual(tesf_folder["effective_size_gb"], 750.0)

            # Employee blocked on PATCH routes
            self.assertEqual(
                emp_client.patch(f"/api/catalog/drives/{ml1['id']}", headers=emp_headers, json={"comments": "nope"}).status_code,
                403,
            )
            self.assertEqual(
                emp_client.patch(f"/api/catalog/folders/{tesf_folder['id']}", headers=emp_headers, json={"notes": "nope"}).status_code,
                403,
            )

            # ARCHIVE_OPERATOR can patch drive, folder, and SSD
            drive_patch = op_client.patch(
                f"/api/catalog/drives/{ml_bad['id']}",
                headers=op_headers,
                json={"health": "Good", "comments": "Replaced enclosure"},
            )
            self.assertEqual(drive_patch.status_code, 200, drive_patch.text)
            updated_bad = drive_patch.json()["drive"]
            self.assertEqual(updated_bad["health"], "Good")
            codes = {a["code"] for a in updated_bad["anomalies"]}
            self.assertNotIn("drive_health_critical", codes)
            self.assertIn("formula_error", codes)
            self.assertIn("capacity_overflow", codes)

            folder_patch = op_client.patch(
                f"/api/catalog/folders/{tesf_folder['id']}",
                headers=op_headers,
                json={"cleanup_status": "Verified", "nas_ingest_status": "Complete", "notes": "Checked"},
            )
            self.assertEqual(folder_patch.status_code, 200)
            self.assertEqual(folder_patch.json()["folder"]["cleanup_status"], "Verified")

            ssds_res = emp_client.get("/api/catalog/ssds")
            self.assertEqual(ssds_res.status_code, 200)
            ssds = ssds_res.json()["ssds"]
            self.assertEqual(len(ssds), 2)
            ssd_patch = op_client.patch(
                f"/api/catalog/ssds/{ssds[1]['id']}",
                headers=op_headers,
                json={"assigned_to": "Priya", "status": "IN USE", "backup_on_hdd": "Yes - ML1"},
            )
            self.assertEqual(ssd_patch.status_code, 200)
            self.assertEqual(ssd_patch.json()["ssd"]["assigned_to"], "Priya")

            # Verify CSV export escapes formula injection
            csv_res = emp_client.get("/api/catalog/export.csv")
            self.assertEqual(csv_res.status_code, 200)
            self.assertIn('attachment; filename="iihs-drive-catalog.csv"', csv_res.headers["content-disposition"])
            parsed_csv = list(csv.DictReader(io.StringIO(csv_res.text)))
            ml1_csv = next(row for row in parsed_csv if row["sheet_name"] == "ML1")
            self.assertTrue(ml1_csv["comments"].startswith("'="), ml1_csv["comments"])

            # Verify catalog_audit rows recorded
            with closing(catalog_connect(self.catalog_db)) as cconn:
                actions = [
                    r["action"]
                    for r in cconn.execute("SELECT action FROM catalog_audit ORDER BY id ASC").fetchall()
                ]
            self.assertEqual(
                actions,
                [
                    "catalog.import",
                    "catalog.drive.updated",
                    "catalog.folder.updated",
                    "catalog.ssd.updated",
                ],
            )

    def test_upload_validation_and_zip_bomb_guards(self) -> None:
        admin_client, admin_headers = self._client_for(self.admin_cookie)
        with admin_client:
            # Wrong extension
            r_ext = admin_client.post(
                "/api/catalog/import",
                headers=admin_headers,
                files={"file": ("drives.csv", b"a,b\n1,2\n", "text/csv")},
            )
            self.assertEqual(r_ext.status_code, 422)

            # Invalid magic bytes with .xlsx extension
            r_magic = admin_client.post(
                "/api/catalog/import",
                headers=admin_headers,
                files={"file": ("fake.xlsx", b"NOT_A_ZIP_ARCHIVE", "application/octet-stream")},
            )
            self.assertEqual(r_magic.status_code, 422)

            # Zip bomb: highly compressible > 100 MiB decompressed XML
            bomb_buf = io.BytesIO()
            with zipfile.ZipFile(bomb_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("xl/workbook.xml", "A" * (101 * 1024 * 1024))
            r_bomb = admin_client.post(
                "/api/catalog/import",
                headers=admin_headers,
                files={"file": ("bomb.xlsx", bomb_buf.getvalue(), "application/octet-stream")},
            )
            self.assertEqual(r_bomb.status_code, 413)

            # XXE / DOCTYPE rejection
            xxe_buf = io.BytesIO()
            with zipfile.ZipFile(xxe_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("xl/workbook.xml", '<!DOCTYPE foo [<!ENTITY xxe "bad">]><workbook/>')
                zf.writestr("xl/_rels/workbook.xml.rels", "<Relationships/>")
            r_xxe = admin_client.post(
                "/api/catalog/import",
                headers=admin_headers,
                files={"file": ("xxe.xlsx", xxe_buf.getvalue(), "application/octet-stream")},
            )
            self.assertEqual(r_xxe.status_code, 422)

    def test_write_rate_limiting(self) -> None:
        admin_client, admin_headers = self._client_for(self.admin_cookie)
        with admin_client:
            with patch("app.catalog.routes.check_rate_limit", return_value=False):
                res = admin_client.post(
                    "/api/catalog/import",
                    headers=admin_headers,
                    files={"file": ("drives.xlsx", _sample_workbook(), "application/octet-stream")},
                )
                self.assertEqual(res.status_code, 429)


if __name__ == "__main__":
    unittest.main()
