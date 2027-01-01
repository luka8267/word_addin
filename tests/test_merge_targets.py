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
            req.return_value = {"synced": True, "syncedAt": "t1", "documentId": "doc", "citationCount": 0}
            result = db.sync_document_citations(self.context, {**payload, "allowEmpty": True})
            self.assertEqual(result["citationCount"], 0)
            req.assert_called_once()
            self.assertEqual(req.call_args.args[0], "/rest/v1/rpc/sync_word_document")
            self.assertIs(req.call_args.kwargs["json_body"]["p_allow_empty"], True)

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

    def test_large_sync_is_one_atomic_request(self):
        rows = [{"citationId": f"cit_2026122912000000_{i}", "items": [{"paperId": "p"}]} for i in range(240)]
        result = {"synced": True, "syncedAt": "t2", "documentId": "doc", "citationCount": len(rows)}
        with (patch.object(db, "use_supabase", return_value=True),
              patch.object(db, "_paper_map_for_ids", return_value={"p": {}}),
              patch.object(db, "request_supabase", return_value=result) as req):
            saved = db.sync_document_citations(self.context, {
                "wordDocumentId": "doc", "citations": rows, "expectedVersion": "t1",
            })
        self.assertEqual(saved, result)
        req.assert_called_once()
        self.assertEqual(req.call_args.args[0], "/rest/v1/rpc/sync_word_document")
        params = req.call_args.kwargs["json_body"]
        self.assertEqual(params["p_expected"], "t1")
        self.assertEqual([r["citation_key"] for r in params["p_citations"]], [c["citationId"] for c in rows])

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
                patch.object(db, "request_supabase", side_effect=RuntimeError("fail")) as req:
            with self.assertRaises(RuntimeError):
                db.sync_document_citations(self.context, {
                    "wordDocumentId": "doc", "citations": [{"citationId": "key", "items": [{"paperId": "ok"}]}],
                })
        self.assertEqual([call.kwargs["method"] for call in req.call_args_list], ["POST"])
