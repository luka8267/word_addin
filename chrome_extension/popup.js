const DEFAULT_API_BASE = "https://word-addin-sooty.vercel.app";
const DEFAULT_APP_URL = "https://bunken-h56cct98ayvusf55qxwewt.streamlit.app";
const LATEST_MANIFEST_URL = "https://raw.githubusercontent.com/luka8267/word_addin/main/chrome_extension/manifest.json";
const { DOI_RE, normalizeDoi, unique, isLikelyPaperPayload, isBlockedOrErrorPageTitle, extractFromPage, cleanMetadataText } = typeof module !== "undefined" && module.exports
  ? require("./extractor.js") : globalThis.bunkenPageMetadata;

const $ = (id) => document.getElementById(id);
let currentPayload = null;
let currentReview = null;
let busy = false;
let batch = [];

function absolutizeUrl(baseUrl, candidateUrl) {
  const value = String(candidateUrl || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value, baseUrl || undefined);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch (_error) {
    return "";
  }
}

function buildDerivedPdfCandidates(value, url, doi) {
  const candidates = Array.isArray(value.pdfCandidates)
    ? value.pdfCandidates.map((candidate) => absolutizeUrl(url, candidate))
    : [];
  const parsedUrl = (() => {
    try { return new URL(url); } catch (_error) { return null; }
  })();
  const normalizedDoi = normalizeDoi(doi || value.doi || url);
  if (parsedUrl?.hostname === "pubs.acs.org" && DOI_RE.test(normalizedDoi)) {
    candidates.unshift(`https://pubs.acs.org/doi/pdf/${normalizedDoi}`);
    candidates.unshift(`https://pubs.acs.org/doi/pdfplus/${normalizedDoi}`);
  }
  return unique(candidates);
}

function normalizePayload(payload, tab) {
  const value = payload && typeof payload === "object" ? payload : {};
  const title = String(value.title || tab?.title || "").trim();
  const url = String(value.url || tab?.url || "").trim();
  const metadata = value.metadata && typeof value.metadata === "object" ? value.metadata : {};
  return {
    url,
    title,
    authors: Array.isArray(value.authors) ? value.authors.map(cleanMetadataText).filter(Boolean) : [],
    journal: cleanMetadataText(value.journal),
    year: cleanMetadataText(value.year),
    doi: normalizeDoi(value.doi || ""),
    volume: cleanMetadataText(value.volume) || cleanMetadataText(metadata.volume),
    issue: cleanMetadataText(value.issue) || cleanMetadataText(metadata.issue),
    pages: cleanMetadataText(value.pages) || cleanMetadataText(metadata.pages) || cleanMetadataText(metadata.citation_article_number),
    publisher: cleanMetadataText(value.publisher) || cleanMetadataText(metadata.publisher),
    abstract: String(value.abstract || "").trim(),
    pdfCandidates: buildDerivedPdfCandidates(value, url, value.doi),
    supportingCandidates: unique((value.supportingCandidates || []).map(item => absolutizeUrl(url, item))),
    searchResults: Array.isArray(value.searchResults) ? value.searchResults : null,
    isLikelyPaper: isLikelyPaperPayload({ ...value, url, metadata }),
    metadata,
  };
}

function compareVersions(left, right) {
  const leftParts = String(left || "0").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = String(right || "0").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (leftParts[index] || 0) - (rightParts[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function shouldRefreshAuth(response, result) {
  if (response?.status === 401) return true;
  const errorText = String(result?.error || result?.message || "").toLowerCase();
  return response?.status === 403 && /bad_jwt|invalid jwt|token is expired|jwt expired/.test(errorText);
}

async function checkForUpdate() {
  const currentVersion = chrome.runtime.getManifest().version;
  try {
    const response = await fetch(`${LATEST_MANIFEST_URL}?t=${Date.now()}`, { cache: "no-store" });
    const latest = await response.json();
    const latestVersion = latest?.version || "";
    if (latestVersion && compareVersions(latestVersion, currentVersion) > 0) {
      $("updateNotice").hidden = false;
      $("updateText").textContent = `最新版があります。bunkenアプリから再ダウンロードしてください。現在: ${currentVersion} / 最新: ${latestVersion}`;
    }
  } catch (_error) {
    // Update checks are best-effort; saving papers should keep working offline.
  }
}

function renderVersionLine() {
  const version = chrome.runtime.getManifest().version;
  $("versionLine").textContent = version ? `v${version}` : "";
}

function setAuthenticated(isAuthenticated) {
  $("authPanel").hidden = isAuthenticated;
  $("importPanel").hidden = !isAuthenticated;
  if ($("footer")) $("footer").hidden = !isAuthenticated;
  if ($("logout")) $("logout").hidden = !isAuthenticated;
  $("status").textContent = isAuthenticated ? "ログイン済み" : "未接続";
}

async function getActiveTabPayload() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("No active tab found.");
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["extractor.js"] });
    const injection = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => globalThis.bunkenPageMetadata.extractFromPage(),
    });
    return normalizePayload(injection?.[0]?.result, tab);
  } catch (error) {
    throw new Error("ページ情報を読み取れませんでした。論文ページと拡張機能を再読み込みしてお試しください。");
  }
}

