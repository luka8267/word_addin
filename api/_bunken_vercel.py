import json
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse


API_ROOT = Path(__file__).resolve().parents[1] / "bunkenn" / "word-app" / "api"
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from shared.apa_document import ApaDocument, apa_label
from shared.bunken_service import (
    build_bibliography_entry, build_in_text_citation, get_csl_style_path, paper_to_csl_json,
)
from shared.bunken_models import PaperSummary
from shared.document_sync import SyncConflict
from shared.custom_styles import format_custom, validate_custom_style
from shared.data_access import (
    build_auth_diagnostics,
    build_context_from_token,
    debug_endpoints_enabled,
    fetch_papers_by_ids,
    list_document_citations,
    login_with_password,
    merged_citation_targets,
    preview_extension_paper,
    preview_notes,
    refresh_access_token,
    resolve_request_context,
    save_extension_paper,
    search_user_papers,
    sync_document_citations,
)


class VercelRequest:
    def __init__(self, headers, params, payload):
        self.headers = headers
        self.params = params
        self._payload = payload

    def get_json(self):
        return self._payload or {}


class BunkenHandler(BaseHTTPRequestHandler):
    def request_parts(self):
        parsed = urlparse(self.path)
        params = {
            key: values[0] if values else ""
            for key, values in parse_qs(parsed.query).items()
        }
        payload = {}
        if self.command in {"POST", "PUT", "PATCH"}:
            length = int(self.headers.get("Content-Length") or "0")
            raw_body = self.rfile.read(length) if length else b"{}"
            if raw_body:
                payload = json.loads(raw_body.decode("utf-8"))
        return VercelRequest(self.headers, params, payload)

    def json_response(self, value, status=200):
        body = json.dumps(value).encode("utf-8")
        self.send_response(status)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Authorization, Content-Type, X-Bunken-Access-Token, X-Bunken-User-Id, X-Bunken-Username, X-Bunken-Email",
        )
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_error(self, error):
        if isinstance(error, SyncConflict):
            self.json_response({"error": str(error), "code": "version_conflict"}, status=409)
            return
        self.json_response(
            {"error": str(error) if isinstance(error, (PermissionError, ValueError)) else "処理に失敗しました。再試行してください。"},
            status=401 if isinstance(error, PermissionError) else 400 if isinstance(error, ValueError) else 500,
        )

    def options_response(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Authorization, Content-Type, X-Bunken-Access-Token, X-Bunken-User-Id, X-Bunken-Username, X-Bunken-Email",
        )
        self.end_headers()


def handle_auth_login(handler):
    req = handler.request_parts()
    payload = req.get_json()
    email = (payload.get("email") or "").strip()
    password = payload.get("password") or ""
    if not email or not password:
        handler.json_response({"error": "email and password are required"}, status=400)
        return
    auth_response = login_with_password(email, password)
    access_token = auth_response.get("access_token") or ""
    refresh_token = auth_response.get("refresh_token") or ""
    context = build_context_from_token(access_token)
    handler.json_response(
        {
            "accessToken": access_token,
            "refreshToken": refresh_token,
            "userId": context["userId"],
            "email": context.get("email", ""),
            "username": context.get("username", ""),
        }
    )


def handle_auth_refresh(handler):
    req = handler.request_parts()
    payload = req.get_json()
    refresh_token = payload.get("refreshToken") or payload.get("refresh_token") or ""
    auth_response = refresh_access_token(refresh_token)
    access_token = auth_response.get("access_token") or ""
    next_refresh_token = auth_response.get("refresh_token") or refresh_token
    context = build_context_from_token(access_token)
    handler.json_response(
        {
            "accessToken": access_token,
            "refreshToken": next_refresh_token,
            "userId": context["userId"],
            "email": context.get("email", ""),
            "username": context.get("username", ""),
        }
    )


def handle_auth_session(handler):
    req = handler.request_parts()
    if req.params.get("_debug") == "env":
        if not debug_endpoints_enabled():
            handler.json_response({"error": "not found"}, status=404)
            return
        handler.json_response(build_auth_diagnostics(req))
        return
    context = resolve_request_context(req)
    if not context.get("userId"):
        handler.json_response({"authenticated": False})
        return
    handler.json_response(
        {
            "authenticated": True,
            "userId": context["userId"],
            "email": context.get("email", ""),
            "username": context.get("username", ""),
        }
    )


def handle_papers(handler):
    req = handler.request_parts()
    if req.params.get("_debug") == "version":
        if not debug_endpoints_enabled():
            handler.json_response({"error": "not found"}, status=404)
            return
        handler.json_response({"version": "citation-context-sync-v1"})
        return
    if req.params.get("preview"):
        handler.json_response(preview_notes(resolve_request_context(req), req.params["preview"]))
        return
    offset = int(req.params.get("offset", "0"))
    limit = int(req.params["limit"]) if "limit" in req.params else None
    if offset < 0 or (limit is not None and not 1 <= limit <= 100):
        raise ValueError("ページの範囲が正しくありません。")
    papers = search_user_papers(
        resolve_request_context(req),
        req.params.get("q", ""),
        tag=req.params.get("tag", ""),
        collection=req.params.get("collection", ""),
        offset=offset, limit=limit + 1 if limit else None,
        quick=req.params.get("match") == "quick",
    )
    handler.json_response({
        "items": [paper.to_dict() for paper in papers[:limit]],
        "nextOffset": offset + limit if limit and len(papers) > limit else None,
    })


