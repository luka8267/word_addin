// Version comparison and user confirmation are independent of Word mutations.
globalThis.bunkenSyncPanel = ({ fetchDocumentCitations, documentRevisions, buildCitationSyncPayload, documentChanged }) => {
  let conflictReview = null;

  function showSync(message, retry = false, review = null) {
    conflictReview = review;
    document.getElementById("sync-note").textContent = message;
    document.getElementById("retry-sync").classList.toggle("hidden", !retry);
    document.getElementById("sync-conflict").classList.toggle("hidden", !review);
    document.getElementById("sync-diff").textContent = review?.diff || "";
    document.getElementById("replace-confirm").checked = false;
  }

  function syncSummary(doc) {
    const last = doc.syncVersion ? new Date(doc.syncVersion).toLocaleString("ja-JP") : "";
    if (doc.syncPending) showSync("未同期です。" + (last ? " 前回の同期 " + last : ""), true);
    else showSync(last ? "最終同期 " + last : "この文書の同期日時は未確認です。");
  }

  async function reviewConflict(doc) {
    const remote = await fetchDocumentCitations(doc.wordDocumentId);
    const absent = remote.document === null && remote.citations?.length === 0;
    const version = absent ? null : remote.document?.updatedAt;
    if ((!absent && !version) || !Array.isArray(remote.citations)) throw documentChanged();
    const local = buildCitationSyncPayload(doc);
    const summary = (title, rows) => title + "（" + rows.length + "件）\n" +
      rows.map((row, index) => (index + 1) + ". " + row.renderedText + " " +
        row.items.map(item => item.paper?.title || doc.paperTitles?.[item.paperId] || item.paperId).join(" / ") +
        " " + (row.contextText || "")).join("\n");
    showSync("同期が競合しました。DBとこの文書の引用を確認してください。", false, {
      version, revision: documentRevisions.get(doc),
      diff: summary(absent ? "DBに記録がありません" : "DB " + version, remote.citations) + "\n\n" + summary("この文書", local.citations),
    });
  }

  function compare(documentState, citationControlIds, remote, info) {
    const controls = new Set(citationControlIds);
    const stateCitations = documentState.citations || [];
    const stateControlIds = new Set(stateCitations.map(function (citation) {
      return String(citation.controlId || "");
    }).filter(Boolean));
    const stateCitationIds = new Set(stateCitations.map(function (citation) {
      return String(citation.citationId || "");
    }).filter(Boolean));
    const dbCitationIds = new Set((remote || []).map(function (citation) {
      return String(citation.citationId || "");
    }).filter(Boolean));
    const issues = [];

    const remoteByKey = new Map(remote.map(row => [String(row.citationId), row]));
    if (documentState.syncPending) {
      issues.push({ type: "pending", message: "未同期の変更があります。再送するか、競合を確認してください。" });
    }
    if (info?.style && info.style !== documentState.style) {
      issues.push({ type: "style", message: "本文とDBの引用様式が一致しません。" });
    }
    stateCitations.forEach(function (citation, index) {
      const row = remoteByKey.get(String(citation.citationId));
      if (row && (String(row.controlId) !== String(citation.controlId) ||
          row.renderedText !== citation.renderedText || row.sortOrder !== index + 1 ||
          citationControlIds[index] !== String(citation.controlId) ||
          row.items?.length !== citation.paperIds.length ||
          row.items?.some((item, i) => String(item.paperId) !== String(citation.paperIds[i]) ||
            (item.locator || "") !== (citation.locator || "")))) {
        issues.push({ type: "changed", message: "本文とDBで引用順・文献・位置・表示が異なります（引用 " + (index + 1) + "）。" });
      }
      if (citation.controlId && !controls.has(String(citation.controlId))) {
        issues.push({
          type: "missing_word_control",
          message: `本文から削除された引用があります: ${citation.renderedText || citation.citationId}`,
        });
      }
      if (citation.citationId && !remoteByKey.has(String(citation.citationId))) {
        issues.push({
          type: "missing_db_citation",
          message: `DBに未同期の引用があります: ${citation.renderedText || citation.citationId}`,
        });
      }
    });

    citationControlIds.forEach(function (controlId) {
      if (!stateControlIds.has(controlId)) {
        issues.push({
          type: "missing_state_citation",
          message: `本文にはありますが、アドイン状態にない引用があります: control ${controlId}`,
        });
      }
    });

    (remote || []).forEach(function (citation) {
      if (citation.citationId && !stateCitationIds.has(String(citation.citationId))) {
        issues.push({
          type: "stale_db_citation",
          message: `DBに古い引用記録があります: ${citation.renderedText || citation.citationId}`,
        });
      } else if (citation.controlId && !controls.has(String(citation.controlId))) {
        issues.push({
          type: "db_missing_word_control",
          message: `DBの引用が本文内に見つかりません: ${citation.renderedText || citation.citationId}`,
        });
      }
    });

    return issues;
  }

  return { showSync, syncSummary, reviewConflict, compare, currentReview: () => conflictReview };
};
