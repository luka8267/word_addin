"""Offline compatibility check. Use a sibling bunken checkout, or pass its path."""
import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARED = ROOT / "bunkenn/word-app/api/shared"
LIBRARY = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT.parent / "bunken"


def read(path):
    return path.read_text(encoding="utf-8-sig")


def verify():
    for name in ("doi_utils.py", "apa_document.py"):
        if read(SHARED / name) != read(LIBRARY / name):
            raise SystemExit(f"Shared module differs: {name}")
    if read(ROOT / "tests/doi_cases.json") != read(LIBRARY / "tests/doi_cases.json"):
        raise SystemExit("Different DOI test cases")
    pins = {line for line in read(ROOT / "requirements.txt").splitlines() if line.startswith("citeproc")}
    if len(pins) != 2 or not pins.issubset(read(LIBRARY / "requirements.txt").splitlines()):
        raise SystemExit("Mismatch in citeproc or CSL versions")
    sql = "\n".join(read(path) for path in sorted((LIBRARY / "supabase/migrations").glob("*.sql")))
    for name in ("sync_word_document", "search_word_library", "create_library_item", "add_library_file"):
        if f"function public.{name}(" not in sql or f"/rest/v1/rpc/{name}" not in (
                read(SHARED / "document_sync.py") + read(SHARED / "data_access.py")):
            raise SystemExit(f"Missing database or API contract: {name}")
    source = ast.parse(read(LIBRARY / "app.py"))
    files = next(ast.literal_eval(node.value) for node in source.body if isinstance(node, ast.Assign)
                 and any(isinstance(v, ast.Name) and v.id == "CHROME_EXTENSION_FILES" for v in node.targets))
    for filename in files:
        if not (ROOT / "chrome_extension" / filename).is_file():
            raise SystemExit(f"Missing extension asset: {filename}")
    for name in re.findall(r'<script src="([^"]+\.js)"', read(ROOT / "chrome_extension/popup.html")):
        if name.removeprefix("./") not in files:
            raise SystemExit(f"Extension package omits {name}")
    print("Library/add-in DOI, APA, CSL versions, RPC names and extension package agree.")


if __name__ == "__main__":
    verify()
