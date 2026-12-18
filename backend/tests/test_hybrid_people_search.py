from __future__ import annotations

import unittest

from app.faces.query_parser import parse_hybrid_people_query


class HybridPeopleQueryParserTests(unittest.TestCase):
    def setUp(self) -> None:
        self.people = [
            {"id": "p1", "display_name": "Mohammed"},
            {"id": "p2", "display_name": "Mohammed Ali"},
            {"id": "p3", "display_name": "Ram"},
            {"id": "p4", "display_name": "Priya Nair"},
        ]

    def test_extracts_person_and_scene_from_natural_query(self) -> None:
        parsed = parse_hybrid_people_query(
            "mohammed giving panel presentation in campus",
            self.people,
        )
        self.assertEqual(parsed.people_ids, ("p1",))
        self.assertEqual(parsed.matched_names, ("Mohammed",))
        self.assertEqual(parsed.scene_query, "giving panel presentation in campus")

    def test_strips_leading_preposition_after_person_name(self) -> None:
        parsed = parse_hybrid_people_query("mohammed in ugood", self.people)
        self.assertEqual(parsed.people_ids, ("p1",))
        self.assertEqual(parsed.scene_query, "ugood")

    def test_person_only_query_leaves_empty_scene_query(self) -> None:
        parsed = parse_hybrid_people_query("Mohammed", self.people)
        self.assertEqual(parsed.people_ids, ("p1",))
        self.assertEqual(parsed.scene_query, "")

    def test_prefers_longest_full_name_match(self) -> None:
        parsed = parse_hybrid_people_query("mohammed ali at conference", self.people)
        self.assertEqual(parsed.people_ids, ("p2",))
        self.assertEqual(parsed.matched_names, ("Mohammed Ali",))
        self.assertEqual(parsed.scene_query, "conference")

    def test_respects_word_boundaries_no_partial_word_matches(self) -> None:
        parsed = parse_hybrid_people_query("program schedule on campus", self.people)
        self.assertEqual(parsed.people_ids, ())
        self.assertEqual(parsed.scene_query, "program schedule on campus")

    def test_matches_unique_first_name_and_underscore_separator(self) -> None:
        parsed = parse_hybrid_people_query("Priya _ conference", self.people)
        self.assertEqual(parsed.people_ids, ("p4",))
        self.assertEqual(parsed.matched_names, ("Priya Nair",))
        self.assertEqual(parsed.scene_query, "conference")

        parsed_tight = parse_hybrid_people_query("Priya_stage", self.people)
        self.assertEqual(parsed_tight.people_ids, ("p4",))
        self.assertEqual(parsed_tight.scene_query, "stage")


if __name__ == "__main__":
    unittest.main()
