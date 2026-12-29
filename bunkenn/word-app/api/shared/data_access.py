import base64
import json
import ipaddress
import math
import os
import re
import sqlite3
import socket
import uuid
from datetime import datetime, timezone
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urlencode, urljoin, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

from .bunken_models import PaperSummary


DB_PATH = Path(os.getenv("BUNKEN_DB_PATH", str(Path(__file__).resolve().parents[3] / "papers.db")))
DEFAULT_USER_ID = os.getenv("BUNKEN_DEFAULT_USER_ID", "")
DEFAULT_EMAIL = os.getenv("BUNKEN_DEFAULT_EMAIL", "")
DEFAULT_USERNAME = os.getenv("BUNKEN_DEFAULT_USERNAME", "cloud-user")
SUPABASE_URL = (os.getenv("SUPABASE_URL") or "").rstrip("/")
SUPABASE_ADMIN_KEY = os.getenv("SUPABASE_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or ""
SUPABASE_PUBLIC_KEY = (
    os.getenv("SUPABASE_PUBLISHABLE_KEY")
    or os.getenv("SUPABASE_ANON_KEY")
    or SUPABASE_ADMIN_KEY
)
DEBUG_ENDPOINTS_ENABLED = os.getenv("BUNKEN_ENABLE_DEBUG_ENDPOINTS", "").lower() in {
    "1",
    "true",
    "yes",
}
SAMPLE_DATA_PATH = Path(__file__).resolve().with_name("sample_papers.json")
TRASH_STATUS = "__bunken_trash_v1__"
PAPER_SELECT_COLUMNS = "id,title,authors,journal,year,doi,user_id,volume,issue,pages,publisher,item_type,status"
LEGACY_PAPER_SELECT_COLUMNS = "id,title,authors,journal,year,doi,user_id,status"
EXTENSION_PAPER_SELECT_COLUMNS = PAPER_SELECT_COLUMNS + ",item_id,pdf_path,supporting_path"
PDF_STORAGE_BUCKET = os.getenv("BUNKEN_PDF_STORAGE_BUCKET", "paper-pdfs")
MAX_EXTENSION_PDF_BYTES = int(os.getenv("BUNKEN_EXTENSION_MAX_PDF_BYTES", str(25 * 1024 * 1024)))
DOI_PATTERN = re.compile(r"10\.\d{4,9}/[-._;+()/:<>A-Z0-9]+", re.IGNORECASE)
SUPABASE_AUTH_ERROR_MARKERS = (
    "bad_jwt",
    "invalid jwt",
    "token is expired",
    "jwt expired",
)



def decode_jwt_payload_unverified(token: str) -> dict:
    parts = (token or "").split(".")
    if len(parts) < 2:
        return {}
    payload = parts[1]
    payload += "=" * (-len(payload) % 4)
    try:
        decoded = base64.urlsafe_b64decode(payload.encode("utf-8"))
        value = json.loads(decoded.decode("utf-8"))
        return value if isinstance(value, dict) else {}
    except Exception:
        return {}



def normalize_doi(value: str | None) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    text = unquote(text)
    text = re.sub(r"^doi:\s*", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"^(?:https?://)?(?:dx\.)?doi\.org/", "", text, flags=re.IGNORECASE).strip()
    text = text.strip(". ,;\t\r\n")
    match = DOI_PATTERN.search(text)
    doi = match.group(0).rstrip(". ,;") if match else text
    if re.match(r"https?://(?:www\.)?degruyter(?:brill)?\.com/", str(value), re.IGNORECASE):
        doi = re.sub(r"/html$", "", doi, flags=re.IGNORECASE)
    return doi


def doi_lookup_values(value: str | None) -> list[str]:
    doi = normalize_doi(value)
    if not doi:
        return []
    return list(
        dict.fromkeys(
            [
                doi,
                f"doi.org/{doi}",
                f"doi:{doi}",
                f"doi: {doi}",
                f"https://doi.org/{doi}",
                f"http://doi.org/{doi}",
                f"https://dx.doi.org/{doi}",
                f"http://dx.doi.org/{doi}",
            ]
        )
    )


def normalize_title_key(value: str | None) -> str:
    return re.sub(r"\s+", " ", str(value or "").strip()).lower()


def parse_year(value) -> int | None:
    if value is None:
        return None
    match = re.search(r"(?:19|20)\d{2}", str(value))
    return int(match.group(0)) if match else None


def clean_extension_text(value: str | None, max_length: int = 2000) -> str:
    if isinstance(value, float) and (not math.isfinite(value)):
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = re.sub(r"\s+", " ", str(value or "").strip())[:max_length]
    return "" if text.casefold() in {"nan", "none", "null", "<na>", "nat"} else text


class _MetadataTitleParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def clean_extension_title(value, journal=""):
    parser = _MetadataTitleParser()
    parser.feed(unescape(clean_extension_text(value, 2000)))
    text = "".join(parser.parts)
    text = re.sub(r"(\b[A-Z][a-z]?)\uf8ff(?=[A-Z][a-z]?\b)", r"\1-", text)
    text = re.sub(r"(?:\$\$|\$)?\\pi\s*(?:\$\$|\$)?", "π", text)
    text = re.sub(r"\s*\|(?:[^|]*\|)?\s*(?:Springer Nature Link|SpringerLink)\s*$", "", text, flags=re.IGNORECASE)
    parts = re.split(r"\s+-\s+", text)
    if len(parts) >= 5 and parts[-1].lower() == "wiley online library" and re.fullmatch(r"\d{4}", parts[-3]):
        text = " - ".join(parts[:-4])
    suffix = "| " + journal if journal else ""
    if suffix and text.strip().casefold().endswith(suffix.casefold()):
        text = text.strip()[:-len(suffix)]
    return clean_extension_text(text, 1000)


def normalize_author_list(value) -> list[str]:
    if not value:
        return []
    if isinstance(value, list):
        candidates = value
    else:
        candidates = re.split(r"\s*(?:;|\band\b|\|)\s*", str(value))
    names: list[str] = []
    seen: set[str] = set()
    for item in candidates:
        name = clean_extension_text(item, 300).strip(" ,;")
        if not name:
            continue
        key = name.lower()
        if key not in seen:
            names.append(name)
            seen.add(key)
    return names[:50]


def extract_doi_from_values(*values) -> str:
    for value in values:
        doi = normalize_doi(value)
        if doi and DOI_PATTERN.search(doi):
            return doi
    return ""


def fetch_crossref_metadata(doi: str) -> dict:
    normalized_doi = normalize_doi(doi)
    if not normalized_doi:
        return {}
    candidates = [normalized_doi]
    if normalized_doi.lower().endswith("/html"):
        candidates.append(normalized_doi[:-5])
    if not normalized_doi.endswith("+"):
        candidates.append(normalized_doi + "+")
    message = {}
    for candidate in dict.fromkeys(candidates):
        request = Request(
            f"https://api.crossref.org/works/{quote(candidate, safe='')}",
            headers={"Accept": "application/json", "User-Agent": "bunken-extension/0.3.0"}, method="GET",
        )
        try:
            with urlopen(request, timeout=12) as response:
                payload = json.loads(response.read().decode("utf-8"))
                message = payload.get("message") if isinstance(payload, dict) else {}
            break
        except HTTPError as error:
            if error.code != 404:
                return {}
        except Exception:
            return {}
    if not isinstance(message, dict):
        return {}
    if normalize_doi(message.get("DOI")).casefold() not in {value.casefold() for value in candidates}:
        return {}
    authors = []
    author_details = []
    for author in message.get("author") or []:
        if not isinstance(author, dict):
            continue
        family, given = clean_extension_text(author.get("family")), clean_extension_text(author.get("given"))
        literal = clean_extension_text(
            " ".join(
                part
                for part in (author.get("given"), author.get("family"))
                if part
            ),
            300,
        )
        literal = literal or clean_extension_text(author.get("name"), 300)
        if literal:
            authors.append(literal)
            author_details.append({"family": family, "given": given} if family else {"literal": literal})

    issued_parts = (
        ((message.get("published-print") or {}).get("date-parts"))
        or ((message.get("published-online") or {}).get("date-parts"))
        or ((message.get("issued") or {}).get("date-parts"))
        or []
    )
    year = None
    if issued_parts and issued_parts[0]:
        year = parse_year(issued_parts[0][0])

    return {
        "title": clean_extension_title((message.get("title") or [""])[0]),
        "authors": authors,
        "authorDetails": author_details,
        "journal": clean_extension_text(
            (message.get("container-title") or message.get("short-container-title") or [""])[0],
            1000,
        ),
        "year": year,
        "doi": normalize_doi(message.get("DOI") or normalized_doi),
        "url": clean_extension_text(message.get("URL") or "", 2000),
        "publisher": clean_extension_text(message.get("publisher") or "", 1000),
        "volume": clean_extension_text(message.get("volume") or "", 100),
        "issue": clean_extension_text(message.get("issue") or "", 100),
        "pages": clean_extension_text(message.get("article-number"), 200) or clean_extension_text(message.get("page"), 200),
        "abstract": clean_extension_text(message.get("abstract") or "", 10000),
    }


def merge_extension_metadata(source: dict, metadata: dict) -> dict:
    if not metadata:
        return source
    merged = dict(source)
    # A DOI-verified record takes precedence over browser titles and partial author names.
    for field in ("title", "journal", "year", "volume", "issue", "pages", "publisher", "doi"):
        if clean_extension_text(metadata.get(field)):
            merged[field] = metadata[field]
    for field in ("url", "abstract"):
        if not merged.get(field) and metadata.get(field):
            merged[field] = metadata[field]
    if metadata.get("authors"):
        merged["authors"] = metadata["authors"]
        merged["authorDetails"] = metadata.get("authorDetails") or []
    return merged


def extension_missing_metadata_fields(source: dict) -> list[str]:
    labels = []
    checks = (
        ("doi", "DOI"),
        ("authors", "著者"),
        ("journal", "雑誌名"),
        ("year", "年"),
        ("volume", "巻"),
        ("issue", "号"),
        ("pages", "ページ"),
    )
    for field, label in checks:
        value = source.get(field)
        if isinstance(value, list):
            missing = not any(str(item or "").strip() for item in value)
        else:
            missing = not str(value or "").strip()
        if missing:
            labels.append(label)
    return labels


def extension_source_from_payload(payload: dict) -> dict:
    metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
    source_url = clean_extension_text(payload.get("url") or metadata.get("url"), 2000)
    pdf_candidates = []
    for value in payload.get("pdfCandidates") or metadata.get("pdfCandidates") or []:
        candidate = clean_extension_text(value, 2000)
        if candidate and candidate not in pdf_candidates:
            pdf_candidates.append(candidate)
    doi = extract_doi_from_values(
        payload.get("doi"),
        metadata.get("doi"),
        metadata.get("citation_doi"),
        source_url,
        payload.get("title"),
    )
    return {
        "title": clean_extension_title(payload.get("title") or metadata.get("title") or metadata.get("citation_title"), clean_extension_text(payload.get("journal") or metadata.get("citation_journal_title"))),
        "authors": normalize_author_list(payload.get("authors") or metadata.get("authors") or metadata.get("citation_authors")),
        "journal": clean_extension_text(payload.get("journal") or metadata.get("journal") or metadata.get("citation_journal_title"), 1000),
        "year": parse_year(payload.get("year") or metadata.get("year") or metadata.get("citation_publication_date")),
        "doi": doi,
        "url": source_url,
        "volume": clean_extension_text(payload.get("volume") or metadata.get("volume") or metadata.get("citation_volume"), 100),
        "issue": clean_extension_text(payload.get("issue") or metadata.get("issue") or metadata.get("citation_issue"), 100),
        "pages": clean_extension_text(payload.get("pages"), 200) or clean_extension_text(metadata.get("pages"), 200) or clean_extension_text(metadata.get("citation_article_number"), 200),
        "publisher": clean_extension_text(payload.get("publisher") or metadata.get("publisher") or metadata.get("citation_publisher"), 1000),
        "abstract": clean_extension_text(payload.get("abstract") or metadata.get("abstract") or metadata.get("description"), 10000),
        "pdfCandidates": pdf_candidates,
        "rawMetadata": metadata,
    }


def relative_candidate_url(base_url: str, candidate_url: str) -> str:
    candidate = clean_extension_text(candidate_url, 2000)
    if not candidate:
        return ""
    return urljoin(base_url or "", candidate)


def is_public_http_url(value: str) -> bool:
    try:
        parsed = urlparse(value or "")
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.port not in (None, 80, 443)):
            return False
        addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
        ips = [ipaddress.ip_address(entry[4][0]) for entry in addresses]
        return bool(ips) and all(ip.is_global and not ip.is_multicast for ip in ips)
    except (OSError, ValueError):
        return False


