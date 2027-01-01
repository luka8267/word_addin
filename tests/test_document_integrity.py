import json
import sqlite3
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

    def test_quick_query_parses_year_and_doi_but_supports_literal_titles(self):
        for query, expected in [
            ("Ｓｕｚｕｋｉ　２０２４", ("Suzuki", "2024")),
            ("2024 鈴木 一郎", ("鈴木 一郎", "2024")),
            ("2024", ("2024", None)),
            ('"Title 2024"', ("Title 2024", None)),
            ("title 2024 edition", ("title 2024 edition", None)),
            ("DOI: 10.1234/ABC", ("10.1234/ABC", None)),
            ("https://doi.org/10.1234%2Fabc?source=test", ("10.1234/abc", None)),
        ]:
            self.assertEqual(db.quick_paper_query(query), expected)

    def test_local_quick_search_filters_owner_and_year_before_offset(self):
        connection = sqlite3.connect(":memory:")
        self.addCleanup(connection.close)
        connection.row_factory = sqlite3.Row
        connection.execute("CREATE TABLE papers (user_id, id, title, authors, year, journal, doi, display_order)")
        connection.executemany(
            "INSERT INTO papers VALUES (?, ?, 'Title', 'Suzuki', ?, 'Journal', ?, ?)",
            [("owner", 1, 2023, None, 1), ("other", 2, 2024, None, 2),
             ("owner", 3, 2024, "10.1234/article", 3), ("owner", 4, 2024, None, 4)],
        )
        with (patch.object(db, "use_supabase", return_value=False),
              patch.object(db, "use_sqlite", return_value=True),
              patch.object(db, "get_connection", return_value=connection)):
            for term, offset, expected in [("Suzuki 2024", 1, "4"), ("https://doi.org/10.1234/article", 0, "3"),
                                           ("2023", 0, "1")]:
                papers = db.search_user_papers(USER, term, quick=True, offset=offset, limit=1)
                self.assertEqual([paper.id for paper in papers], [expected])

    def test_task_pane_filters_year_before_page_without_changing_repair(self):
        request = Mock()
        params = {"q": "Suzuki 2024", "match": "quick", "tag": "t",
                  "collection": "Lab", "offset": "100", "limit": "100"}
        request.request_parts.return_value.params = params
        with (patch.object(api, "resolve_request_context", return_value=USER),
              patch.object(db, "use_supabase", return_value=True),
              patch.object(db, "request_supabase", return_value=Page([], "*/100")) as read):
            api.handle_papers(request)
            self.assertEqual(read.call_args.kwargs["bearer_token"], USER["access_token"])
            query = read.call_args.kwargs["query_params"]
            for key, expected in {"p_query": "Suzuki", "year": "eq.2024", "p_tag": "t", "p_collection": "Lab",
                                  "offset": "100", "limit": "101"}.items():
                self.assertEqual(query[key], expected)
            request.request_parts.return_value.params = {"q": "Suzuki 2024"}
            read.return_value = Page([], "*/0")
            api.handle_papers(request)
            query = read.call_args.kwargs["query_params"]
            self.assertEqual(query["p_query"], "Suzuki 2024")
            self.assertNotIn("year", query)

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
