import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "bunkenn/word-app/api"))

from api import _bunken_vercel as api
from shared import data_access as db
from shared.bunken_models import PaperSummary
from shared.document_sync import SyncConflict
from shared.paging import Page, read_pages

USER = {"userId": "owner", "access_token": "user-token"}
ITEM = "00000000-0000-4000-8000-000000000002"


class DocumentTests(unittest.TestCase):
    def test_shared_doi_contract(self):
        for source, expected in json.loads(Path(__file__).with_name("doi_cases.json").read_text()):
            with self.subTest(source=source):
                self.assertEqual(db.normalize_doi(source), expected)

    def test_apa_whole_document_sort_and_label(self):
        papers = [PaperSummary(key, title, "John Smith", "Journal", 2024)
                  for key, title in [("Z", "Zinc"), ("a", "Acid")]]
        request = Mock()
        payload = {"style": "apa", "paperIds": ["Z", "a", "Z"],
                   "items": [{"paperId": "Z"}, {"paperId": "a"}, {"paperId": "Z", "locator": "23"}]}
        request.request_parts.return_value.get_json.return_value = payload
        with patch.object(api, "resolve_request_context", return_value=USER), \
                patch.object(api, "fetch_papers_by_ids", return_value=papers):
            api.handle_bibliography_format(request)
            saved = request.json_response.call_args.args[0]
            self.assertEqual(saved["paperIds"], ["a", "Z"])
            self.assertIn("(2024a). Acid", saved["entries"][0])
            self.assertIn("(2024b). Zinc", saved["entries"][1])
            api.handle_citations_format(request)
            items = request.json_response.call_args.args[0]["items"]
            self.assertEqual([item["referenceOrder"] for item in items], [1, 0, 1])
            self.assertEqual([item["renderedText"] for item in items],
                             ["(Smith, 2024b)", "(Smith, 2024a)", "(Smith, 2024b, p. 23)"])

    def test_multicomponent_family_names(self):
        with patch.object(db, "use_supabase", return_value=True), patch.object(db, "request_supabase", side_effect=[
            [{"id": "legacy", "item_id": ITEM, "title": "Study", "year": 2024}],
            [{"item_id": ITEM, "first_name": "Leonardo", "last_name": "Lo Presti"}],
        ]):
            paper, = db.fetch_papers_by_ids(USER, ["legacy"])
        self.assertEqual(api.build_in_text_citation(paper, "apa"), "(Lo Presti, 2024)")

    def test_server_filters_before_page_and_continues_under_lower_caps(self):
        rows = [{"id": str(i), "title": str(i)} for i in range(1001)]

        def fetch(path, query_params, **kwargs):
            self.assertEqual(path, "/rest/v1/rpc/search_word_library")
            self.assertEqual(kwargs["bearer_token"], USER["access_token"])
            start = int(query_params["offset"])
            subset = rows[-1:] if query_params["p_tag"] == "last" else rows
            size = min(75, int(query_params["limit"]))
            return Page(subset[start:start+size], f"*/{len(subset)}")

        with patch.object(db, "use_supabase", return_value=True), patch.object(db, "request_supabase", side_effect=fetch):
            self.assertEqual(len(db.search_user_papers(USER, "")), 1001)
            self.assertEqual(db.search_user_papers(USER, "", tag="last")[0].id, "1000")
            self.assertEqual(len(db.search_user_papers(USER, "", offset=100, limit=101)), 101)
            self.assertEqual(db.search_user_papers(USER, "", offset=1000, limit=101)[0].id, "1000")

    def test_citations_read_all_pages(self):
        pages = [{"citation_key": str(n), "citation_items": []} for n in range(1001)]
        with patch.object(db, "use_supabase", return_value=True), patch.object(
            db, "request_supabase", side_effect=[[{"id": "doc"}], pages[:500], pages[500:1000], pages[1000:], [{}]],
        ):
            self.assertEqual(len(db.list_document_citations(USER, "doc")["citations"]), len(pages))
        with self.assertRaises(RuntimeError):
            read_pages(Mock(return_value=Page([], "*/1")), "path", {"order": "id.asc"})

    def test_unavailable_or_changing_counts_block_partial_reads(self):
        with self.assertRaises(RuntimeError):
            read_pages(Mock(return_value=Page([{}], "0-0/*")), "path", {"order": "id.asc"})
        with self.assertRaises(RuntimeError):
            read_pages(Mock(side_effect=[Page([{}], "0-0/2"), Page([{}], "1-1/3")]),
                       "path", {"order": "id.asc"})

    def test_older_merges_can_make_a_replacement_ambiguous(self):
        history = [{"duplicate_paper_id": "a", "keeper_paper_id": "b"}] * 1000
        history.append({"duplicate_paper_id": "a", "keeper_paper_id": "c"})
        with patch.object(db, "use_supabase", return_value=True), patch.object(
            db, "request_supabase", side_effect=[history[:500], history[500:1000], history[1000:]],
        ) as request, patch.object(db, "_paper_map_for_ids", return_value={}) as fetch:
            self.assertEqual(db.merged_citation_targets(USER, ["a"]), [])
        self.assertEqual(request.call_args.kwargs["query_params"]["offset"], "1000")
        fetch.assert_called_once_with(USER, [])

    def test_sync_conflict_is_never_retried_as_an_unconditional_write(self):
        with patch.object(db, "use_supabase", return_value=True), patch.object(
            db, "request_supabase", side_effect=RuntimeError("409 word_version_conflict"),
        ) as request, self.assertRaises(SyncConflict):
            db.sync_document_citations(USER, {"wordDocumentId": "doc", "expectedVersion": "old",
                                             "allowEmpty": True, "citations": []})
        request.assert_called_once()

    def test_private_notes_are_separate_and_trash_is_never_previewed(self):
        with patch.object(db, "use_supabase", return_value=True), patch.object(
            db, "request_supabase", side_effect=[[{"notes": "note", "pdf_path": "private"}],
                                                  [{"notes": "note", "status": db.TRASH_STATUS}]],
        ) as request:
            self.assertEqual(db.preview_notes(USER, ITEM), {"notes": "note", "hasPdf": True})
            self.assertEqual(request.call_args.kwargs["query_params"]["user_id"], "eq.owner")
            with self.assertRaises(ValueError):
                db.preview_notes(USER, ITEM)
            with self.assertRaises(PermissionError):
                db.preview_notes({}, ITEM)

    def test_apa_disambiguates_colliding_shortened_names_and_first_author_initials(self):
        papers = [PaperSummary(str(i), str(i), names, "Journal", 2024) for i, names in enumerate([
            "John Smith, Alice Lee, Sara Bell", "John Smith, Michael Brown, Jane Taylor",
            "Alex Smith", "John Smith, Alice Lee, Sara Bell",
        ])]
        request = Mock()
        request.request_parts.return_value.get_json.return_value = {
            "style": "apa", "items": [{"paperId": paper.id} for paper in papers],
        }
        with patch.object(api, "resolve_request_context", return_value=USER), \
                patch.object(api, "fetch_papers_by_ids", return_value=papers):
            api.handle_citations_format(request)
        texts = [row["renderedText"] for row in request.json_response.call_args.args[0]["items"]]
        self.assertEqual(texts, ["(J. Smith, Lee, & Bell, 2024a)", "(J. Smith, Brown, & Taylor, 2024)",
                                 "(A. Smith, 2024)", "(J. Smith, Lee, & Bell, 2024b)"])

    def test_apa_anonymous_reference_uses_title_once_and_preserves_url(self):
        paper = PaperSummary("page", "Where?", "", "Site", 0, item_type="webpage", url="https://example.org")
        apa = api._apa_document("apa", None, {"page": paper})
        self.assertEqual(apa.entries(), ["Where? (n.d.). Site. https://example.org"])
        self.assertNotIn("url", paper.to_dict())