class _PublicPdfRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_public_http_url(newurl):
            raise ValueError("Unsupported PDF redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_pdf_candidate(url: str) -> tuple[bytes | None, str]:
    if not is_public_http_url(url):
        return None, "unsupported_url"
    request = Request(
        url,
        headers={
            "Accept": "application/pdf,*/*;q=0.8",
            "User-Agent": "bunken-extension/1.0",
        },
        method="GET",
    )
    try:
        with build_opener(_PublicPdfRedirects()).open(request, timeout=15) as response:
            content_length = int(response.headers.get("content-length") or "0")
            if content_length and content_length > MAX_EXTENSION_PDF_BYTES:
                return None, "too_large"
            chunks = []
            total = 0
            while True:
                chunk = response.read(1024 * 256)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_EXTENSION_PDF_BYTES:
                    return None, "too_large"
                chunks.append(chunk)
            data = b"".join(chunks)
            if not data.startswith(b"%PDF-"):
                return None, "not_pdf"
            return data, "ok"
    except HTTPError as error:
        return None, "restricted" if error.code in (401, 403) else "fetch_failed"
    except (OSError, ValueError):
        return None, "fetch_failed"


def storage_upload(path: str, body: bytes, content_type: str, context: dict[str, str]) -> None:
    if not SUPABASE_URL:
        raise RuntimeError("SUPABASE_URL is required for Storage upload")
    auth = supabase_request_auth(context)
    api_key = auth["api_key"] or SUPABASE_PUBLIC_KEY or SUPABASE_ADMIN_KEY
    bearer_token = auth["bearer_token"] or (SUPABASE_ADMIN_KEY if SUPABASE_ADMIN_KEY.startswith("eyJ") else "")
    url = f"{SUPABASE_URL}/storage/v1/object/{PDF_STORAGE_BUCKET}/{quote(path, safe='/')}"
    headers = {
        "apikey": api_key,
        "Authorization": f"Bearer {bearer_token or api_key}",
        "Content-Type": content_type,
        "x-upsert": "false",
    }
    request = Request(url, data=body, headers=headers, method="POST")
    try:
        with urlopen(request, timeout=30) as response:
            response.read()
    except HTTPError as error:
        error_body = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Storage upload failed: {error.code} {error_body}") from error


def make_extension_pdf_storage_path(user_id: str, item_id: str, source_url: str) -> str:
    parsed = urlparse(source_url or "")
    filename = Path(unquote(parsed.path or "paper.pdf")).name or "paper.pdf"
    filename = re.sub(r"[^A-Za-z0-9._-]+", "_", filename).strip("._") or "paper.pdf"
    if not filename.lower().endswith(".pdf"):
        filename = f"{filename}.pdf"
    return f"{user_id}/pdfs/{uuid.uuid4().hex}-{item_id[:8]}-{filename[:-4][:116]}.pdf"

def extract_supabase_ref_from_url(url: str) -> str:
    hostname = urlparse(url or "").hostname or ""
    if hostname.endswith(".supabase.co"):
        return hostname.split(".", maxsplit=1)[0]
    return ""


def is_supabase_access_token(token: str) -> bool:
    payload = decode_jwt_payload_unverified(token)
    issuer = payload.get("iss", "") or ""
    return bool(
        token
        and issuer
        and extract_supabase_ref_from_url(issuer)
        == extract_supabase_ref_from_url(SUPABASE_URL)
    )


def debug_endpoints_enabled() -> bool:
    return DEBUG_ENDPOINTS_ENABLED


def build_auth_diagnostics(req) -> dict:
    token = extract_bearer_token(req)
    payload = decode_jwt_payload_unverified(token)
    issuer = payload.get("iss", "") or ""
    custom_token = (req.headers.get("x-bunken-access-token") or "").strip()
    return {
        "supabaseUrlHost": urlparse(SUPABASE_URL).hostname or "",
        "supabaseUrlRef": extract_supabase_ref_from_url(SUPABASE_URL),
        "hasSupabaseAnonKey": bool(os.getenv("SUPABASE_ANON_KEY")),
        "hasSupabasePublishableKey": bool(os.getenv("SUPABASE_PUBLISHABLE_KEY")),
        "hasSupabaseServiceRoleKey": bool(os.getenv("SUPABASE_SERVICE_ROLE_KEY")),
        "hasSupabaseKey": bool(os.getenv("SUPABASE_KEY")),
        "publicKeySource": (
            "SUPABASE_PUBLISHABLE_KEY"
            if os.getenv("SUPABASE_PUBLISHABLE_KEY")
            else "SUPABASE_ANON_KEY"
            if os.getenv("SUPABASE_ANON_KEY")
            else "SUPABASE_ADMIN_KEY"
            if SUPABASE_ADMIN_KEY
            else ""
        ),
        "adminKeySource": (
            "SUPABASE_KEY"
            if os.getenv("SUPABASE_KEY")
            else "SUPABASE_SERVICE_ROLE_KEY"
            if os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            else ""
        ),
        "tokenPresent": bool(token),
        "customTokenPresent": bool(custom_token),
        "authorizationHeaderPresent": bool(req.headers.get("authorization", "")),
        "tokenIssuer": issuer,
        "tokenIssuerRef": extract_supabase_ref_from_url(issuer),
        "tokenRole": payload.get("role", ""),
        "tokenSubjectPresent": bool(payload.get("sub")),
    }


def load_sample_papers() -> list[PaperSummary]:
    if not SAMPLE_DATA_PATH.exists():
        return []
    items = json.loads(SAMPLE_DATA_PATH.read_text(encoding="utf-8"))
    return [paper_from_mapping(item) for item in items]


def use_supabase() -> bool:
    return bool(SUPABASE_URL and (SUPABASE_PUBLIC_KEY or SUPABASE_ADMIN_KEY))


def use_sqlite() -> bool:
    return DB_PATH.exists()


def get_connection() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def paper_from_mapping(item: dict) -> PaperSummary:
    return PaperSummary(
        id=str(item.get("id", "")),
        title=item.get("title", "") or "",
        authors=item.get("authors", "") or "",
        journal=item.get("journal", "") or "",
        year=int(item.get("year", 0) or 0),
        doi=item.get("doi"),
        volume=item.get("volume", "") or "",
        issue=item.get("issue", "") or "",
        pages=item.get("pages", "") or "",
        publisher=item.get("publisher", "") or "",
        item_type=item.get("item_type", "") or "journalArticle",
    )


def extract_bearer_token(req) -> str:
    custom_token = (req.headers.get("x-bunken-access-token") or "").strip()
    if is_supabase_access_token(custom_token):
        return custom_token

    auth_header = req.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if is_supabase_access_token(token):
            return token
    return ""


def extract_header_context(req) -> dict[str, str]:
    user_id = (req.headers.get("x-bunken-user-id") or "").strip()
    if not user_id:
        return {}
    return {
        "access_token": "",
        "userId": user_id,
        "email": (req.headers.get("x-bunken-email") or "").strip(),
        "username": (req.headers.get("x-bunken-username") or "").strip() or DEFAULT_USERNAME,
    }


def request_supabase(
    path: str,
    method: str = "GET",
    query_params: dict[str, str] | None = None,
    json_body: dict | list | None = None,
    bearer_token: str | None = None,
    api_key: str | None = None,
    prefer: str | None = None,
) -> dict | list[dict]:
    query_string = ""
    if query_params:
        query_string = f"?{urlencode(query_params, safe='(),.*')}"
    url = f"{SUPABASE_URL}{path}{query_string}"
    body = None
    resolved_api_key = api_key or SUPABASE_PUBLIC_KEY or SUPABASE_ADMIN_KEY
    headers = {
        "apikey": resolved_api_key,
        "Accept": "application/json",
    }
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"
    elif api_key == SUPABASE_ADMIN_KEY and SUPABASE_ADMIN_KEY.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {SUPABASE_ADMIN_KEY}"
    if prefer:
        headers["Prefer"] = prefer
    if json_body is not None:
        body = json.dumps(json_body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = Request(url, data=body, headers=headers, method=method)

    try:
        with urlopen(request, timeout=15) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except HTTPError as error:
        error_body = error.read().decode("utf-8", errors="replace")
        if is_supabase_auth_error(error.code, error_body):
            raise PermissionError("Authentication expired") from error
        raise RuntimeError(f"Supabase request failed: {error.code} {error_body}") from error


def is_supabase_auth_error(status_code: int, body: str) -> bool:
    if status_code not in {401, 403}:
        return False
    lowered = str(body or "").lower()
    return any(marker in lowered for marker in SUPABASE_AUTH_ERROR_MARKERS)


def is_missing_metadata_column_error(error: Exception) -> bool:
    error_text = str(error).lower()
    if "could not find" not in error_text and "column" not in error_text:
        return False
    return any(
        column in error_text
        for column in ("volume", "issue", "pages", "publisher", "item_type")
    )


def login_with_password(email: str, password: str) -> dict:
    if not use_supabase():
        raise RuntimeError("SUPABASE_URL and SUPABASE_PUBLIC_KEY are required for login")
    return request_supabase(
        "/auth/v1/token",
        method="POST",
        query_params={"grant_type": "password"},
        json_body={"email": email, "password": password},
        api_key=SUPABASE_PUBLIC_KEY,
    )


def refresh_access_token(refresh_token: str) -> dict:
    normalized_token = clean_extension_text(refresh_token, 4000)
    if not use_supabase():
        raise RuntimeError("SUPABASE_URL and SUPABASE_PUBLIC_KEY are required for token refresh")
    if not normalized_token:
        raise PermissionError("refreshToken is required")
    return request_supabase(
        "/auth/v1/token",
        method="POST",
        query_params={"grant_type": "refresh_token"},
        json_body={"refresh_token": normalized_token},
        api_key=SUPABASE_PUBLIC_KEY,
    )


def fetch_user_from_token(access_token: str) -> dict:
    if not access_token:
        raise RuntimeError("Missing access token")
    return request_supabase("/auth/v1/user", bearer_token=access_token, api_key=SUPABASE_PUBLIC_KEY)


def build_context_from_token(access_token: str) -> dict[str, str]:
    user = fetch_user_from_token(access_token)
    user_metadata = user.get("user_metadata") or {}
    email = user.get("email") or ""
    username = (
        user_metadata.get("username")
        or (email.split("@", maxsplit=1)[0] if email and "@" in email else "")
        or DEFAULT_USERNAME
    )
    return {
        "access_token": access_token,
        "userId": str(user["id"]),
        "email": email,
        "username": username,
    }


def build_default_context() -> dict[str, str]:
    if DEFAULT_USER_ID and not use_supabase():
        return {
            "access_token": "",
            "userId": DEFAULT_USER_ID,
            "email": DEFAULT_EMAIL,
            "username": DEFAULT_USERNAME,
        }
    return {
        "access_token": "",
        "userId": "",
        "email": "",
        "username": DEFAULT_USERNAME,
    }


def resolve_request_context(req) -> dict[str, str]:
    token = extract_bearer_token(req)
    if token and use_supabase():
        return build_context_from_token(token)
    if not use_supabase():
        header_context = extract_header_context(req)
        if header_context:
            return header_context
    return build_default_context()


def supabase_request_auth(context: dict[str, str]) -> dict[str, str | None]:
    access_token = context.get("access_token") or ""
    if access_token:
        return {"api_key": SUPABASE_PUBLIC_KEY, "bearer_token": access_token}
    return {"api_key": SUPABASE_ADMIN_KEY, "bearer_token": None}


def fetch_reference_ids_for_tag(context: dict[str, str], tag_name: str) -> set[str]:
    normalized = (tag_name or "").strip()
    if not normalized or not use_supabase():
        return set()
    user_id = context.get("userId", "")
    auth = supabase_request_auth(context)
    tags = request_supabase(
        "/rest/v1/tags",
        query_params={"select": "id", "user_id": f"eq.{user_id}", "name": f"ilike.*{normalized}*"},
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    tag_ids = [str(row["id"]) for row in tags or [] if row.get("id")]
    if not tag_ids:
        return set()
    tag_csv = ",".join(tag_ids)
    paper_tags = request_supabase(
        "/rest/v1/paper_tags",
        query_params={"select": "paper_id", "tag_id": f"in.({tag_csv})"},
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    item_tags = request_supabase(
        "/rest/v1/item_tags",
        query_params={"select": "item_id", "tag_id": f"in.({tag_csv})"},
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    ids = {str(row.get("paper_id")) for row in paper_tags or [] if row.get("paper_id")}
    ids.update(str(row.get("item_id")) for row in item_tags or [] if row.get("item_id"))
    return ids


def fetch_reference_ids_for_collection(context: dict[str, str], collection_name: str) -> set[str]:
    normalized = (collection_name or "").strip()
    if not normalized or not use_supabase():
        return set()
    user_id = context.get("userId", "")
    auth = supabase_request_auth(context)
    collections = request_supabase(
        "/rest/v1/collections",
        query_params={"select": "id", "user_id": f"eq.{user_id}", "name": f"ilike.*{normalized}*"},
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    collection_ids = [str(row["id"]) for row in collections or [] if row.get("id")]
    if not collection_ids:
        return set()
    collection_csv = ",".join(collection_ids)
    paper_links = request_supabase(
        "/rest/v1/collection_papers",
        query_params={"select": "paper_id", "collection_id": f"in.({collection_csv})"},
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    item_links = request_supabase(
        "/rest/v1/collection_items",
        query_params={"select": "item_id", "collection_id": f"in.({collection_csv})"},
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    ids = {str(row.get("paper_id")) for row in paper_links or [] if row.get("paper_id")}
    ids.update(str(row.get("item_id")) for row in item_links or [] if row.get("item_id"))
    return ids


def search_user_papers(
    context: dict[str, str],
    query: str,
    tag: str = "",
    collection: str = "",
) -> list[PaperSummary]:
    user_id = context.get("userId", "")

    if use_supabase():
        if not user_id or not context.get("access_token"):
            raise PermissionError("Authentication required")
        normalized_query = (query or "").strip()
        params = {
            "select": PAPER_SELECT_COLUMNS,
            "user_id": f"eq.{user_id}",
            "order": "display_order.asc.nullslast,id.asc",
        }
        if normalized_query:
            escaped_query = normalized_query.replace("%", r"\%").replace(",", r"\,")
            or_parts = [
                f"title.ilike.*{escaped_query}*",
                f"authors.ilike.*{escaped_query}*",
                f"journal.ilike.*{escaped_query}*",
                f"doi.ilike.*{escaped_query}*",
            ]
            if normalized_query.isdigit():
                or_parts.append(f"year.eq.{normalized_query}")
            params["or"] = f"({','.join(or_parts)})"
        auth = supabase_request_auth(context)
        try:
            rows = request_supabase(
                "/rest/v1/paper_items_view",
                query_params=params,
                bearer_token=auth["bearer_token"],
                api_key=auth["api_key"],
            )
        except RuntimeError as error:
            if not is_missing_metadata_column_error(error):
                raise
            params["select"] = LEGACY_PAPER_SELECT_COLUMNS
            rows = request_supabase(
                "/rest/v1/paper_items_view",
                query_params=params,
                bearer_token=auth["bearer_token"],
                api_key=auth["api_key"],
            )
        allowed_ids = None
        if tag:
            allowed_ids = fetch_reference_ids_for_tag(context, tag)
        if collection:
            collection_ids = fetch_reference_ids_for_collection(context, collection)
            allowed_ids = collection_ids if allowed_ids is None else allowed_ids & collection_ids
        if allowed_ids is not None:
            rows = [row for row in rows if str(row.get("id")) in allowed_ids]
        return [paper_from_mapping(row) for row in rows if row.get("status") != TRASH_STATUS]

    if use_sqlite():
        normalized_query = f"%{(query or '').strip()}%"
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT id, title, authors, journal, year, doi
                FROM papers
                WHERE user_id = ?
                  AND (
                    ? = '%%'
                    OR title LIKE ?
                    OR authors LIKE ?
                    OR journal LIKE ?
                  )
                ORDER BY COALESCE(display_order, id)
                """,
                (user_id or "1", normalized_query, normalized_query, normalized_query, normalized_query),
            ).fetchall()
        return [
            PaperSummary(
                id=str(row["id"]),
                title=row["title"] or "",
                authors=row["authors"] or "",
                journal=row["journal"] or "",
                year=int(row["year"] or 0),
                doi=row["doi"],
            )
            for row in rows
        ]

    normalized_query = (query or "").strip().lower()
    papers = load_sample_papers()
    if not normalized_query:
        return papers
    return [
        paper
        for paper in papers
        if normalized_query in paper.title.lower()
        or normalized_query in paper.authors.lower()
        or normalized_query in paper.journal.lower()
    ]


def fetch_papers_by_ids(context: dict[str, str], paper_ids: list[str]) -> list[PaperSummary]:
    if not paper_ids:
        return []

    if len(paper_ids) > 100:
        return [
            paper
            for start in range(0, len(paper_ids), 100)
            for paper in fetch_papers_by_ids(context, paper_ids[start:start + 100])
        ]
    user_id = context.get("userId", "")
    csv_ids = ",".join(paper_ids)

    if use_supabase():
        if not user_id or not context.get("access_token"):
            raise PermissionError("Authentication required")
        auth = supabase_request_auth(context)
        params = {
            "select": PAPER_SELECT_COLUMNS,
            "user_id": f"eq.{user_id}",
            "id": f"in.({csv_ids})",
        }
        try:
            rows = request_supabase(
                "/rest/v1/paper_items_view",
                query_params=params,
                bearer_token=auth["bearer_token"],
                api_key=auth["api_key"],
            )
        except RuntimeError as error:
            if not is_missing_metadata_column_error(error):
                raise
            params["select"] = LEGACY_PAPER_SELECT_COLUMNS
            rows = request_supabase(
                "/rest/v1/paper_items_view",
                query_params=params,
                bearer_token=auth["bearer_token"],
                api_key=auth["api_key"],
            )
        by_id = {str(row["id"]): paper_from_mapping(row) for row in rows if row.get("status") != TRASH_STATUS}
        return [by_id[paper_id] for paper_id in paper_ids if paper_id in by_id]

    if use_sqlite():
        placeholders = ",".join("?" for _ in paper_ids)
        params = [user_id or "1", *paper_ids]
        with get_connection() as connection:
            rows = connection.execute(
                f"""
                SELECT id, title, authors, journal, year, doi
                FROM papers
                WHERE user_id = ?
                  AND id IN ({placeholders})
                """,
                params,
            ).fetchall()
        by_id = {
            str(row["id"]): PaperSummary(
                id=str(row["id"]),
                title=row["title"] or "",
                authors=row["authors"] or "",
                journal=row["journal"] or "",
                year=int(row["year"] or 0),
                doi=row["doi"],
            )
            for row in rows
        }
        return [by_id[paper_id] for paper_id in paper_ids if paper_id in by_id]

    by_id = {paper.id: paper for paper in load_sample_papers()}
    return [by_id[paper_id] for paper_id in paper_ids if paper_id in by_id]



def _active_extension_matches(matches):
    active = [row for row in matches if row.get("status") != TRASH_STATUS]
    if matches and not active:
        raise ValueError("この文献はゴミ箱にあります。bunkenで復元してからページ情報を更新してください。")
    return active


def find_existing_extension_item(context: dict[str, str], source: dict) -> dict | None:
    if not use_supabase():
        return None
    user_id = context.get("userId", "")
    auth = supabase_request_auth(context)
    doi = normalize_doi(source.get("doi")).casefold()
    # For the interactive flow, check all DOI prefixes in one round trip.
    doi_filters = [f"*{doi.rstrip('+')}*"] if doi and source.get("reviewed") else doi_lookup_values(doi)
    for doi_value in doi_filters:
        rows = request_supabase(
            "/rest/v1/paper_items_view",
            query_params={
                "select": EXTENSION_PAPER_SELECT_COLUMNS,
                "user_id": f"eq.{user_id}",
                "doi": f"ilike.{doi_value}",
                "limit": "100",
            },
            bearer_token=auth["bearer_token"],
            api_key=auth["api_key"],
        )
        matches = _active_extension_matches([
            row for row in rows or [] if normalize_doi(row.get("doi")).casefold() == doi
        ])
        if len(matches) > 1 or len(rows or []) >= 100:
            raise ValueError("同じDOIが複数登録されています。bunkenの重複確認を開いてください。")
        if matches:
            return matches[0]

    title_key = normalize_title_key(source.get("title"))
    if not title_key or not source.get("year"):
        return None
    params = {
        "select": EXTENSION_PAPER_SELECT_COLUMNS,
        "user_id": f"eq.{user_id}",
        "title": f"ilike.{source.get('title')}",
        "limit": "20",
    }
    if source.get("year"):
        params["year"] = f"eq.{source['year']}"
    rows = request_supabase(
        "/rest/v1/paper_items_view",
        query_params=params,
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    matches = [
        row for row in rows or []
        if normalize_title_key(row.get("title")) == title_key
        and not (doi and normalize_doi(row.get("doi")))
    ]
    matches = _active_extension_matches(matches)
    if len(matches) > 1:
        raise ValueError("同名・同年の文献が複数あります。DOIを確認してください。")
    return matches[0] if matches else None


def get_next_extension_display_order(context: dict[str, str]) -> int:
    user_id = context.get("userId", "")
    auth = supabase_request_auth(context)
    try:
        rows = request_supabase(
            "/rest/v1/paper_items_view",
            query_params={
                "select": "display_order",
                "user_id": f"eq.{user_id}",
                "order": "display_order.desc.nullslast",
                "limit": "1",
            },
            bearer_token=auth["bearer_token"],
            api_key=auth["api_key"],
        )
    except Exception:
        return 1
    if not rows:
        return 1
    try:
        return int(rows[0].get("display_order") or 0) + 1
    except (TypeError, ValueError):
        return 1


def create_extension_item(context: dict[str, str], source: dict) -> dict | None:
    user_id = context.get("userId", "")
    auth = supabase_request_auth(context)
    display_order = get_next_extension_display_order(context)
    payload = {
        "user_id": user_id,
        "item_type": "journalArticle",
        "title": source.get("title") or "Untitled paper",
        "publication_title": source.get("journal") or "",
        "year": source.get("year"),
        "doi": source.get("doi") or None,
        "url": source.get("url") or None,
        "abstract_note": source.get("abstract") or None,
        "extra": {
            "created_by": "chrome_extension",
            "source_url": source.get("url") or "",
            "pdf_candidates": source.get("pdfCandidates") or [],
            "legacy_display_order": str(display_order),
        },
    }
    if source.get("reviewed"):
        # A shared primary key makes simultaneous creates converge across API workers.
        identity = normalize_doi(source.get("doi")).casefold() or (
            f"title:{normalize_title_key(source.get('title'))}:{source.get('year') or ''}"
        )
        payload["id"] = str(uuid.uuid5(uuid.NAMESPACE_URL, f"bunken:extension:{user_id}:{identity}"))
    for field in ("volume", "issue", "pages", "publisher"):
        if source.get(field):
            payload[field] = source[field]
    rows = request_supabase(
        "/rest/v1/items",
        method="POST",
        json_body=payload,
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
        prefer="resolution=ignore-duplicates,return=representation" if source.get("reviewed") else "return=representation",
    )
    if not rows:
        return None
    item = rows[0]
    creator_rows = [
        {
            "item_id": item["id"],
            "creator_type": "author",
            "literal_name": author,
            "position": index,
        }
        for index, author in enumerate(source.get("authors") or [], start=1)
    ]
    if source.get("authorDetails"):
        creator_rows = [
            {"item_id": item["id"], "creator_type": "author", "position": index,
             "first_name": author.get("given") or None, "last_name": author.get("family") or None,
             "literal_name": author.get("literal") or None}
            for index, author in enumerate(source["authorDetails"], start=1)
        ]
    if creator_rows:
        try:
            request_supabase(
                "/rest/v1/creators", method="POST", json_body=creator_rows,
                bearer_token=auth["bearer_token"], api_key=auth["api_key"], prefer="return=minimal",
            )
        except (RuntimeError, OSError):
            if not source.get("reviewed"):
                raise
            item["authorWarning"] = True
    return item


def create_extension_attachment(context: dict[str, str], item_id: str, storage_path: str, pdf_url: str, kind="pdf") -> None:
    user_id = context.get("userId", "")
    auth = supabase_request_auth(context)
    request_supabase(
        "/rest/v1/attachments",
        method="POST",
        json_body={
            "item_id": item_id,
            "user_id": user_id,
            "kind": kind,
            "storage_path": storage_path,
            "filename": Path(urlparse(pdf_url).path).name or "paper.pdf",
            "content_type": "application/pdf",
            "title": "Supporting Information" if kind == "supporting" else "PDF from Chrome extension",
        },
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
        prefer="return=minimal",
    )


def _require_extension_auth(context):
    if not context.get("userId") or not context.get("access_token"):
        raise PermissionError("Authentication required")
    if not use_supabase():
        raise RuntimeError("Supabase is required for Chrome extension saves")


def _extension_options(context, table, columns, order):
    return request_supabase(
        f"/rest/v1/{table}",
        query_params={"select": columns, "user_id": f"eq.{context['userId']}", "order": order},
        **supabase_request_auth(context),
    )


def _reviewed_source(payload):
    # No URL or original meta-tag fallback: clearing a field in the editor is intentional.
    raw = {key: payload.get(key) for key in (
        "title", "authors", "journal", "year", "volume", "issue", "pages", "publisher", "abstract"
    )}
    source = extension_source_from_payload(raw)
    source["reviewed"] = True
    source["url"] = clean_extension_text(payload.get("url"))
    source["doi"] = normalize_doi(payload.get("doi"))
    if source["doi"] and not DOI_PATTERN.fullmatch(source["doi"]):
        raise ValueError("DOIの形式を確認してください。")
    if not source["title"]:
        raise ValueError("タイトルを入力してください。")
    if raw["year"] and not source["year"]:
        raise ValueError("年は西暦4桁で入力してください。")
    authors = payload.get("authors") or []
    if not isinstance(authors, list) or not all(isinstance(name, str) for name in authors):
        raise ValueError("著者を確認してください。")
    source["authors"] = [name for value in authors if (name := clean_extension_text(value, 300))]
    # Keep structured family names only where the displayed name still matches.
    by_name = {}
    for person in payload.get("authorDetails") or []:
        if not isinstance(person, dict):
            continue
        family = clean_extension_text(person.get("family"), 300)
        given = clean_extension_text(person.get("given"), 300)
        if family:
            by_name[f"{given} {family}".strip()] = {"family": family, "given": given}
    source["authorDetails"] = [by_name.get(name, {"literal": name}) for name in source["authors"]]
    return source


def preview_extension_paper(context: dict, payload: dict) -> dict:
    _require_extension_auth(context)
    source = _reviewed_source(payload) if payload.get("reviewed") else extension_source_from_payload(payload)
    lookup = not payload.get("reviewed") or payload.get("lookup") is True
    metadata = fetch_crossref_metadata(source["doi"]) if lookup and source["doi"] else {}
    source = merge_extension_metadata(source, metadata)
    if not source.get("title") and not source.get("doi"):
        raise ValueError("書誌情報を取得できませんでした。")
    source["reviewed"] = True
    existing = find_existing_extension_item(context, source)
    preview = {key: source.get(key) for key in (
        "title", "authors", "authorDetails", "journal", "year", "doi", "volume", "issue", "pages", "publisher", "abstract"
    )}
    match = None
    if existing:
        match = {
            "itemId": str(existing["item_id"]), "title": existing.get("title"), "doi": existing.get("doi"),
            "by": "doi" if source["doi"] and existing.get("doi") else "titleYear",
            "hasPdf": bool(existing.get("pdf_path")), "hasSupporting": bool(existing.get("supporting_path")),
            "fields": {key: existing.get(key) for key in (
                "title", "authors", "journal", "year", "doi", "volume", "issue", "pages", "publisher"
            )},
        }
    return {
        "preview": preview, "verified": bool(metadata), "existing": match,
        "missingMetadata": extension_missing_metadata_fields(source),
        "collections": _extension_options(context, "collections", "id,name,parent_id", "sort_order.asc,name.asc"),
        "tags": [row["name"] for row in _extension_options(context, "tags", "name", "name.asc")],
    }


def _validate_classification(context, payload):
    collection_id = payload.get("collectionId") or ""
    if collection_id:
        try:
            collection_id = str(uuid.UUID(str(collection_id)))
        except ValueError:
            raise ValueError("コレクションを選び直してください。") from None
        rows = request_supabase(
            "/rest/v1/collections",
            query_params={"select": "id", "id": f"eq.{collection_id}", "user_id": f"eq.{context['userId']}"},
            **supabase_request_auth(context),
        )
        if not rows:
            raise ValueError("保存先が見つかりません。コレクションを選び直してください。")
    tags = payload.get("tags") or []
    if not isinstance(tags, list) or len(tags) > 30 or any(
        not isinstance(tag, str) or len(tag) > 100 or not tag.strip() for tag in tags
    ):
        raise ValueError("タグは各100文字以内で30個まで指定できます。")
    return collection_id, list(dict.fromkeys(tag.strip() for tag in tags))


def _classify_extension_item(context, item_id, collection_id, tags):
    # Additive only. Never replace existing memberships or remove a tag.
    auth = supabase_request_auth(context)
    prefer = "resolution=ignore-duplicates,return=minimal"
    if collection_id:
        request_supabase(
            "/rest/v1/collection_items", method="POST",
            json_body={"collection_id": collection_id, "item_id": item_id}, prefer=prefer, **auth,
        )
    if tags:
        request_supabase(
            "/rest/v1/tags", method="POST", query_params={"on_conflict": "user_id,name"},
            json_body=[{"user_id": context["userId"], "name": name} for name in tags],
            prefer=prefer, **auth,
        )
        ids = {row["name"]: str(row["id"]) for row in _extension_options(context, "tags", "id,name", "name.asc")}
        if not all(name in ids for name in tags):
            raise ValueError("タグを確認できませんでした。")
        request_supabase(
            "/rest/v1/item_tags", method="POST",
            json_body=[{"item_id": item_id, "tag_id": ids[name]} for name in tags],
            prefer=prefer, **auth,
        )


def _save_extension_file(context, item_id, kind, candidates, already_attached):
    result = {"saved": False, "storagePath": "", "sourceUrl": "", "reason": "no_candidate"}
    if not candidates:
        return result
    if already_attached:
        return {**result, "reason": "already_attached"}
    for candidate in candidates[:5]:
        result["sourceUrl"] = candidate
        try:
            pdf_bytes, reason = fetch_pdf_candidate(candidate)
            if not pdf_bytes:
                result["reason"] = reason
                continue
            path = make_extension_pdf_storage_path(context["userId"], item_id, candidate)
            storage_upload(path, pdf_bytes, "application/pdf", context)
            create_extension_attachment(context, item_id, path, candidate, kind)
            return {**result, "saved": True, "storagePath": path, "reason": "ok"}
        except (ValueError, RuntimeError, OSError):
            # The item may already exist: do not report that the entire save failed.
            return {**result, "reason": "attachment_failed"}
    return result


def save_extension_paper(context: dict[str, str], payload: dict) -> dict:
    _require_extension_auth(context)
    reviewed = payload.get("reviewed") is True
    if reviewed:
        source = _reviewed_source(payload)
        # Only the selected file may be attached. Empty means deliberately unchecked.
        candidates = [payload["pdfUrl"]] if payload.get("pdfUrl") else []
        supporting = [payload["supportingUrl"]] if payload.get("supportingUrl") else []
        if any(not isinstance(url, str) or len(url) > 2000 for url in candidates + supporting):
            raise ValueError("添付ファイルのURLを確認してください。")
        if candidates and candidates == supporting:
            raise ValueError("本文と補足資料には別のPDFを選んでください。")
    else:
        # v0.2.x clients only have a save action, not a reviewed preview.
        source = extension_source_from_payload(payload)
        if source.get("doi"):
            source = merge_extension_metadata(source, fetch_crossref_metadata(source["doi"]))
        if not source.get("title") and not source.get("doi"):
            raise ValueError("title or DOI is required")
        urls = (relative_candidate_url(source["url"], url) for url in source["pdfCandidates"])
        candidates = list(dict.fromkeys(url for url in urls if url))
        supporting = []
    source["pdfCandidates"] = candidates
    existing = find_existing_extension_item(context, source)
    expected = payload.get("existingItemId") if reviewed else None
    if expected and (not existing or str(existing["item_id"]) != str(expected)):
        raise ValueError("登録状況が変わりました。ページ情報を更新してから再確認してください。")
    if expected and not (source["doi"] and normalize_doi(existing.get("doi"))) and payload.get("confirmTitleMatch") is not True:
        raise ValueError("タイトルと年が一致する文献を確認してください。")
    if existing and not expected:
        candidates = []
        supporting = []
        collection_id, tags = "", []
    elif reviewed:
        collection_id, tags = _validate_classification(context, payload)
    else:
        collection_id, tags = "", []

    item = existing or create_extension_item(context, source)
    if not item:
        raise ValueError("別の保存処理と重なりました。ページ情報を更新して登録状況を確認してください。")
    item_id = str(item.get("item_id") or item["id"])
    warnings = []
    if item.get("authorWarning"):
        warnings.append("著者の登録を確認できませんでした。文献詳細で著者を確認してください。")
    classified = False
    if collection_id or tags:
        try:
            _classify_extension_item(context, item_id, collection_id, tags)
            classified = True
        except (ValueError, RuntimeError, OSError):
            warnings.append("分類を完了できませんでした。文献詳細でタグとコレクションを確認してください。")

    return {
        "saved": not bool(existing), "duplicate": bool(existing), "applied": not existing or bool(expected),
        "itemId": item_id, "paperId": str(item["id"]),
        "title": item.get("title") or source.get("title") or "",
        "doi": item.get("doi") or source.get("doi") or "",
        "missingMetadata": extension_missing_metadata_fields(existing or source),
        "pdfCandidates": candidates, "warnings": warnings, "classified": classified,
        "pdf": _save_extension_file(context, item_id, "pdf", candidates, item.get("pdf_path")),
        "supporting": _save_extension_file(context, item_id, "supporting", supporting, item.get("supporting_path")),
    }


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _citation_item_payload(item: dict) -> dict:
    return {
        "paperId": str(item.get("paperId") or ""),
        "locator": item.get("locator") or None,
        "referenceNumber": item.get("referenceNumber"),
    }


def _paper_map_for_ids(context: dict[str, str], paper_ids: list[str]) -> dict[str, PaperSummary]:
    unique_ids = list(dict.fromkeys(str(paper_id) for paper_id in paper_ids if paper_id))
    return {paper.id: paper for paper in fetch_papers_by_ids(context, unique_ids)}


def list_document_citations(context: dict[str, str], word_document_id: str) -> dict:
    user_id = context.get("userId", "")
    if not use_supabase():
        return {"document": None, "citations": []}
    if not user_id or not context.get("access_token"):
        raise PermissionError("Authentication required")
    normalized_document_id = (word_document_id or "").strip()
    if not normalized_document_id:
        raise ValueError("wordDocumentId is required")

    auth = supabase_request_auth(context)
    document_rows = request_supabase(
        "/rest/v1/documents",
        query_params={
            "select": "id,word_document_id,title,citation_style,updated_at",
            "user_id": f"eq.{user_id}",
            "word_document_id": f"eq.{normalized_document_id}",
            "limit": "1",
        },
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    if not isinstance(document_rows, list) or not document_rows:
        return {"document": None, "citations": []}

    document = document_rows[0]
    citation_rows = request_supabase(
        "/rest/v1/document_citations",
        query_params={
            "select": (
                "id,citation_key,word_control_id,citation_items,rendered_text,"
                "context_text,sort_order,updated_at"
            ),
            "document_id": f"eq.{document['id']}",
            "order": "sort_order.asc,created_at.asc",
        },
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
    )
    citation_list = citation_rows if isinstance(citation_rows, list) else []
    paper_ids = []
    for row in citation_list:
        for item in row.get("citation_items") or []:
            paper_id = str(item.get("paperId") or "")
            if paper_id:
                paper_ids.append(paper_id)
    papers_by_id = _paper_map_for_ids(context, paper_ids)

    citations = []
    for row in citation_list:
        items = []
        for item in row.get("citation_items") or []:
            paper_id = str(item.get("paperId") or "")
            paper = papers_by_id.get(paper_id)
            items.append(
                {
                    "paperId": paper_id,
                    "locator": item.get("locator"),
                    "referenceNumber": item.get("referenceNumber"),
                    "paper": paper.to_dict() if paper else None,
                }
            )
        citations.append(
            {
                "citationId": row.get("citation_key") or "",
                "controlId": row.get("word_control_id") or "",
                "renderedText": row.get("rendered_text") or "",
                "contextText": row.get("context_text") or "",
                "sortOrder": row.get("sort_order") or 0,
                "updatedAt": row.get("updated_at") or "",
                "items": items,
            }
        )

    return {
        "document": {
            "id": document.get("id"),
            "wordDocumentId": document.get("word_document_id"),
            "title": document.get("title") or "",
            "style": document.get("citation_style") or "",
            "updatedAt": document.get("updated_at") or "",
        },
        "citations": citations,
    }


def merged_citation_targets(context, missing_ids):
    """Return confirmed merge paths only, never infer a match from titles."""
    if not use_supabase() or not context.get("access_token") or not context.get("userId"):
        return []
    history = request_supabase(
        "/rest/v1/duplicate_merge_backups",
        query_params={
            "select": "duplicate_paper_id,duplicate_item_id,keeper_paper_id,old_title:duplicate_snapshot->>title",
            "user_id": f"eq.{context['userId']}", "order": "created_at.desc", "limit": "1000",
        },
        **supabase_request_auth(context),
    )
    destinations, titles = {}, {}
    for row in history:
        target = str(row.get("keeper_paper_id") or "")
        if not re.fullmatch(r"[\w-]+", target):
            continue
        for key in ("duplicate_paper_id", "duplicate_item_id"):
            old_id = str(row.get(key) or "")
            if old_id:
                destinations.setdefault(old_id, set()).add(target)
                titles.setdefault(old_id, row.get("old_title") or "")

    resolved = {}
    for old_id in missing_ids:
        seen = set()
        target = old_id
        while target not in seen and len(destinations.get(target, ())) == 1:
            seen.add(target)
            target = next(iter(destinations[target]))
        if seen and target not in destinations:
            resolved[old_id] = target
    live = _paper_map_for_ids(context, list(resolved.values()))
    return [
        {"from": key, "to": target, "fromTitle": titles[key], "toTitle": live[target].title}
        for key, target in resolved.items() if target in live
    ]


def sync_document_citations(context: dict[str, str], payload: dict) -> dict:
    user_id = context.get("userId", "")
    if not use_supabase():
        return {"synced": False, "reason": "supabase_not_configured", "citationCount": 0}
    if not user_id or not context.get("access_token"):
        raise PermissionError("Authentication required")

    word_document_id = str(payload.get("wordDocumentId") or "").strip()
    if not word_document_id:
        raise ValueError("wordDocumentId is required")

    citations = payload.get("citations")
    if not isinstance(citations, list) or (not citations and payload.get("allowEmpty") is not True):
        raise ValueError("引用一覧を確認できませんでした。")
    if not all(isinstance(c, dict) for c in citations):
        raise ValueError("引用一覧の形式を確認できませんでした。")
    keys = [str(c.get("citationId") or "") for c in citations]
    if len(set(keys)) != len(keys) or any(not re.fullmatch(r"[\w-]+", key) for key in keys):
        raise ValueError("引用キーが不正または重複しています。")
    for citation in citations:
        items = citation.get("items")
        if not isinstance(items, list) or not items or any(
            not isinstance(item, dict) or not item.get("paperId") for item in items
        ):
            raise ValueError("引用文献を確認できませんでした。")
    ids = {str(item["paperId"]) for citation in citations for item in citation["items"]}
    if ids and ids.difference(_paper_map_for_ids(context, sorted(ids))):
        raise ValueError("取得できない引用文献があります。参考文献を更新して統合先を確認してください。")
    auth = supabase_request_auth(context)
    now = _utc_now_iso()
    document_rows = request_supabase(
        "/rest/v1/documents",
        method="POST",
        query_params={"on_conflict": "user_id,word_document_id"},
        json_body={
            "user_id": user_id,
            "word_document_id": word_document_id,
            "title": str(payload.get("title") or "")[:500],
            "citation_style": str(payload.get("style") or "vancouver"),
            "locale": str(payload.get("locale") or "ja-JP"),
            "updated_at": now,
        },
        bearer_token=auth["bearer_token"],
        api_key=auth["api_key"],
        prefer="resolution=merge-duplicates,return=representation",
    )
    if not isinstance(document_rows, list) or not document_rows:
        raise RuntimeError("Document sync did not return a document row")

    document_id = str(document_rows[0]["id"])
    citation_rows = []
    for index, citation in enumerate(citations):
        citation_key = str(citation.get("citationId") or "").strip()
        if not citation_key:
            continue
        items = [
            _citation_item_payload(item)
            for item in citation.get("items", [])
            if item and item.get("paperId")
        ]
        if not items:
            continue
        citation_rows.append(
            {
                "document_id": document_id,
                "citation_key": citation_key,
                "word_control_id": str(citation.get("controlId") or ""),
                "citation_items": items,
                "rendered_text": str(citation.get("renderedText") or ""),
                "context_text": str(citation.get("contextText") or "")[:2000],
                "sort_order": int(citation.get("sortOrder") or index + 1),
                "updated_at": now,
            }
        )

    if citation_rows:
        request_supabase(
            "/rest/v1/document_citations",
            method="POST",
            query_params={"on_conflict": "document_id,citation_key"},
            json_body=citation_rows,
            bearer_token=auth["bearer_token"],
            api_key=auth["api_key"],
            prefer="resolution=merge-duplicates,return=minimal",
        )

    # Prune only after all current entries were saved successfully.
    obsolete = {"document_id": f"eq.{document_id}", "updated_at": f"lt.{now}"}
    joined_keys = ",".join(keys)
    if len(joined_keys) <= 4000:
        if keys:
            obsolete["citation_key"] = f"not.in.({joined_keys})"
        request_supabase("/rest/v1/document_citations", method="DELETE", query_params=obsolete, **auth)
    else:
        # Splitting a NOT IN filter could delete the other batch's citations.
        # Instead, identify stale rows and delete only their explicit IDs.
        current = set(keys)
        stale = []
        offset = 0
        while True:
            rows = request_supabase(
                "/rest/v1/document_citations",
                query_params={**obsolete, "select": "id,citation_key", "order": "id.asc",
                              "limit": "500", "offset": str(offset)}, **auth,
            )
            if not rows:
                break
            stale.extend(str(row["id"]) for row in rows if row["citation_key"] not in current)
            offset += len(rows)
            if len(rows) < 500:
                break
        for start in range(0, len(stale), 100):
            request_supabase(
                "/rest/v1/document_citations", method="DELETE",
                query_params={**obsolete, "id": f"in.({','.join(stale[start:start + 100])})"}, **auth,
            )

    return {
        "synced": True,
        "documentId": document_id,
        "citationCount": len(citation_rows),
        "syncedAt": now,
    }
