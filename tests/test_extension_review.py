import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bunkenn" / "word-app" / "api"))
from shared import data_access as db


USER = {"userId": "user", "access_token": "token"}
COLLECTION = "c5ec1fca-a08c-40df-b30f-6dbbc627949a"
PAPER = {"title": "Study", "doi": "10.1234/test", "year": 2026, "reviewed": True}
PDF = "https://example.org/two.pdf"
SUPPORT = "https://example.org/si.pdf"


class ExtensionReviewTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.existing = []
        self.items = {}
        self.collections = [{"name": "Science", "id": COLLECTION}]
        self.tags = [{"id": 31, "name": "Tag"}]
        self.patch("use_supabase", return_value=True)
        self.patch("request_supabase", side_effect=self.request)
        self.crossref = self.patch("fetch_crossref_metadata", return_value={"title": "Official title", "pages": "014505"})
        self.download = self.patch("fetch_pdf_candidate", return_value=(b"%PDF-test", "ok"))
        self.upload = self.patch("storage_upload")

    def patch(self, name, **kwargs):
        mock = patch.object(db, name, **kwargs)
        self.addCleanup(mock.stop)
        return mock.start()

    def request(self, path, method="GET", query_params=None, json_body=None, **kwargs):
        self.assertEqual(kwargs["bearer_token"], USER["access_token"])
        table = path.split("/")[-1]
        if method == "GET":
            if table == "search_word_library":
                return self.existing
            self.assertEqual(query_params["user_id"], "eq.user")
            if table == "paper_items_view":
                if query_params["select"] == "display_order":
                    return []
                return self.existing
            return {"tags": self.tags, "collections": self.collections}[table]
        self.assertEqual(method, "POST")
        self.calls.append((table, json_body))
        if table == "add_library_file":
            return "new-version"
        if table == "create_library_item":
            item = json_body["p_fields"]
            if item["id"] in self.items:
                return {}
            self.items[item["id"]] = item
            return {"id": item["id"], "updated_at": "v1"}
        if table == "tags":
            for tag in json_body:
                if tag["name"] not in [entry["name"] for entry in self.tags]:
                    self.tags.append({"id": 32, "name": tag["name"]})
        return {}

    def test_trashed_items_are_invisible_to_word_and_block_duplicate_extension_writes(self):
        self.existing = [{**PAPER, "status": db.TRASH_STATUS, "id": "p1", "item_id": "i1"}]
        self.assertEqual(db.search_user_papers(USER, "Study"), [])
        self.assertEqual(db.fetch_papers_by_ids(USER, ["p1"]), [])
        for source in (PAPER, {**PAPER, "doi": ""}):
            for action in (db.preview_extension_paper, db.save_extension_paper):
                with self.assertRaisesRegex(ValueError, "ゴミ箱"):
                    action(USER, source)
        self.assertFalse(self.calls)
        self.assertIn("status", db.PAPER_SELECT_COLUMNS.split(","))
        self.assertIn("status", db.EXTENSION_PAPER_SELECT_COLUMNS.split(","))

    def test_preview_is_read_only_and_scoped(self):
        self.existing = [{**PAPER, "item_id": "i1", "pdf_path": "private"}]
        result = db.preview_extension_paper(USER, {**PAPER, "reviewed": False})
        self.crossref.assert_called_once_with(PAPER["doi"])
        self.assertEqual(result["preview"]["title"], "Official title")
        self.assertEqual(result["preview"]["pages"], "014505")
        self.assertTrue(result["existing"]["hasPdf"])
        self.assertNotIn("pdf_path", result["existing"])
        self.assertNotIn("pdf_path", result["existing"]["fields"])
        self.assertNotIn("user_id", result["existing"]["fields"])
        self.assertEqual(result["existing"]["fields"]["title"], "Study")
        self.assertEqual(result["tags"], ["Tag"])
        self.assertEqual(result["collections"], self.collections)
        self.assertFalse(self.calls)
        self.download.assert_not_called()

    def test_user_edits_are_not_replaced_without_explicit_doi_lookup(self):
        edited = db.preview_extension_paper(USER, {**PAPER, "title": "Edited"})
        self.crossref.assert_not_called()
        self.assertEqual(edited["preview"]["title"], "Edited")
        verified = db.preview_extension_paper(USER, {**PAPER, "lookup": True})
        self.crossref.assert_called_once_with(PAPER["doi"])
        self.assertEqual(verified["preview"]["title"], "Official title")

    def test_unlogged_preview_and_unowned_collection_cannot_write(self):
        with self.assertRaises(PermissionError):
            db.preview_extension_paper({}, PAPER)
        self.collections = []
        with self.assertRaises(ValueError):
            db.save_extension_paper(USER, {**PAPER, "collectionId": COLLECTION})
        self.assertFalse(self.calls)

    def test_save_preserves_edits_and_selects_only_requested_files(self):
        result = db.save_extension_paper(USER, {
            **PAPER, "title": "Edited", "authors": ["New name", "Leo Lo Presti"],
            "authorDetails": [{"family": "Lo Presti", "given": "Leo"}],
            "pdfCandidates": ["https://example.org/one.pdf", PDF], "pdfUrl": PDF,
            "supportingUrl": SUPPORT, "tags": ["Tag", "Added"], "collectionId": COLLECTION,
        })
        self.crossref.assert_not_called()
        self.assertTrue(result["saved"])
        self.assertEqual(result["title"], "Edited")
        self.assertEqual([c.args[0] for c in self.download.call_args_list], [PDF, SUPPORT])
        writes = dict(self.calls)
        self.assertEqual(writes["create_library_item"]["p_authors"][0]["literal_name"], "New name")
        self.assertEqual(writes["create_library_item"]["p_authors"][1]["last_name"], "Lo Presti")
        self.assertEqual(writes["collection_items"]["collection_id"], COLLECTION)
        self.assertEqual([r["tag_id"] for r in writes["item_tags"]], ["31", "32"])
        self.assertEqual([r["p_kind"] for table, r in self.calls if table == "add_library_file"], ["pdf", "supporting"])
        self.assertEqual(writes["add_library_file"]["p_item"], result["itemId"])

    def test_same_title_different_doi_does_not_attach_to_old_item(self):
        self.existing = [{**PAPER, "item_id": "i1", "doi": "10.1234/other"}]
        self.assertTrue(db.save_extension_paper(USER, PAPER)["saved"])

    def test_review_checks_encoded_plus_without_confusing_the_plain_doi(self):
        self.existing = [
            {**PAPER, "doi": "10.1021/jp953141", "item_id": "different"},
            {**PAPER, "doi": "https://doi.org/10.1021/JP953141%2B", "item_id": "right"},
        ]
        result = db.preview_extension_paper(USER, {**PAPER, "doi": "10.1021/jp953141+"})
        self.assertEqual(result["existing"]["itemId"], "right")
        params = db.request_supabase.call_args_list[0].kwargs["query_params"]
        self.assertEqual(params["doi"], "ilike.*10.1021/jp953141*")
        self.assertFalse(self.calls)

    def test_title_match_must_be_confirmed_on_server(self):
        self.existing = [{**PAPER, "doi": "", "id": "p1", "item_id": "i1"}]
        payload = {**PAPER, "existingItemId": "i1", "tags": ["Tag"]}
        with self.assertRaisesRegex(ValueError, "タイトル"):
            db.save_extension_paper(USER, payload)
        self.assertFalse(self.calls)
        result = db.save_extension_paper(USER, {**payload, "confirmTitleMatch": True})
        self.assertTrue(result["classified"])
        self.assertFalse(result["saved"])

    def test_preview_preserves_crossref_abstract_for_a_new_item(self):
        self.crossref.return_value = {"abstract": "Public abstract"}
        review = db.preview_extension_paper(USER, {**PAPER, "reviewed": False})
        db.save_extension_paper(USER, {**review["preview"], "reviewed": True})
        self.assertEqual(dict(self.calls)["create_library_item"]["p_fields"]["abstract_note"], "Public abstract")

    def test_stale_preview_and_wrong_existing_item_are_safe(self):
        self.existing = [{**PAPER, "id": "p1", "item_id": "i1"}]
        result = db.save_extension_paper(USER, {**PAPER, "pdfUrl": PDF, "tags": ["Tag"]})
        self.assertFalse(result["applied"])
        with self.assertRaises(ValueError):
            db.save_extension_paper(USER, {**PAPER, "existingItemId": "other", "pdfUrl": PDF})
        self.existing = []
        with self.assertRaises(ValueError):
            db.save_extension_paper(USER, {**PAPER, "existingItemId": "i1", "pdfUrl": PDF})
        self.assertFalse(self.calls)
        self.download.assert_not_called()

    def test_existing_attach_never_replaces_or_changes_bibliography(self):
        self.existing = [{**PAPER, "id": "p1", "item_id": "i1", "supporting_path": "old.pdf"}]
        result = db.save_extension_paper(USER, {
            **PAPER, "existingItemId": "i1", "pdfUrl": PDF, "supportingUrl": SUPPORT,
        })
        self.assertTrue(result["duplicate"])
        self.assertTrue(result["pdf"]["saved"])
        self.assertEqual(result["supporting"]["reason"], "already_attached")
        self.download.assert_called_once_with(PDF)
        self.assertEqual([t for t, _ in self.calls], ["add_library_file"])

    def test_racing_saves_use_one_primary_key_and_never_auto_attach(self):
        db.save_extension_paper(USER, PAPER)
        with self.assertRaisesRegex(ValueError, "重なり"):
            db.save_extension_paper(USER, {**PAPER, "doi": "10.1234/TEST", "pdfUrl": PDF})
        self.assertEqual(len(self.items), 1)
        self.download.assert_not_called()

    def test_pdf_failure_keeps_item_and_reports_reason(self):
        self.download.return_value = (None, "restricted")
        result = db.save_extension_paper(USER, {**PAPER, "pdfUrl": PDF})
        self.assertTrue(result["saved"])
        self.assertEqual(result["pdf"]["reason"], "restricted")
        self.upload.assert_not_called()

    def test_private_pdf_destination_is_rejected(self):
        for url in ("http://127.0.0.1/a", "http://[::1]/b", "file:///test"):
            self.assertFalse(db.is_public_http_url(url))
        with patch.object(db.socket, "getaddrinfo", return_value=[(None, None, None, None, ("10.0.0.1", 443))]):
            with self.assertRaises(ValueError):
                db._PublicPdfRedirects().redirect_request(None, None, 302, "", {}, PDF)