def _load_format_papers(handler, req, paper_ids):
    unique_ids = list(dict.fromkeys(paper_ids))
    context = resolve_request_context(req)
    papers = fetch_papers_by_ids(context, unique_ids)
    by_id = {str(paper.id): paper for paper in papers}
    missing_ids = [paper_id for paper_id in unique_ids if paper_id not in by_id]
    if missing_ids:
        try:
            replacements = merged_citation_targets(context, missing_ids)
        except PermissionError:
            raise
        except (RuntimeError, OSError):
            # Missing papers must still stop formatting if history is unavailable.
            replacements = []
        handler.json_response(
            {
                "error": "取得できない引用文献があります。",
                "missingPaperIds": missing_ids,
                "mergeTargets": replacements,
            },
            status=409,
        )
        return None
    return by_id


def handle_citations_format(handler):
    req = handler.request_parts()
    payload = req.get_json()
    items = payload.get("items", [])
    style = payload.get("style", "vancouver")
    custom = resolve_custom_style(payload)
    paper_ids = [str(item.get("paperId")) for item in items]
    by_id = _load_format_papers(handler, req, paper_ids)
    if by_id is None:
        return
    apa = _apa_document(style, custom, by_id)
    rendered_items = []
    for item, paper_id in zip(items, paper_ids):
        paper = by_id[paper_id]
        rendered_items.append(
            {
                "paperId": paper.id,
                "renderedText": format_custom(
                    paper, custom, "citationTemplate", item.get("referenceNumber"), item.get("locator"),
                ) if custom else build_in_text_citation(
                    paper,
                    style=style,
                    locator=item.get("locator"),
                ),
            }
        )
    if apa:
        for rendered, item in zip(rendered_items, items):
            key = str(rendered["paperId"])
            rendered["referenceOrder"] = apa.rank[key]
            if key in apa.suffix or key in apa.leads:
                rendered["renderedText"] = apa_label(
                    apa.items[key], item.get("locator"), apa.suffix.get(key, ""), apa.leads.get(key),
                )
    handler.json_response(
        {
            "text": "; ".join(item["renderedText"] for item in rendered_items),
            "items": rendered_items,
        }
    )


def _apa_document(style, custom, by_id):
    if not custom and by_id and str(style).strip().lower() in ("apa", "apa.csl"):
        return ApaDocument([paper_to_csl_json(paper) for paper in by_id.values()], get_csl_style_path("apa"))
    return None


def handle_bibliography_format(handler):
    req = handler.request_parts()
    payload = req.get_json()
    style = payload.get("style", "vancouver")
    custom = resolve_custom_style(payload)
    paper_ids = [str(paper_id) for paper_id in payload.get("paperIds", [])]
    unique_ids = list(dict.fromkeys(paper_ids))
    by_id = _load_format_papers(handler, req, unique_ids)
    if by_id is None:
        return
    apa = _apa_document(style, custom, by_id)
    if apa:
        handler.json_response({"title": "References", "paperIds": apa.order, "entries": apa.entries()})
        return
    papers = [by_id[paper_id] for paper_id in unique_ids]
    handler.json_response(
        {
            "title": "References",
            "paperIds": unique_ids,
            "entries": [
                format_custom(paper, custom, "bibliographyTemplate", index + 1)
                if custom else build_bibliography_entry(paper, style)
                for index, paper in enumerate(papers)
            ],
        }
    )


def resolve_custom_style(payload):
    if str(payload.get("style", "")).startswith("custom-"):
        return validate_custom_style(payload.get("customStyle"))
    return None


def handle_styles_preview(handler):
    # Fixed sample only; this endpoint never reads or writes user data.
    definition = validate_custom_style(handler.request_parts().get_json().get("customStyle"))
    paper = PaperSummary(
        id="sample", title="A study of citation styles", authors="Sato, Suzuki",
        journal="Journal of Examples", year=2024, volume="12", issue="3", pages="45-67",
        doi="10.1234/example", publisher="Example Press",
    )
    handler.json_response({
        "citation": format_custom(paper, definition, "citationTemplate", 1, "p. 25"),
        "bibliography": format_custom(paper, definition, "bibliographyTemplate", 1),
        "superscript": definition["superscript"],
    })


def handle_documents_citations(handler):
    req = handler.request_parts()
    result = list_document_citations(
        resolve_request_context(req),
        req.params.get("wordDocumentId", ""),
    )
    handler.json_response(result)


def handle_documents_sync(handler):
    req = handler.request_parts()
    result = sync_document_citations(resolve_request_context(req), req.get_json())
    handler.json_response(result)


def handle_extension_save(handler):
    req = handler.request_parts()
    result = save_extension_paper(resolve_request_context(req), req.get_json())
    handler.json_response(result)


def handle_extension_preview(handler):
    req = handler.request_parts()
    handler.json_response(preview_extension_paper(resolve_request_context(req), req.get_json()))