function message(text, kind = "") {
  $("message").textContent = text;
  $("message").dataset.kind = kind;
}

async function perform(action) {
  if (busy) return;
  busy = true;
  for (const id of ["controls", "login", "save", "extract", "logout", "applyEdit", "cancelEdit"]) $(id).disabled = true;
  try {
    await action();
  } catch (error) {
    message(error instanceof TypeError ? "通信できませんでした。ページ情報を更新して登録状況を確認してください。" : error.message, "error");
  } finally {
    busy = false;
    for (const id of ["controls", "login", "extract", "logout", "applyEdit", "cancelEdit"]) $(id).disabled = false;
    updateSave();
  }
}

async function requestApi(action, payload, retry = true) {
  const token = await getAccessToken();
  if (!token) {
    setAuthenticated(false);
    throw new Error("ログインしてください。");
  }
  const response = await fetch(DEFAULT_API_BASE + "/api/addin/extension/" + action, {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (shouldRefreshAuth(response, result)) {
    if (retry && await refreshSession()) return requestApi(action, payload, false);
    await logout();
    throw new Error("ログインの有効期限が切れました。もう一度ログインしてください。");
  }
  if (response.status === 400 && result?.error && /[ぁ-んァ-ン一-龥]/.test(result.error)) {
    throw new Error(result.error);
  }
  if (!response.ok || (action === "preview" ? !result?.preview : !result?.itemId)) {
    throw new Error(action === "preview"
      ? "書誌情報を照合できませんでした。保存せずに停止しました。ページ情報を更新してください。"
      : "保存結果を確認できませんでした。ページ情報を更新して登録状況をご確認ください。");
  }
  return result;
}

function updateSave() {
  const match = currentReview?.existing;
  const wantsChange = $("collection").value || $("tags").value.trim()
    || $("pdfCandidate").value || $("supportingCandidate").value;
  const batchReady = batch.some(row => row.input.checked && !row.input.disabled);
  $("save").disabled = busy || (batch.length ? !batchReady :
    !currentReview || (match && (!wantsChange || (match.by === "titleYear" && !$("confirmMatch").checked))));
  $("openPdf").disabled = !$("pdfCandidate").value;
  $("openSupporting").disabled = !$("supportingCandidate").value;
}

function tagNames() {
  return unique($("tags").value.split(/[,、]/));
}

function renderTags() {
  const names = tagNames();
  const prefix = $("tags").value.split(/[,、]/).at(-1).trim().toLowerCase();
  const candidates = [...$("tagOptions").options].map(o => o.value);
  const filtered = candidates.filter(name => !names.includes(name) && (!prefix || name.toLowerCase().includes(prefix)));
  const buttons = [...names, ...filtered.slice(0, 8)].map(name => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.setAttribute("aria-pressed", String(names.includes(name)));
    button.addEventListener("click", () => {
      const current = tagNames();
      if (current.includes(name)) current.splice(current.indexOf(name), 1);
      else {
        if (prefix && name.toLowerCase().startsWith(prefix) && !candidates.includes(current.at(-1))) current.pop();
        current.push(name);
      }
      $("tags").value = current.join(", ") + (current.length ? ", " : "");
      renderTags();
      updateSave();
    });
    return button;
  });
  $("tagList").replaceChildren(...buttons);
}

function showDestination(review, preserve = false) {
  const oldCollection = preserve ? $("collection").value : "";
  const options = review.collections || [];
  const byId = new Map(options.map(c => [c.id, c.name]));
  $("collection").replaceChildren(new Option("指定なし", ""), ...options.map(c =>
    new Option([byId.get(c.parent_id), c.name].filter(Boolean).join(" / "), c.id)));
  if (byId.has(oldCollection)) $("collection").value = oldCollection;
  if (!preserve) $("tags").value = "";
  $("tagOptions").replaceChildren(...(review.tags || []).map(name => new Option(name, name)));
  renderTags();
  $("destination").hidden = false;
}

function classification() {
  return { collectionId: $("collection").value, tags: tagNames() };
}

function showFileOptions(id, candidates, attached, initial) {
  const select = $(id);
  const empty = attached ? "添付済み" : (candidates.length ? "保存しない" : "候補なし");
  select.replaceChildren(new Option(empty, ""), ...candidates.map((url, index) => {
    const link = new URL(url);
    const filename = link.pathname.split("/").filter(Boolean).pop() || link.hostname;
    const name = filename.length > 27 ? filename.slice(0, 12) + "…" + filename.slice(-12) : filename;
    return new Option((index + 1) + ". " + name + " · " + link.hostname, url);
  }));
  select.disabled = attached || !candidates.length;
  if (!attached && candidates.includes(initial)) select.value = initial;
  select.title = select.value;
}

function compareFields(stored, paper) {
  const labels = { title: "タイトル", authors: "著者", journal: "雑誌名", year: "年", doi: "DOI",
    volume: "巻", issue: "号", pages: "ページ / 論文番号", publisher: "出版社" };
  const format = value => (Array.isArray(value) ? value.join("; ") : String(value ?? "")).trim();
  const rows = [];
  if (stored) {
    for (const [key, label] of Object.entries(labels)) {
      const before = format(stored[key]);
      const after = format(paper[key]);
      if (before === after) continue;
      const row = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = label;
      row.append(name);
      for (const value of [before, after]) {
        const cell = document.createElement("span");
        cell.textContent = value || "未登録";
        row.append(cell);
      }
      rows.push(row);
    }
  }
  $("comparison").hidden = !rows.length;
  $("comparison").open = false;
  $("comparisonTitle").textContent = "登録内容と比較（差異 " + rows.length + "件）";
  const header = document.createElement("div");
  for (const label of ["登録済み", "今回の候補"]) {
    const cell = document.createElement("span");
    cell.textContent = label;
    header.append(cell);
  }
  $("differences").replaceChildren(header, ...rows);
}

function showReview(review, preserve = false) {
  currentReview = review;
  const paper = review.preview;
  const match = review.existing;
  $("preview").hidden = false;
  $("editor").hidden = true;
  $("editActions").hidden = true;
  $("controls").scrollTop = 0;
  $("verification").textContent = review.edited ? "編集済み" : review.verified ? "Crossref 照合済み" :
    paper.doi ? "Crossref 未確認" : "ページから取得";
  $("title").textContent = paper.title || "タイトル未取得";
  $("authors").textContent = (paper.authors || []).join("; ");
  const volume = [paper.volume, paper.issue ? "(" + paper.issue + ")" : ""].join("");
  $("meta").textContent = [paper.journal, paper.year, volume, paper.pages, paper.publisher].filter(Boolean).join(" / ");
  $("doi").textContent = paper.doi ? "DOI: " + paper.doi : "";
  $("missing").textContent = review.missingMetadata?.length ? "未取得: " + review.missingMetadata.join("、") : "";
  $("existing").hidden = !match;
  $("confirmMatch").checked = false;
  compareFields(match?.fields, paper);
  if (match) {
    $("existingLabel").textContent = match.by === "doi" ? "登録済み（DOI一致）" : "登録候補（タイトル・年一致）";
    $("existingTitle").textContent = match.title === paper.title ? "" : [match.title, match.doi].filter(Boolean).join(" / ");
    $("confirmMatchWrap").hidden = match.by === "doi";
  }
  showDestination(review, preserve);
  const papers = currentPayload.pdfCandidates;
  const extras = currentPayload.supportingCandidates;
  const files = unique([...papers, ...extras]);
  const primary = papers.find(url => !extras.includes(url));
  showFileOptions("pdfCandidate", files, match?.hasPdf, preserve ? $("pdfCandidate").value : match ? "" : primary);
  showFileOptions("supportingCandidate", unique([...extras, ...papers]), match?.hasSupporting,
    preserve ? $("supportingCandidate").value : "");
  $("files").hidden = false;
  $("save").hidden = false;
  $("save").textContent = match ? "選んだ添付・分類のみ追加" : "bunken に保存";
  message(match ? "登録済みの書誌情報は変更しません。" : "");
  updateSave();
}

const editFields = ["doi", "title", "authors", "journal", "year", "volume", "issue", "pages", "publisher"];

function editField(key) {
  return $("edit" + key[0].toUpperCase() + key.slice(1));
}

function editReview() {
  for (const key of editFields) {
    const value = currentReview.preview[key];
    editField(key).value = key === "authors" ? (value || []).join("\n") : value || "";
  }
  for (const id of ["preview", "files", "destination", "save"]) $(id).hidden = true;
  $("editor").hidden = false;
  $("editActions").hidden = false;
  $("editTitle").focus();
  message("");
}

async function applyEdit() {
  const old = currentReview.preview;
  const paper = { ...old };
  for (const key of editFields) {
    const value = editField(key).value.trim();
    paper[key] = key === "authors" ? value.split("\n").map(s => s.trim()).filter(Boolean) : value;
  }
  if (!paper.title) throw new Error("タイトルを入力してください。");
  if (paper.year && !/^(19|20)\d{2}$/.test(paper.year)) throw new Error("年は西暦4桁で入力してください。");
  paper.doi = normalizeDoi(paper.doi);
  if (paper.doi && !DOI_RE.test(paper.doi)) throw new Error("DOIの形式を確認してください。");
  const changedDoi = paper.doi.toLowerCase() !== (old.doi || "").toLowerCase();
  if (changedDoi) paper.abstract = "";
  message("登録状況を確認しています…");
  const result = await requestApi("preview", { ...paper, reviewed: true, lookup: changedDoi });
  if (changedDoi) {
    $("pdfCandidate").value = "";
    $("supportingCandidate").value = "";
  }
  showReview({ ...result, edited: !changedDoi }, true);
  if (changedDoi) message("DOIを変更しました。書誌情報と添付先を再確認してください。");
}

async function loadSettings() {
  const values = await chrome.storage.sync.get(["accessToken", "refreshToken", "email"]);
  $("email").value = values.email || "";
  const isAuthenticated = Boolean(values.accessToken || values.refreshToken);
  setAuthenticated(isAuthenticated);
  return isAuthenticated;
}

async function saveSettings() {
  await chrome.storage.sync.set({
    email: $("email").value.trim(),
  });
}

async function refreshSession() {
  const values = await chrome.storage.sync.get(["refreshToken"]);
  const apiBase = DEFAULT_API_BASE;
  const refreshToken = values.refreshToken || "";
  if (!refreshToken) return "";
  const response = await fetch(`${apiBase}/api/addin/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.accessToken) return "";
  await chrome.storage.sync.set({
    accessToken: result.accessToken,
    refreshToken: result.refreshToken || refreshToken,
    email: result.email || $("email").value.trim(),
  });
  setAuthenticated(true);
  return result.accessToken;
}

async function getAccessToken() {
  const values = await chrome.storage.sync.get(["accessToken"]);
  let token = values.accessToken || "";
  if (token) return token;
  token = await refreshSession();
  return token;
}

async function openApp() {
  await saveSettings();
  await chrome.tabs.create({ url: DEFAULT_APP_URL });
}

async function logout() {
  $("password").value = "";
  await chrome.storage.sync.remove(["accessToken", "refreshToken"]);
  currentPayload = null;
  currentReview = null;
  batch = [];
  $("preview").hidden = true;
  $("openPdf").disabled = true;
  setAuthenticated(false);
  $("message").textContent = "ログアウトしました。次回保存時はもう一度ログインしてください。";
}

async function login() {
  await saveSettings();
  const apiBase = DEFAULT_API_BASE;
  const email = $("email").value.trim();
  const password = $("password").value;
  if (!email || !password) {
    $("message").textContent = "メールとパスワードを入力してください。";
    return;
  }
  $("message").textContent = "ログインしています...";
  const response = await fetch(`${apiBase}/api/addin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.accessToken) {
    $("message").textContent = `ログインに失敗しました: ${result.error || response.status}`;
    return;
  }
  $("password").value = "";
  await chrome.storage.sync.set({
    accessToken: result.accessToken,
    refreshToken: result.refreshToken || "",
    email,
  });
  setAuthenticated(true);
  $("message").textContent = "ログインしました。この文献を保存できます。";
  await extract();
}

const fileReasons = {
  restricted: "出版社の認証またはアクセス制限があります",
  too_large: "容量の上限を超えています",
  unsupported_url: "このURLからは取得できません",
  not_pdf: "PDFではないページが返されました",
  fetch_failed: "ダウンロードできませんでした",
  attachment_failed: "添付を確認できませんでした",
  already_attached: "すでに添付されています",
};

async function save() {
  if (batch.length) return processBatch();
  if (!currentReview || !currentPayload?.isLikelyPaper || $("save").hidden) return;
  const pdfUrl = $("pdfCandidate").value;
  const supportingUrl = $("supportingCandidate").value;
  const sameDoi = (currentReview.preview.doi || "").toLowerCase() === currentPayload.doi.toLowerCase();
  if (pdfUrl && pdfUrl === supportingUrl) throw new Error("本文と補足資料には別のPDFを選んでください。");
  message("保存しています…");
  const result = await requestApi("save", {
    ...currentReview.preview, ...classification(), reviewed: true,
    url: currentPayload.url,
    abstract: (sameDoi && currentPayload.abstract) || currentReview.preview.abstract || "",
    existingItemId: currentReview.existing?.itemId || "",
    confirmTitleMatch: $("confirmMatch").checked,
    pdfUrl, supportingUrl,
  });
  const lines = [result.saved ? "文献を保存しました。" :
    result.applied ? "登録済みの文献を確認しました。" : "すでに登録されています。ページ情報を更新してください。"];
  let warning = !result.applied;
  const additions = [];
  for (const [label, file] of [["本文PDF", result.pdf], ["補足資料", result.supporting]]) {
    if (file?.saved) additions.push(label);
    else if (file?.reason && file.reason !== "no_candidate") {
      lines.push(label + ": " + (fileReasons[file.reason] || "保存を確認できませんでした") + "。");
      warning = true;
    }
  }
  if (result.classified) additions.push("分類");
  if (additions.length) lines.push(additions.join("・") + "を保存しました。");
  const match = {
    ...currentReview.existing, itemId: result.itemId, title: result.title, doi: result.doi,
    by: currentReview.existing?.by || (result.doi && currentReview.preview.doi ? "doi" : "titleYear"),
    hasPdf: currentReview.existing?.hasPdf || result.pdf?.saved || result.pdf?.reason === "already_attached",
    hasSupporting: currentReview.existing?.hasSupporting || result.supporting?.saved || result.supporting?.reason === "already_attached",
  };
  if (result.applied) {
    if (result.classified) {
      $("tags").value = "";
      $("collection").value = "";
    }
    showReview({ ...currentReview, existing: match }, true);
  } else {
    showReview({ ...currentReview, existing: match });
  }
  $("existingLabel").textContent = "登録済み";
  if (!result.applied) $("save").hidden = true;
  message([...lines, ...(result.warnings || [])].join("\n"), warning || result.warnings?.length ? "error" : "success");
  $("message").scrollIntoView?.({ block: "nearest" });
}

function showSearch(results) {
  $("batchPanel").hidden = false;
  $("batchHeading").textContent = "検索結果 " + results.length + "件";
  $("selectAll").textContent = "すべて選択";
  $("batchRows").replaceChildren();
  batch = results.map(paper => {
    const label = document.createElement("label");
    label.className = "inline";
    const input = document.createElement("input");
    input.type = "checkbox";
    const text = document.createElement("span");
    text.textContent = [paper.title, paper.year, paper.doi].filter(Boolean).join(" / ");
    label.append(input, text);
    $("batchRows").append(label);
    return { paper, input, text };
  });
  $("selectAll").hidden = false;
  $("save").hidden = !batch.length;
  $("save").textContent = "選択した文献を照合";
  message(batch.length ? "書誌情報のみを取り込みます。" : "取り込める検索結果がありません。");
}

async function processBatch() {
  const selected = batch.filter(row => row.input.checked && !row.input.disabled);
  if (!selected.length) return;
  const saving = selected.every(row => row.review);
  const fields = classification();
  if (!saving) {
    $("selectAll").hidden = true;
    for (const row of batch) if (!row.input.checked) row.input.parentElement.hidden = true;
  }
  let ok = 0, skipped = 0, failed = 0;
  for (const [index, row] of selected.entries()) {
    const name = row.paper.title;
    message((saving ? "保存中 " : "照合中 ") + (index + 1) + " / " + selected.length);
    try {
      if (!saving) {
        const review = await requestApi("preview", row.paper);
        row.review = review;
        if ($("destination").hidden) showDestination(review);
        if (!review.existing) {
          const paper = review.preview;
          row.text.textContent = [review.verified ? "照合済み" : "未照合", paper.title, paper.year, paper.doi].filter(Boolean).join(" / ");
          if (!review.verified) row.input.checked = false;
          ok++;
          continue;
        }
      } else {
        const result = await requestApi("save", {
          ...row.review.preview, ...fields, url: row.paper.url, reviewed: true,
        });
        if (result.saved) {
          row.text.textContent = ["保存済み", name, ...(result.warnings || [])].join(" / ");
          ok++;
          row.input.disabled = true;
          continue;
        }
      }
      row.text.textContent = "登録済み / " + name;
      skipped++;
    } catch (error) {
      row.text.textContent = "要確認 / " + name + " / " + error.message;
      failed++;
      if ($("importPanel").hidden) return;
    }
    row.input.checked = false;
    row.input.disabled = true;
  }
  $("save").hidden = saving || !ok;
  $("save").textContent = "確認した文献を保存";
  message((saving ? "保存 " : "候補 ") + ok + "件 / 登録済み " + skipped + "件 / 要確認 " + failed + "件" +
    (!saving && ok ? "\n未照合の文献は内容を確認し、必要なら選択してください。" : ""), failed ? "error" : "");
}

async function extract() {
  currentReview = null;
  currentPayload = null;
  batch = [];
  for (const id of ["preview", "files", "destination", "editor", "editActions", "batchPanel", "save"]) $(id).hidden = true;
  message("文献情報を取得しています…");
  const payload = await getActiveTabPayload();
  if (payload.searchResults) return showSearch(payload.searchResults);
  if (!payload.isLikelyPaper || (!payload.title && !payload.doi)) {
    message("論文ページとして確認できません。論文の詳細ページを開いてください。");
    return;
  }
  currentPayload = payload;
  message("書誌情報と登録状況を確認しています…");
  const { title, authors, journal, year, doi, volume, issue, pages, publisher } = payload;
  showReview(await requestApi("preview", { title, authors, journal, year, doi, volume, issue, pages, publisher }));
}

function bootPopup() {
  renderVersionLine();
  $("extract").addEventListener("click", () => perform(extract));
  $("authPanel").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(login);
  });
  $("logout").addEventListener("click", () => perform(logout));
  $("save").addEventListener("click", () => perform(save));
  $("edit").addEventListener("click", editReview);
  $("cancelEdit").addEventListener("click", () => showReview(currentReview, true));
  $("applyEdit").addEventListener("click", () => perform(applyEdit));
  $("tags").addEventListener("input", renderTags);
  $("controls").addEventListener("input", updateSave);
  $("controls").addEventListener("change", updateSave);
  $("selectAll").addEventListener("click", () => {
    const check = batch.some(row => !row.input.checked);
    for (const row of batch) row.input.checked = check;
    $("selectAll").textContent = check ? "選択を解除" : "すべて選択";
    updateSave();
  });
  for (const [button, field] of [["openPdf", "pdfCandidate"], ["openSupporting", "supportingCandidate"]]) {
    $(field).addEventListener("change", () => { $(field).title = $(field).value; });
    $(button).addEventListener("click", () => {
      const url = absolutizeUrl("", $(field).value);
      if (url) chrome.tabs.create({ url });
    });
  }
  $("openItem").addEventListener("click", () => {
    const url = new URL(DEFAULT_APP_URL);
    url.searchParams.set("item", currentReview.existing.itemId);
    chrome.tabs.create({ url: url.href });
  });
  $("openApp").addEventListener("click", openApp);
  $("openUpdateApp").addEventListener("click", openApp);
  checkForUpdate();
  perform(async () => {
    if (await loadSettings()) await extract();
    else message("");
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    buildDerivedPdfCandidates,
    compareVersions,
    extractFromPage,
    getActiveTabPayload,
    normalizeDoi,
    normalizePayload,
    renderVersionLine,
    setAuthenticated,
    isBlockedOrErrorPageTitle,
    isLikelyPaperPayload,
    shouldRefreshAuth,
  };
} else {
  bootPopup();
}

