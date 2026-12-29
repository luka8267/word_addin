import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

import _bunken_vercel as api
from shared.bunken_models import PaperSummary


def paper(paper_id):
    return PaperSummary(id=paper_id, title=f"Paper {paper_id}", authors="", journal="", year=2026, doi=None)


class FormatMissingPaperTests(unittest.TestCase):
    def handler(self, payload):
        handler = Mock()
        handler.request_parts.return_value.get_json.return_value = payload
        return handler

    def test_both_endpoints_reject_a_missing_middle_paper(self):
        requests = (
            (api.handle_citations_format, {"items": [{"paperId": p} for p in "abc"]}),
            (api.handle_bibliography_format, {"paperIds": list("abcb")}),
        )
        for endpoint, payload in requests:
            with self.subTest(endpoint=endpoint.__name__):
                handler = self.handler(payload)
                with (
                    patch.object(api, "resolve_request_context", return_value={}),
                    patch.object(api, "fetch_papers_by_ids", return_value=[paper("a"), paper("c")]),
                    patch.object(api, "build_in_text_citation") as citation,
                    patch.object(api, "build_bibliography_entry") as bibliography,
                ):
                    endpoint(handler)
                citation.assert_not_called()
                bibliography.assert_not_called()
                handler.json_response.assert_called_once()
                args, kwargs = handler.json_response.call_args
                self.assertEqual(kwargs["status"], 409)
                self.assertEqual(args[0]["missingPaperIds"], ["b"])

    def test_missing_history_still_returns_conflict_instead_of_formatting_partial_list(self):
        handler = self.handler({"paperIds": ["a", "b"]})
        with (
            patch.object(api, "resolve_request_context", return_value={}),
            patch.object(api, "fetch_papers_by_ids", return_value=[paper("a")]),
            patch.object(api, "merged_citation_targets", side_effect=RuntimeError("unavailable")),
        ):
            api.handle_bibliography_format(handler)
        args, kwargs = handler.json_response.call_args
        self.assertEqual(kwargs["status"], 409)
        self.assertEqual(args[0]["missingPaperIds"], ["b"])
        self.assertEqual(args[0]["mergeTargets"], [])

    def test_citation_lookup_rejoins_by_id_and_preserves_each_locator(self):
        handler = self.handler({"style": "apa", "items": [
            {"paperId": "a", "locator": "p. 1"},
            {"paperId": "b", "locator": "p. 2"},
            {"paperId": "a", "locator": "p. 3"},
        ]})
        with (
            patch.object(api, "resolve_request_context", return_value={}),
            patch.object(api, "fetch_papers_by_ids", return_value=[paper("b"), paper("a")]) as lookup,
            patch.object(api, "build_in_text_citation", side_effect=lambda row, style, locator: f"{row.id} {locator}"),
        ):
            api.handle_citations_format(handler)
        lookup.assert_called_once_with({}, ["a", "b"])
        items = handler.json_response.call_args.args[0]["items"]
        self.assertEqual([item["paperId"] for item in items], ["a", "b", "a"])
        self.assertEqual([item["renderedText"] for item in items], ["a p. 1", "b p. 2", "a p. 3"])

    def test_bibliography_preserves_first_citation_order(self):
        handler = self.handler({"paperIds": ["b", "a", "b"]})
        with (
            patch.object(api, "resolve_request_context", return_value={}),
            patch.object(api, "fetch_papers_by_ids", return_value=[paper("a"), paper("b")]),
            patch.object(api, "build_bibliography_entry", side_effect=lambda row, style: row.title),
        ):
            api.handle_bibliography_format(handler)
        response = handler.json_response.call_args.args[0]
        self.assertEqual(response["paperIds"], ["b", "a"])
        self.assertEqual(response["entries"], ["Paper b", "Paper a"])
