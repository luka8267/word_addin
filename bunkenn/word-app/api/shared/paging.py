"""Stable PostgREST pages. Never assume the configured maximum row count."""


class Page(list):
    def __init__(self, rows, content_range):
        super().__init__(rows)
        total = content_range.rpartition("/")[2]
        self.total = int(total) if total.isdecimal() else None


def read_pages(request, path, query_params, *, start=0, maximum=None, **auth):
    if not query_params.get("order"):
        raise ValueError("Stable ordering is required")
    result = []
    expected_total = None
    while maximum is None or len(result) < maximum:
        size = min(500, maximum - len(result)) if maximum is not None else 500
        offset = start + len(result)
        page = request(path, query_params={**query_params, "offset": str(offset), "limit": str(size)},
                       prefer="count=exact", **auth)
        if not isinstance(page, list):
            raise RuntimeError("一覧の取得結果を確認できません。")
        total = getattr(page, "total", None)
        if isinstance(page, Page) and total is None:
            raise RuntimeError("一覧の総件数を確認できません。")
        if expected_total is not None and total != expected_total:
            raise RuntimeError("取得中に一覧が変わりました。もう一度読み込んでください。")
        expected_total = total
        if not page and total is not None and offset < total:
            raise RuntimeError("一覧の取得が中断されました。")
        result.extend(page)
        if total is not None:
            if start + len(result) >= total:
                break
        elif len(page) < size:
            break
    return result
