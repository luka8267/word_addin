from dataclasses import asdict, dataclass


@dataclass
class PaperSummary:
    id: str
    title: str
    authors: str
    journal: str
    year: int
    doi: str | None = None
    volume: str = ""
    issue: str = ""
    pages: str = ""
    publisher: str = ""
    item_type: str = "journalArticle"

    item_id: str | None = None
    author_list: list[dict] | None = None
    url: str = ""

    def to_dict(self) -> dict:
        result = asdict(self)
        result.pop("author_list")
        result.pop("url")
        return result
