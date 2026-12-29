import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bunkenn" / "word-app" / "api"))
from shared import data_access as db


class MergeTargetTests(unittest.TestCase):
    context = {"userId": "user", "access_token": "token"}

    def test_empty_sync_requires_explicit_last_citation_removal(self):
        with patch.object(db, "use_supabase", return_value=True), patch.object(db, "request_supabase") as req:
            payload = {"wordDocumentId": "doc", "citations": []}
            with self.assertRaises(ValueError):
                db.sync_document_citations(self.context, payload)
            req.assert_not_called()
            req.side_effect = [[{"id": "doc"}], {}]
            result = db.sync_document_citations(self.context, {**payload, "allowEmpty": True})
            self.assertEqual(result["citationCount"], 0)
            self.assertEqual(req.call_args.kwargs["method"], "DELETE")
            self.assertEqual(req.call_args.kwargs["query_params"]["document_id"], "eq.doc")

    def test_chains_are_followed_but_cycles_and_ambiguous_targets_are_not(self):
        history = [
            {"duplicate_paper_id": old, "keeper_paper_id": new, "old_title": "Title " + old}
            for old, new in [("a", "b"), ("b", "c"), ("x", "y"), ("y", "x"), ("z", "a"), ("z", "c")]
        ]
        with patch.object(db, "use_supabase", return_value=True), \
                patch.object(db, "request_supabase", return_value=history) as req, \
                patch.object(db, "_paper_map_for_ids", return_value={"c": SimpleNamespace(title="Kept")}) as papers:
            result = db.merged_citation_targets(self.context, ["a", "x", "z", "missing"])
        self.assertEqual(req.call_args.kwargs["query_params"]["user_id"], "eq.user")
        self.assertEqual(result, [{"from": "a", "to": "c", "fromTitle": "Title a", "toTitle": "Kept"}])
        papers.assert_called_once_with(self.context, ["c"])

    def test_missing_paper_never_replaces_synced_rows(self):
        with patch.object(db, "use_supabase", return_value=True), \
                patch.object(db, "_paper_map_for_ids", return_value={}), patch.object(db, "request_supabase") as req:
            with self.assertRaises(ValueError):
                db.sync_document_citations(self.context, {
                    "wordDocumentId": "doc", "citations": [{"citationId": "key", "items": [{"paperId": "old"}]}],
                })
            req.assert_not_called()

    def test_large_sync_only_deletes_explicit_stale_ids(self):
        rows = [{"citationId": f"cit_2026122912000000_{i}", "items": [{"paperId": "p"}]} for i in range(240)]
        stale = [{"id": "old-row", "citation_key": "old"}, {"id": "live-row", "citation_key": rows[-1]["citationId"]}]
        with patch.object(db, "use_supabase", return_value=True), \
                patch.object(db, "_paper_map_for_ids", return_value={"p": {}}), \
                patch.object(db, "request_supabase", side_effect=[[{"id": "doc"}], {}, stale, {}]) as req:
            result = db.sync_document_citations(self.context, {"wordDocumentId": "doc", "citations": rows})
        self.assertEqual(result["citationCount"], len(rows))
        self.assertEqual(req.call_args.kwargs["method"], "DELETE")
        filters = req.call_args.kwargs["query_params"]
        self.assertEqual(filters["document_id"], "eq.doc")
        self.assertEqual(filters["id"], "in.(old-row)")
        self.assertTrue(filters["updated_at"].startswith("lt."))

    def test_long_paper_lookups_remain_ordered_and_bounded(self):
        ids = [str(i) for i in range(234)]
        def respond(path, query_params, **kwargs):
            requested = query_params["id"][4:-1].split(",")
            self.assertLessEqual(len(requested), 100)
            return [{"id": key, "title": "Paper"} for key in reversed(requested)]

        with patch.object(db, "use_supabase", return_value=True), \
                patch.object(db, "request_supabase", side_effect=respond) as req:
            result = db.fetch_papers_by_ids(self.context, ids)
        self.assertEqual([paper.id for paper in result], ids)
        self.assertEqual(req.call_count, 3)

    def test_failed_citation_write_cannot_delete_previous_rows(self):
        with patch.object(db, "use_supabase", return_value=True), \
                patch.object(db, "_paper_map_for_ids", return_value={"ok": {}}), \
                patch.object(db, "request_supabase", side_effect=[[{"id": "doc"}], RuntimeError("fail")]) as req:
            with self.assertRaises(RuntimeError):
                db.sync_document_citations(self.context, {
                    "wordDocumentId": "doc", "citations": [{"citationId": "key", "items": [{"paperId": "ok"}]}],
                })
        self.assertEqual([call.kwargs["method"] for call in req.call_args_list], ["POST", "POST"])
