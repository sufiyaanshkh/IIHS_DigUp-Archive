from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from app.faces.config import FacesConfig
from app.faces.db import connect, initialize
from app.faces.search import PeopleSearchUnavailable, faces_for_media, search_appearances


class FaceSearchQueryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.config = FacesConfig(
            self.root / "faces",
            self.root / "faces" / "models",
            b"f" * 32,
        )
        initialize(self.config)
        with connect(self.config) as connection:
            connection.executemany(
                "INSERT INTO people(id,display_name,normalized_name,status,consent_state,created_at) "
                "VALUES(?,?,?,'active',?,'now')",
                [
                    ("person-a", "Person A", "person a", "consented"),
                    ("person-b", "Person B", "person b", "lawful_basis"),
                    ("person-out", "Opted Out", "opted out", "opted_out"),
                ],
            )
            for number, name in enumerate(("both.png", "a.png", "b.png", "review.png", "out.png"), 1):
                media_id = f"media-{number}"
                connection.execute(
                    "INSERT INTO media_files(id,root_id,relative_path,size,mtime_ns,kind,"
                    "pipeline_version,status) VALUES(?,?,?,?,?,'image','faces-v1','done')",
                    (media_id, "root-1", name, number * 10, number * 1_000_000),
                )
            self._detection(connection, "a-both", "media-1", "person-a", "auto")
            self._detection(connection, "b-both", "media-1", "person-b", "confirmed")
            self._detection(connection, "a-only", "media-2", "person-a", "auto")
            self._detection(connection, "b-only", "media-3", "person-b", "auto")
            self._detection(connection, "a-review", "media-4", "person-a", "review")
            self._detection(connection, "out-auto", "media-5", "person-out", "auto")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    @staticmethod
    def _detection(connection, detection_id, media_id, person_id, status) -> None:
        connection.execute(
            "INSERT INTO detections(id,media_id,bbox,det_score,person_id,status,model_id,created_at) "
            "VALUES(?,?,'[0.1,0.2,0.3,0.4]',0.99,?,?, 'fake-model','now')",
            (detection_id, media_id, person_id, status),
        )

    def test_all_any_and_exclusion_filters_only_use_eligible_matches(self) -> None:
        all_results, all_total = search_appearances(
            self.config,
            people_ids=("person-a", "person-b"),
            people_mode="all",
            exclude_people=(),
            limit=10,
        )
        any_results, any_total = search_appearances(
            self.config,
            people_ids=("person-a", "person-b"),
            people_mode="any",
            exclude_people=(),
            limit=10,
        )
        excluded, excluded_total = search_appearances(
            self.config,
            people_ids=("person-a",),
            people_mode="any",
            exclude_people=("person-b",),
            limit=10,
        )
        excluded_only, excluded_only_total = search_appearances(
            self.config,
            people_ids=(),
            people_mode="any",
            exclude_people=("person-b",),
            limit=10,
        )

        self.assertEqual((all_total, [item["relative_path"] for item in all_results]), (1, ["both.png"]))
        self.assertEqual(any_total, 3)
        self.assertEqual(
            {item["relative_path"] for item in any_results},
            {"both.png", "a.png", "b.png"},
        )
        self.assertEqual((excluded_total, [item["relative_path"] for item in excluded]), (1, ["a.png"]))
        self.assertEqual(
            (excluded_only_total, {item["relative_path"] for item in excluded_only}),
            (1, {"a.png"}),
        )
        self.assertEqual(
            {person["name"] for person in all_results[0]["people"]},
            {"Person A", "Person B"},
        )
        self.assertEqual(all_results[0]["match_band"], "confirmed")
        self.assertNotIn("score", all_results[0])

    def test_candidate_key_scope_and_paging_are_applied_before_return(self) -> None:
        results, total = search_appearances(
            self.config,
            people_ids=("person-a", "person-b"),
            people_mode="any",
            exclude_people=(),
            limit=1,
            offset=0,
            candidate_keys=(("root-1", "a.png", 20, 2_000_000),),
        )
        self.assertEqual(total, 1)
        self.assertEqual([item["relative_path"] for item in results], ["a.png"])

    def test_opted_out_people_are_not_searchable_and_review_matches_are_hidden(self) -> None:
        with self.assertRaises(PeopleSearchUnavailable):
            search_appearances(
                self.config,
                people_ids=("person-out",),
                people_mode="any",
                exclude_people=(),
                limit=10,
            )
        results, total = search_appearances(
            self.config,
            people_ids=("person-a",),
            people_mode="any",
            exclude_people=(),
            limit=10,
        )
        self.assertEqual(total, 2)
        self.assertNotIn("review.png", {item["relative_path"] for item in results})
        self.assertNotIn("out.png", {item["relative_path"] for item in results})

    def test_overlay_returns_only_names_normalized_boxes_and_frame_time(self) -> None:
        faces = faces_for_media(
            self.config,
            root_id="root-1",
            relative_path="both.png",
            size=10,
            mtime_ns=1_000_000,
        )
        self.assertEqual(len(faces), 2)
        self.assertEqual(faces[0]["bbox"], [0.1, 0.2, 0.3, 0.4])
        self.assertNotIn("score", faces[0])
        self.assertNotIn("embedding", faces[0])


if __name__ == "__main__":
    unittest.main()
