"""Validate an entire Word snapshot before making the single atomic write."""


class SyncConflict(ValueError):
    pass


def sync_parameters(payload, word_id, citations):
    rows = []
    for position, citation in enumerate(citations, 1):
        rows.append({
            "citation_key": str(citation["citationId"]),
            "word_control_id": str(citation.get("controlId") or ""),
            "citation_items": [
                {"paperId": str(item["paperId"]), "locator": item.get("locator") or None,
                 "referenceNumber": item.get("referenceNumber")}
                for item in citation["items"]
            ],
            "rendered_text": str(citation.get("renderedText") or ""),
            "context_text": str(citation.get("contextText") or "")[:2000],
            "sort_order": position,
        })
    return {
        "p_word_id": word_id, "p_title": str(payload.get("title") or "")[:500],
        "p_style": str(payload.get("style") or "vancouver"),
        "p_locale": str(payload.get("locale") or "ja-JP"),
        "p_citations": rows, "p_allow_empty": payload.get("allowEmpty") is True,
        "p_expected": payload.get("expectedVersion") or None,
    }


def save_snapshot(request, auth, params):
    try:
        result = request("/rest/v1/rpc/sync_word_document", method="POST", json_body=params, **auth)
    except RuntimeError as exc:
        if "word_version_conflict" in str(exc):
            raise SyncConflict("他の版が同期されています。DBの引用を確認してから再同期してください。") from exc
        raise
    if not (isinstance(result, dict) and result.get("synced") is True
            and result.get("syncedAt") and result.get("documentId")
            and result.get("citationCount") == len(params["p_citations"])):
        raise RuntimeError("引用の保存結果を確認できません。")
    return result
