(function () {
  const API_BASE_URL = globalThis.location.origin;
  const DOCUMENT_STATE_KEY = "bunkenDocumentState";
  const BIBLIOGRAPHY_TAG = "BUNKEN_BIBLIOGRAPHY";
  const CITATION_TAG = "BUNKEN_CITATION";
  const DOCUMENT_ID_PREFIX = "bunken_word_";
  const DEFAULT_STYLE = "vancouver";
  const SUPPORTED_STYLES = new Set([
    "vancouver",
    "apa",
    "acs",
    "nature",
    "ieee",
    "elsevier-harvard",
    "chicago-author-date",
    "american-medical-association",
    "modern-language-association",
    "harvard-cite-them-right",
    "plos",
    "science",
  ]);
  const NUMERIC_STYLES = new Set(["vancouver", "acs", "american-chemical-society", "nature", "ieee", "american-medical-association", "plos", "science"]);
  const AUTH_STORAGE_KEY = "bunkenWordAuthV3";
  const LEGACY_AUTH_STORAGE_KEYS = ["bunkenWordAuth", "bunkenWordAuthV2"];

  const state = {
    isReady: false,
    isBusy: false,
    customStyles: {},
    editingStyleId: "",
    stylePreviewVersion: 0,
    stylePreviewTimerId: null,
    searchTimerId: null,
    citationSelectionTimerId: null,
    citationSelectionVersion: 0,
    selectedPaper: null,
    results: [],
    libraryResults: [],
    documentCitations: [],
    documentInfo: null,
    documentSyncIssues: [],
    editingCitationControlId: "",
    editingCitation: null,
    isLibraryOpen: false,
    hasLoadedLibrary: false,
    isDocumentCitationsOpen: false,
    hasLoadedDocumentCitations: false,
    auth: loadAuthState(),
  };

  const readyBadge = document.getElementById("ready-badge");
  const status = document.getElementById("status");
  const authCard = document.getElementById("auth-card");
  const appCard = document.getElementById("app-card");
  const searchCard = document.getElementById("search-card");
  const libraryCard = document.getElementById("library-card");
  const citationCard = document.getElementById("citation-card");
  const bibliographyCard = document.getElementById("bibliography-card");
  const documentCitationsCard = document.getElementById("document-citations-card");
  const emailInput = document.getElementById("email-input");
  const passwordInput = document.getElementById("password-input");
  const loginButton = document.getElementById("login-button");
  const logoutButton = document.getElementById("logout-button");
  const authMessage = document.getElementById("auth-message");
  const userMessage = document.getElementById("user-message");
  const searchInput = document.getElementById("search-input");
  const tagFilterInput = document.getElementById("tag-filter-input");
  const collectionFilterInput = document.getElementById("collection-filter-input");
  const searchMessage = document.getElementById("search-message");
  const searchResults = document.getElementById("search-results");
  const refreshPapersButton = document.getElementById("refresh-papers-button");
  const libraryMessage = document.getElementById("library-message");
  const libraryResults = document.getElementById("library-results");
  const libraryPanel = document.getElementById("library-panel");
  const libraryToggleButton = document.getElementById("library-toggle-button");
  const styleSelect = document.getElementById("style-select");
  const customStyleInput = document.getElementById("custom-style-input");
  const savedCustomStyles = document.getElementById("saved-custom-styles");
  const styleEditor = document.getElementById("style-editor");
  const newStyleButton = document.getElementById("new-style-button");
  const editStyleButton = document.getElementById("edit-style-button");
  const saveStyleButton = document.getElementById("save-style-button");
  const cancelStyleButton = document.getElementById("cancel-style-button");
  const styleNameInput = document.getElementById("style-name");
  const styleKindSelect = document.getElementById("style-kind");
  const styleCitationTemplate = document.getElementById("style-citation-template");
  const styleBibliographyTemplate = document.getElementById("style-bibliography-template");
  const styleSuperscript = document.getElementById("style-superscript");
  const stylePreviewMessage = document.getElementById("style-preview-message");
  const stylePreview = document.getElementById("style-preview");
  const styleCitationPreview = document.getElementById("style-citation-preview");
  const styleBibliographyPreview = document.getElementById("style-bibliography-preview");
  const locatorInput = document.getElementById("locator-input");
  const selectionMessage = document.getElementById("selection-message");
  const insertCitationButton = document.getElementById("insert-citation-button");
  const loadSelectedCitationButton = document.getElementById("load-selected-citation-button");
  const saveCitationLocatorButton = document.getElementById("save-citation-locator-button");
  const addPaperToCitationButton = document.getElementById("add-paper-to-citation-button");
  const citationEditPanel = document.getElementById("citation-edit-panel");
  const citationEditTitle = document.getElementById("citation-edit-title");
  const citationEditItems = document.getElementById("citation-edit-items");
  const deleteCitationButton = document.getElementById("delete-citation-button");
  const refreshBibliographyButton = document.getElementById("refresh-bibliography-button");
  const mergeReview = document.getElementById("merge-review");
  const applyMergeButton = document.getElementById("apply-merge");
  const cancelMergeButton = document.getElementById("cancel-merge");
  let pendingMerge = null;
  const previewButton = document.getElementById("preview-bibliography");
  const updateReview = document.getElementById("update-review");
  const reviewFeedback = document.getElementById("review-feedback");
  const reviewContent = document.getElementById("review-content");
  const applyPreviewButton = document.getElementById("apply-preview");
  const cancelPreviewButton = document.getElementById("cancel-preview");
  const submissionButton = document.getElementById("submission-copy");
  let pendingPreview = null;
  const documentRevisions = new WeakMap();
  const documentCitationsMessage = document.getElementById("document-citations-message");
  const documentCitationsPanel = document.getElementById("document-citations-panel");
  const documentCitationsToggleButton = document.getElementById("document-citations-toggle-button");
  const documentCitationsList = document.getElementById("document-citations-list");
  const refreshDocumentCitationsButton = document.getElementById("refresh-document-citations-button");
  const checkDocumentCitationsButton = document.getElementById("check-document-citations-button");
  const repairDocumentCitationsButton = document.getElementById("repair-document-citations-button");
  const documentSyncIssues = document.getElementById("document-sync-issues");

  function loadAuthState() {
    try {
      LEGACY_AUTH_STORAGE_KEYS.forEach(function (key) {
        localStorage.removeItem(key);
      });
      return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || "null");
    } catch (error) {
      return null;
    }
  }

  function saveAuthState(auth) {
    state.auth = auth;
    if (auth) {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    }
    renderAuthState();
  }

  function authHeaders(extraHeaders) {
    const headers = Object.assign({}, extraHeaders || {});
    if (state.auth && state.auth.accessToken) {
      headers["X-Bunken-Access-Token"] = state.auth.accessToken;
    }
    if (state.auth && state.auth.userId) {
      headers["X-Bunken-User-Id"] = state.auth.userId;
      headers["X-Bunken-Username"] = state.auth.username || "";
      headers["X-Bunken-Email"] = state.auth.email || "";
    }
    return headers;
  }

  function normalizeStyleName(style) {
    const normalized = String(style || "").trim().toLowerCase().replace(/\.csl$/, "");
    if (!normalized) {
      return DEFAULT_STYLE;
    }
    return /^[a-z0-9][a-z0-9._-]*$/.test(normalized) ? normalized : DEFAULT_STYLE;
  }

  function getCurrentStyle() {
    const customStyle = customStyleInput ? customStyleInput.value : "";
    return normalizeStyleName(customStyle || (styleSelect && styleSelect.value));
  }

  function isNumericStyle(style) {
    const custom = getCustomStyle(style);
    if (custom) return custom.kind === "numeric";
    return NUMERIC_STYLES.has(normalizeStyleName(style));
  }

  function getCustomStyle(style) {
    return state.customStyles[normalizeStyleName(style)] || null;
  }

  function restoreCustomStyles(documentState) {
    state.customStyles = documentState.customStyles || {};
    const selected = styleSelect.value;
    savedCustomStyles.replaceChildren();
    Object.entries(state.customStyles).forEach(function ([id, definition]) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = definition.name;
      savedCustomStyles.appendChild(option);
    });
    styleSelect.value = selected;
  }

  function syncStyleSelection(style) {
    const normalized = normalizeStyleName(style);
    const available = SUPPORTED_STYLES.has(normalized) || !!getCustomStyle(normalized);
    if (styleSelect) {
      styleSelect.value = available ? normalized : DEFAULT_STYLE;
    }
    if (customStyleInput) {
      customStyleInput.value = available ? "" : normalized;
    }
    updateDisabledState();
  }

  function readStyleDraft() {
    return {
      name: styleNameInput.value.trim(), kind: styleKindSelect.value,
      citationTemplate: styleCitationTemplate.value,
      bibliographyTemplate: styleBibliographyTemplate.value,
      superscript: styleKindSelect.value === "numeric" && styleSuperscript.checked,
    };
  }

  function resetStyleTemplates() {
    const numeric = styleKindSelect.value === "numeric";
    styleCitationTemplate.value = numeric ? "[{number}][[ ({locator})]]" : "({author}, {year}[[, {locator}]])";
    styleBibliographyTemplate.value = (numeric ? "{number}. " : "") + "{authors} ({year}). {title}.[[ {journal}.]][[ Vol. {volume}.]][[ No. {issue}.]][[ pp. {pages}.]][[ {doiUrl}]]";
    styleSuperscript.checked = false;
    updateDisabledState();
  }

  function openStyleEditor(id) {
    state.editingStyleId = id || "";
    const definition = getCustomStyle(id);
    styleNameInput.value = definition ? definition.name : "";
    styleKindSelect.value = definition ? definition.kind : "author-date";
    resetStyleTemplates();
    if (definition) {
      styleCitationTemplate.value = definition.citationTemplate;
      styleBibliographyTemplate.value = definition.bibliographyTemplate;
      styleSuperscript.checked = definition.superscript;
    }
    styleEditor.classList.remove("hidden");
    styleNameInput.focus();
    scheduleStylePreview();
  }

  function closeStyleEditor() {
    ++state.stylePreviewVersion;
    window.clearTimeout(state.stylePreviewTimerId);
    styleEditor.classList.add("hidden");
  }

  async function requestStylePreview(definition) {
    return fetchJson(`${API_BASE_URL}/api/addin/styles/preview`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customStyle: definition }),
    });
  }

  function scheduleStylePreview() {
    const version = ++state.stylePreviewVersion;
    window.clearTimeout(state.stylePreviewTimerId);
    stylePreview.classList.add("hidden");
    stylePreviewMessage.textContent = "プレビューを更新しています…";
    state.stylePreviewTimerId = window.setTimeout(async function () {
      try {
        // A name is only required when saving; preview a new unnamed draft too.
        const draft = readStyleDraft();
        draft.name = draft.name || "プレビュー";
        const result = await requestStylePreview(draft);
        if (version !== state.stylePreviewVersion) return;
        styleCitationPreview.textContent = result.citation;
        styleCitationPreview.style.fontSize = result.superscript ? "10px" : "12px";
        styleCitationPreview.style.verticalAlign = result.superscript ? "super" : "baseline";
        styleBibliographyPreview.textContent = result.bibliography;
        stylePreview.classList.remove("hidden");
        stylePreviewMessage.textContent = "入力内容のサンプル（未保存）";
      } catch (error) {
        if (version === state.stylePreviewVersion) stylePreviewMessage.textContent = error.message;
      }
    }, 300);
  }

  async function saveCustomStyle() {
    const definition = readStyleDraft();
    setBusy(true);
    let saved = false;
    try {
      await requestStylePreview(definition);
      const documentState = await loadDocumentState();
      const id = state.editingStyleId || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const duplicate = Object.entries(documentState.customStyles).some(function ([key, value]) {
        return key !== id && value.name.toLowerCase() === definition.name.toLowerCase();
      });
      if (duplicate) throw new Error("同じ名前の様式があります。別の名前を指定してください。");
      documentState.customStyles = Object.assign({}, documentState.customStyles, { [id]: definition });
      await saveDocumentState(documentState);
      saved = true;
      state.editingStyleId = id;
      restoreCustomStyles(documentState);
      syncStyleSelection(id);
      await updateBibliographyFromState(documentState);
      closeStyleEditor();
      setStatus("カスタム引用様式を文書に保存し、引用と参考文献に適用しました。");
    } catch (error) {
      const message = (saved ? "様式は保存済みですが、文書への適用に失敗しました。参考文献を更新して再試行してください。 " : "") + error.message;
      stylePreviewMessage.textContent = message;
      setStatus(message);
    } finally {
      setBusy(false);
    }
  }

  function setStatus(message) { status.textContent = message; }

  function formatOfficeError(error, fallbackMessage) {
    if (!error) {
      return fallbackMessage;
    }
    const parts = [];
    if (error.message) {
      parts.push(error.message);
    }
    if (error.code) {
      parts.push(`code=${error.code}`);
    }
    if (error.debugInfo && error.debugInfo.errorLocation) {
      parts.push(`location=${error.debugInfo.errorLocation}`);
    }
    return parts.length > 0 ? parts.join(" | ") : fallbackMessage;
  }

  function setReady(isReady) {
    state.isReady = isReady;
    readyBadge.textContent = isReady ? "Ready" : "Loading";
    readyBadge.classList.toggle("ready", isReady);
    updateDisabledState();
    if (isReady) scheduleSelectedCitationEdit();
  }

  function setBusy(isBusy) {
    state.isBusy = isBusy;
    renderCitationEditPanel();
    updateDisabledState();
  }

  function renderAuthState() {
    const isAuthenticated = !!(state.auth && state.auth.accessToken);
    if (!isAuthenticated) clearReviews();
    authCard.classList.toggle("hidden", isAuthenticated);
    appCard.classList.toggle("hidden", !isAuthenticated);
    searchCard.classList.toggle("hidden", !isAuthenticated);
    libraryCard.classList.toggle("hidden", !isAuthenticated);
    citationCard.classList.toggle("hidden", !isAuthenticated);
    bibliographyCard.classList.toggle("hidden", !isAuthenticated);
    documentCitationsCard.classList.toggle("hidden", !isAuthenticated);
    userMessage.textContent = isAuthenticated
      ? `${state.auth.username || ""}${state.auth.email ? ` (${state.auth.email})` : ""}`
      : "";
    renderCitationEditPanel();
    updateDisabledState();
  }

  function hasPendingReview() {
    return !!pendingMerge || !!pendingPreview;
  }

  function updateDisabledState() {
    const authenticated = !!(state.auth && state.auth.accessToken);
    const disabled = !state.isReady || state.isBusy || !authenticated;
    const editingDisabled = disabled || hasPendingReview();

    emailInput.disabled = state.isBusy || !state.isReady;
    passwordInput.disabled = state.isBusy || !state.isReady;
    loginButton.disabled = state.isBusy || !state.isReady;
    logoutButton.disabled = state.isBusy || !state.isReady || !authenticated;

    searchInput.disabled = disabled;
    tagFilterInput.disabled = disabled;
    collectionFilterInput.disabled = disabled;
    refreshPapersButton.disabled = !state.isReady || state.isBusy || !authenticated;
    libraryToggleButton.disabled = !state.isReady || state.isBusy || !authenticated;
    documentCitationsToggleButton.disabled = !state.isReady || state.isBusy || !authenticated;
    styleSelect.disabled = editingDisabled;
    customStyleInput.disabled = editingDisabled;
    newStyleButton.disabled = editingDisabled;
    editStyleButton.disabled = editingDisabled || !getCustomStyle(getCurrentStyle());
    [cancelStyleButton, styleNameInput, styleKindSelect, styleCitationTemplate, styleBibliographyTemplate].forEach(function (element) {
      element.disabled = disabled;
    });
    saveStyleButton.disabled = editingDisabled;
    styleSuperscript.disabled = disabled || styleKindSelect.value !== "numeric";
    locatorInput.disabled = editingDisabled;
    insertCitationButton.disabled = editingDisabled || !state.selectedPaper;
    loadSelectedCitationButton.disabled = disabled;
    saveCitationLocatorButton.disabled = editingDisabled || !state.editingCitationControlId;
    addPaperToCitationButton.disabled = editingDisabled || !state.editingCitationControlId || !state.selectedPaper;
    deleteCitationButton.disabled = editingDisabled || !state.editingCitationControlId;
    refreshBibliographyButton.disabled = editingDisabled;
    previewButton.disabled = disabled;
    applyMergeButton.disabled = disabled || !pendingMerge ||
      pendingMerge.missing.some(id => !pendingMerge.choices.has(id));
    cancelMergeButton.disabled = disabled;
    mergeReview.querySelectorAll("form input, form button, .paper-item").forEach(element => {
      element.disabled = disabled;
    });
    applyPreviewButton.disabled = disabled || !pendingPreview;
    cancelPreviewButton.disabled = disabled;
    submissionButton.disabled = editingDisabled;
    refreshDocumentCitationsButton.disabled = editingDisabled;
    checkDocumentCitationsButton.disabled = disabled;
    repairDocumentCitationsButton.disabled = editingDisabled || state.documentSyncIssues.length === 0;
  }

  function addPaperIdToCitation(citation, paperId) {
    const nextPaperIds = Array.isArray(citation.paperIds)
      ? citation.paperIds.map(String)
      : [];
    const normalizedPaperId = String(paperId);
    if (!nextPaperIds.includes(normalizedPaperId)) {
      nextPaperIds.push(normalizedPaperId);
    }
    citation.paperIds = nextPaperIds;
  }

  async function insertSelectedPaperCitation(paper) {
    if (state.isBusy || hasPendingReview()) return;
    if (!paper) {
      setStatus("先に文献を選んでください。");
      return;
    }
    setBusy(true);
    setStatus("引用を挿入しています。");
    try {
      const documentState = await loadDocumentState();
      documentState.style = getCurrentStyle();
      const view = await readDocumentView();
      const existingControls = new Set(view.citations.map(item => item.id));
      checkForConflicts(documentState, view);
      const existingPaperIds = documentState.citations
        .filter((citation) => existingControls.has(String(citation.controlId)))
        .flatMap((citation) => citation.paperIds);
      try {
        await formatCompleteBibliography([...new Set([...existingPaperIds, String(paper.id)])], documentState.style);
      } catch (error) {
        describeMissing(error, documentState, view);
        throw error;
      }
      rememberTitle(documentState, paper);
      await assertSettingsUnchanged(documentState);
      await Word.run(async function (context) {
        const selection = context.document.getSelection();
        const parentControl = selection.parentContentControlOrNullObject;
        context.load(parentControl, "id,tag");
        const current = await readView(context);
        if (JSON.stringify(current) !== JSON.stringify(view)) throw documentChanged();
        if (!parentControl.isNullObject && view.bibliographies.some(b => b.id === String(parentControl.id))) {
          throw new Error("参考文献欄には挿入できません。本文にカーソルを移してください。");
        }
        if (!parentControl.isNullObject && parentControl.tag === CITATION_TAG) {
          const citation = documentState.citations.find(function (item) {
            return String(item.controlId) === String(parentControl.id);
          });
          if (citation) {
            addPaperIdToCitation(citation, paper.id);
            if (locatorInput.value.trim()) {
              citation.locator = locatorInput.value.trim();
            }
          }
        } else {
          const insertedRange = selection.insertText(formatReferenceLabels([(documentState.citations || []).length + 1], documentState.style), Word.InsertLocation.replace);
          const control = insertedRange.insertContentControl();
          control.tag = CITATION_TAG;
          control.title = "bunken citation";
          context.load(control, "id");
          await context.sync();

          documentState.citations.push({
            citationId: buildCitationId(),
            controlId: control.id,
            paperIds: [paper.id],
            style: documentState.style,
            locator: locatorInput.value.trim() || undefined,
            renderedText: "",
            referenceNumber: null,
            referenceNumbers: [],
          });
        }

      });
      await refreshCitationsForStyle(documentState);
      const syncResult = await saveAndSyncDocumentState(documentState);
      await loadDocumentCitationSummary(documentState);
      state.hasLoadedDocumentCitations = true;
      setStatus(
        syncResult && syncResult.synced === false
          ? `引用を挿入しました（DB同期は未完了）: ${paperTitleText(paper.title)}`
          : `引用を挿入しました: ${paperTitleText(paper.title)}`
      );
    } catch (error) {
      setStatus(formatOfficeError(error, "引用の挿入に失敗しました。"));
    } finally {
      setBusy(false);
    }
  }

  function normalizeChemicalBondText(value) {
    // Some publisher metadata uses a private-use glyph instead of a bond dash.
    return String(value ?? "").replace(/(\b[A-Z][a-z]?)\uf8ff(?=[A-Z][a-z]?\b)/g, "$1-");
  }

  function paperTitleText(value) {
    let text = String(value ?? "");
    // Publisher titles can contain HTML or HTML-encoded markup. Never insert it into the live DOM.
    for (let pass = 0; pass < 2; pass += 1) {
      const template = document.createElement("template");
      template.innerHTML = text;
      template.content.querySelectorAll("script, style").forEach((node) => node.remove());
      const decoded = template.content.textContent;
      if (decoded === text) break;
      text = decoded;
    }
    return normalizeChemicalBondText(text);
  }

  function renderPaperList(container, papers, chooseRepair) {
    container.innerHTML = "";
    for (const paper of papers) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "paper-item";
      if (!chooseRepair && state.selectedPaper && state.selectedPaper.id === paper.id) {
        button.classList.add("selected");
      }
      button.innerHTML = `
        <strong class="paper-title"></strong>
        <span class="paper-meta"></span>
        <span class="paper-meta"></span>
        <span class="paper-pills"></span>
      `;
      const nodes = button.querySelectorAll(".paper-title, .paper-meta, .paper-pills");
      nodes[0].textContent = paperTitleText(paper.title);
      nodes[1].textContent = paper.authors;
      nodes[2].textContent = formatPaperMetadataLine(paper);
      nodes[3].appendChild(createPill(paper.doi ? "DOI" : "DOIなし", paper.doi ? "accent" : "danger"));
      if (paper.year) {
        nodes[3].appendChild(createPill(String(paper.year), "normal"));
      }
      if (paper.journal) {
        nodes[3].appendChild(createPill("雑誌", "normal"));
      }
      if (chooseRepair) {
        button.addEventListener("click", () => chooseRepair(paper));
        container.appendChild(button);
        continue;
      }
      button.addEventListener("click", function () {
        state.selectedPaper = paper;
        selectionMessage.textContent = selectedPaperMessage(paper);
        renderResults();
        renderLibraryResults();
        updateDisabledState();
      });
      button.addEventListener("dblclick", function () {
        state.selectedPaper = paper;
        selectionMessage.textContent = selectedPaperMessage(paper);
        renderResults();
        renderLibraryResults();
        updateDisabledState();
        void insertSelectedPaperCitation(paper);
      });
      container.appendChild(button);
    }
  }

  function createPill(label, kind) {
    const pill = document.createElement("span");
    pill.className = `pill ${kind || ""}`.trim();
    pill.textContent = label;
    return pill;
  }

  function formatPaperMetadataLine(paper) {
    const parts = [];
    const publication = [];
    if (paper.journal) {
      publication.push(paper.journal);
    }
    if (paper.year) {
      publication.push(`(${paper.year})`);
    }
    if (paper.volume) {
      publication.push(paper.issue ? `${paper.volume}(${paper.issue})` : String(paper.volume));
    }
    if (paper.pages) {
      publication.push(`pp. ${paper.pages}`);
    }
    if (publication.length) {
      parts.push(publication.join(" "));
    }
    if (paper.doi) {
      parts.push(`DOI: ${paper.doi}`);
    }
    return parts.join(" / ");
  }

  function selectedPaperMessage(paper) {
    const doiPart = paper.doi ? ` / DOI: ${paper.doi}` : "";
    return `選択中: ${paperTitleText(paper.title)}${doiPart}`;
  }

  function renderResults() {
    renderPaperList(searchResults, state.results);
  }

  function renderLibraryResults() {
    renderPaperList(libraryResults, state.libraryResults);
  }

  function renderLibraryState() {
    libraryPanel.classList.toggle("hidden", !state.isLibraryOpen);
    libraryToggleButton.textContent = state.isLibraryOpen ? "一覧を閉じる" : "一覧を開く";
  }

  function renderDocumentCitationsPanelState() {
    documentCitationsPanel.classList.toggle("hidden", !state.isDocumentCitationsOpen);
    documentCitationsToggleButton.textContent = state.isDocumentCitationsOpen
      ? "引用一覧を閉じる"
      : "引用一覧を開く";
  }

  function findKnownPaper(paperId) {
    const normalizedPaperId = String(paperId || "");
    const pools = [state.results, state.libraryResults];
    for (const papers of pools) {
      const paper = (papers || []).find(function (item) {
        return String(item.id) === normalizedPaperId;
      });
      if (paper) {
        return paper;
      }
    }
    for (const citation of state.documentCitations || []) {
      for (const item of citation.items || []) {
        if (String(item.paperId) === normalizedPaperId && item.paper) {
          return item.paper;
        }
      }
    }
    return null;
  }

  function rememberTitle(doc, paper) {
    if (!paper?.id || !paper.title) return;
    doc.paperTitles = { ...doc.paperTitles, [paper.id]: paperTitleText(paper.title) };
  }

  function paperLabelForId(paperId) {
    const paper = findKnownPaper(paperId);
    if (!paper) {
      return String(paperId || "");
    }
    const metadata = formatPaperMetadataLine(paper);
    const title = paperTitleText(paper.title);
    return metadata ? `${title} / ${metadata}` : title;
  }

  function clearEditingCitation() {
    state.editingCitationControlId = "";
    state.editingCitation = null;
    locatorInput.value = "";
    selectionMessage.textContent = state.selectedPaper
      ? selectedPaperMessage(state.selectedPaper)
      : "文献を選ぶと本文に引用を挿入できます。";
    renderCitationEditPanel();
    updateDisabledState();
  }

  function setEditingCitation(citation) {
    state.editingCitationControlId = citation ? String(citation.controlId || "") : "";
    state.editingCitation = citation ? Object.assign({}, citation, {
      paperIds: Array.isArray(citation.paperIds) ? citation.paperIds.map(String) : [],
    }) : null;
    renderCitationEditPanel();
    updateDisabledState();
  }

  function renderCitationEditPanel() {
    citationEditItems.innerHTML = "";
    const citation = state.editingCitation;
    const visible = !!(citation && state.auth && state.auth.accessToken);
    citationEditPanel.classList.toggle("hidden", !visible);
    if (!visible) {
      return;
    }

    const paperCountLabel = `${(citation.paperIds || []).length}件`;
    citationEditTitle.textContent = `編集中: ${citation.renderedText || "引用"} / 文献 ${paperCountLabel}${citation.locator ? ` / ページ番号: ${citation.locator}` : ""}`;
    if ((citation.paperIds || []).length > 1) {
      const locatorHint = document.createElement("span");
      locatorHint.className = "citation-paper";
      locatorHint.textContent = citation.locator
        ? "このページ番号・位置指定は、この複数文献引用全体に適用されます。"
        : "ページ番号を付ける場合は、位置入力欄に p. 25 のように入力して保存してください。";
      citationEditItems.appendChild(locatorHint);
    }
    const numeric = isNumericStyle(citation.style || getCurrentStyle());
    const editingDisabled = state.isBusy || hasPendingReview();
    const rows = (citation.paperIds || []).map(function (paperId, index) {
      return { paperId, index, referenceNumber: (citation.referenceNumbers || [])[index] };
    });
    if (numeric) {
      rows.sort(function (left, right) { return (left.referenceNumber || 0) - (right.referenceNumber || 0); });
    }
    rows.forEach(function ({ paperId, index, referenceNumber }) {
      const row = document.createElement("div");
      row.className = "edit-row";

      const label = document.createElement("span");
      label.className = "citation-paper";
      const paper = findKnownPaper(paperId);
      const title = paper ? paperTitleText(paper.title) : "文献情報を取得できませんでした";
      const numberLabel = numeric && referenceNumber ? `${formatReferenceLabel(referenceNumber)} ` : "";
      label.textContent = `${numberLabel}${title}`;
      row.appendChild(label);

      const actions = document.createElement("div");
      actions.className = "edit-actions";

      const upButton = document.createElement("button");
      upButton.type = "button";
      upButton.className = "toggle-button";
      upButton.textContent = "上";
      upButton.disabled = index === 0 || editingDisabled;
      upButton.addEventListener("click", async function () {
        setBusy(true);
        setStatus("引用内の文献順序を変更しています。");
        try {
          await moveEditingCitationPaper(index, -1);
        } catch (error) {
          setStatus(error && error.message ? error.message : "文献順序を変更できませんでした。");
        } finally {
          setBusy(false);
        }
      });
      if (!numeric) actions.appendChild(upButton);

      const downButton = document.createElement("button");
      downButton.type = "button";
      downButton.className = "toggle-button";
      downButton.textContent = "下";
      downButton.disabled = index === (citation.paperIds || []).length - 1 || editingDisabled;
      downButton.addEventListener("click", async function () {
        setBusy(true);
        setStatus("引用内の文献順序を変更しています。");
        try {
          await moveEditingCitationPaper(index, 1);
        } catch (error) {
          setStatus(error && error.message ? error.message : "文献順序を変更できませんでした。");
        } finally {
          setBusy(false);
        }
      });
      if (!numeric) actions.appendChild(downButton);

      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "toggle-button";
      removeButton.textContent = "引用から外す";
      removeButton.setAttribute("aria-label", `${numberLabel}${title}を引用から外す`);
      removeButton.disabled = editingDisabled || rows.length <= 1;
      removeButton.addEventListener("click", async function () {
        setBusy(true);
        setStatus("引用から文献を外しています。");
        try {
          await removeEditingCitationPaper(index);
        } catch (error) {
          setStatus(error && error.message ? error.message : "引用から文献を外せませんでした。");
        } finally {
          setBusy(false);
        }
      });
      actions.appendChild(removeButton);

      row.appendChild(actions);
      citationEditItems.appendChild(row);
    });
  }

  function renderDocumentCitations() {
    documentCitationsList.innerHTML = "";
    const citations = state.documentCitations || [];
    const updatedAt = formatDateTime(state.documentInfo && state.documentInfo.updatedAt);
    const updatedText = updatedAt ? ` 最終同期: ${updatedAt}` : "";
    if (citations.length === 0) {
      documentCitationsMessage.textContent = state.isDocumentCitationsOpen
        ? `この文書にはまだ同期済みの引用がありません。${updatedText}`
        : `この文書の引用は閉じています。${updatedText}`;
      return;
    }

    documentCitationsMessage.textContent = state.isDocumentCitationsOpen
      ? `${citations.length} 件の引用を表示しています。${updatedText}`
      : `${citations.length} 件の引用があります。${updatedText}`;
    citations.forEach(function (citation, index) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "citation-item";
      item.addEventListener("click", function () {
        void jumpToDocumentCitation(citation);
      });

      const head = document.createElement("div");
      head.className = "citation-head";
      const label = document.createElement("span");
      label.className = "citation-label";
      label.textContent = `引用 ${index + 1}`;
      const reference = document.createElement("span");
      reference.className = "citation-ref";
      reference.textContent = citation.renderedText || "";
      head.appendChild(label);
      head.appendChild(reference);
      item.appendChild(head);

      const contextSnippet = formatCitationContextSnippet(citation);
      if (contextSnippet) {
        const contextLine = document.createElement("span");
        contextLine.className = "citation-paper citation-context";
        contextLine.title = citation.contextText || "";
        contextLine.textContent = contextSnippet;
        item.appendChild(contextLine);
      }

      (citation.items || []).forEach(function (citationItem) {
        const paper = citationItem.paper || {};
        const paperLine = document.createElement("span");
        paperLine.className = "citation-paper";
        const locator = citationItem.locator ? ` ${citationItem.locator}` : "";
        const metadata = paper.title ? formatPaperMetadataLine(paper) : "";
        paperLine.textContent = paper.title
          ? `${paperTitleText(paper.title)}${locator}${metadata ? ` / ${metadata}` : ""}`
          : `${citationItem.paperId}${locator}`;
        item.appendChild(paperLine);
      });

      documentCitationsList.appendChild(item);
    });
  }

  function renderDocumentSyncIssues() {
    const issues = state.documentSyncIssues || [];
    documentSyncIssues.innerHTML = "";
    documentSyncIssues.classList.toggle("hidden", issues.length === 0);
    repairDocumentCitationsButton.classList.toggle("hidden", issues.length === 0);
    if (issues.length === 0) {
      updateDisabledState();
      return;
    }

    const summary = document.createElement("strong");
    summary.textContent = `${issues.length} 件の同期確認が必要です。`;
    documentSyncIssues.appendChild(summary);
    issues.forEach(function (issue) {
      const line = document.createElement("span");
      line.className = "sync-issue";
      line.textContent = issue.message;
      documentSyncIssues.appendChild(line);
    });
    updateDisabledState();
  }

  async function jumpToDocumentCitation(citation) {
    const controlId = String(citation && citation.controlId ? citation.controlId : "");
    if (!controlId) {
      setStatus("この引用の本文位置がまだ記録されていません。");
      return;
    }

    setBusy(true);
    setStatus("本文中の引用へ移動しています。");
    try {
      let didSelect = false;
      await Word.run(async function (context) {
        const controls = context.document.contentControls;
        context.load(controls, "items/id,items/tag");
        await context.sync();

        const control = controls.items.find(function (item) {
          return item.tag === CITATION_TAG && String(item.id) === controlId;
        });
        if (!control) {
          return;
        }
        control.select();
        didSelect = true;
        await context.sync();
      });

      if (didSelect) {
        setStatus("本文中の引用へ移動しました。");
      } else {
        setStatus("本文内で引用が見つかりません。引用一覧を更新してください。");
      }
    } catch (error) {
      setStatus(error && error.message ? error.message : "本文中の引用へ移動できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  async function getCitationControlIdsInDocument() {
    const ids = [];
    await Word.run(async function (context) {
      const controls = context.document.contentControls;
      context.load(controls, "items/id,items/tag");
      await context.sync();
      controls.items.forEach(function (control) {
        if (control.tag === CITATION_TAG) {
          ids.push(String(control.id));
        }
      });
    });
    return ids;
  }

  async function getSelectedCitationControlId() {
    let selectedControlId = "";
    await Word.run(async function (context) {
      const selection = context.document.getSelection();
      const parentControl = selection.parentContentControlOrNullObject;
      const containedControls = selection.contentControls;
      context.load(parentControl, "id,tag");
      context.load(containedControls, "items/id,items/tag");
      await context.sync();
      if (!parentControl.isNullObject && parentControl.tag === CITATION_TAG) {
        selectedControlId = String(parentControl.id);
      } else {
        const citations = containedControls.items.filter(function (control) { return control.tag === CITATION_TAG; });
        if (citations.length === 1) selectedControlId = String(citations[0].id);
      }
    });
    return selectedControlId;
  }

  async function loadSelectedCitationForEditing(options = {}) {
    const version = options.version ?? ++state.citationSelectionVersion;
    const isCurrent = function () {
      return version === state.citationSelectionVersion && (!options.automatic || (!state.isBusy && state.auth && state.auth.accessToken));
    };
    const controlId = await getSelectedCitationControlId();
    if (!isCurrent()) return null;
    if (!controlId) {
      if (state.editingCitation) clearEditingCitation();
      if (!options.automatic) setStatus("本文中の編集したい引用を選択してください。");
      return null;
    }
    if (options.automatic && controlId === state.editingCitationControlId) return state.editingCitation;
    if (options.automatic && state.editingCitation) clearEditingCitation();

    const documentState = await loadDocumentState();
    if (!isCurrent()) return null;
    const citation = (documentState.citations || []).find(function (item) {
      return String(item.controlId) === controlId;
    });
    if (!citation) {
      clearEditingCitation();
      setStatus("選択中の引用がアドイン状態に見つかりません。引用同期をチェックしてください。");
      return null;
    }

    if ((citation.paperIds || []).some(function (paperId) { return !findKnownPaper(paperId); })) {
      try {
        await loadDocumentCitationSummary(documentState);
      } catch (error) {
        console.warn("bunken citation titles could not be loaded", error);
      }
    }
    if (!isCurrent()) return null;
    setEditingCitation(citation);
    locatorInput.value = citation.locator || "";
    selectionMessage.textContent = `編集中: ${citation.renderedText || "引用"}`;
    setStatus("選択中の引用を読み込みました。");
    if (citationEditPanel.scrollIntoView) citationEditPanel.scrollIntoView({ block: "nearest" });
    return citation;
  }

  function scheduleSelectedCitationEdit() {
    const version = ++state.citationSelectionVersion;
    window.clearTimeout(state.citationSelectionTimerId);
    if (!state.isReady || state.isBusy || !(state.auth && state.auth.accessToken)) return;
    state.citationSelectionTimerId = window.setTimeout(async function () {
      try {
        await loadSelectedCitationForEditing({ automatic: true, version });
      } catch (error) {
        if (version === state.citationSelectionVersion && !state.isBusy) {
          setStatus(formatOfficeError(error, "選択中の引用を読み込めませんでした。「選択中の引用を編集」で再度お試しください。"));
        }
      }
    }, 250);
  }

  function registerCitationSelectionHandler() {
    if (!Office.context.document.addHandlerAsync) return;
    try {
      Office.context.document.addHandlerAsync(
        Office.EventType.DocumentSelectionChanged,
        scheduleSelectedCitationEdit,
        function (result) {
          if (result.status === Office.AsyncResultStatus.Succeeded) {
            scheduleSelectedCitationEdit();
          } else {
            console.warn("bunken citation selection handler unavailable", result.error);
          }
        }
      );
    } catch (error) {
      console.warn("bunken citation selection handler unavailable", error);
    }
  }

  function updateEditingCitationFromDocumentState(documentState) {
    if (!state.editingCitationControlId) {
      clearEditingCitation();
      return null;
    }
    const citation = (documentState.citations || []).find(function (item) {
      return String(item.controlId) === String(state.editingCitationControlId);
    });
    if (!citation) {
      clearEditingCitation();
      selectionMessage.textContent = "文献を選ぶと本文に引用を挿入できます。";
      return null;
    }
    setEditingCitation(citation);
    locatorInput.value = citation.locator || "";
    selectionMessage.textContent = `編集中: ${citation.renderedText || "引用"}`;
    return citation;
  }

  async function applyCitationEdit(mutator) {
    const documentState = await loadDocumentState();
    const citation = (documentState.citations || []).find(function (item) {
      return String(item.controlId) === String(state.editingCitationControlId);
    });
    if (!citation) {
      clearEditingCitation();
      throw new Error("編集中の引用が見つかりません。もう一度読み込んでください。");
    }
    const shouldContinue = mutator(citation, documentState);
    if (shouldContinue === false) {
      return { documentState, citation, changed: false };
    }
    documentState.style = getCurrentStyle();
    await updateBibliographyFromState(documentState);
    await loadDocumentCitationSummary(documentState);
    state.hasLoadedDocumentCitations = true;
    await checkDocumentCitationSync(documentState);
    return {
      documentState,
      citation: updateEditingCitationFromDocumentState(documentState),
      changed: true,
    };
  }

  async function saveSelectedCitationLocator() {
    if (!state.editingCitationControlId) {
      setStatus("先に本文中の引用を読み込んでください。");
      return;
    }

    const nextLocator = locatorInput.value.trim();
    await applyCitationEdit(function (citation) {
      if (nextLocator) {
        citation.locator = nextLocator;
      } else {
        delete citation.locator;
      }
    });
    setStatus("引用のページ番号を保存し、参考文献を更新しました。");
  }

  async function addSelectedPaperToEditingCitation() {
    if (!state.editingCitationControlId) {
      setStatus("先に本文中の引用を読み込んでください。");
      return;
    }
    if (!state.selectedPaper) {
      setStatus("追加する文献を先に選んでください。");
      return;
    }

    const result = await applyCitationEdit(function (citation, doc) {
      const beforeCount = Array.isArray(citation.paperIds) ? citation.paperIds.length : 0;
      addPaperIdToCitation(citation, state.selectedPaper.id);
      rememberTitle(doc, state.selectedPaper);
      const afterCount = Array.isArray(citation.paperIds) ? citation.paperIds.length : 0;
      if (beforeCount === afterCount) {
        return false;
      }
      return true;
    });
    if (!result.changed) {
      setStatus("この文献はすでに選択中の引用に含まれています。");
      return;
    }
    setStatus(`選択中の引用に文献を追加し、参考文献を更新しました: ${state.selectedPaper.title}`);
  }

  async function removeEditingCitationPaper(index) {
    if (!state.editingCitationControlId) {
      setStatus("先に本文中の引用を読み込んでください。");
      return;
    }
    const result = await applyCitationEdit(function (citation) {
      const paperIds = Array.isArray(citation.paperIds) ? citation.paperIds.map(String) : [];
      if (paperIds.length <= 1) {
        return false;
      }
      paperIds.splice(index, 1);
      citation.paperIds = paperIds;
      return true;
    });
    setStatus(result.changed ? "引用から文献を外し、参考文献を更新しました。" : "最後の文献は外せません。引用全体を削除してください。");
  }

  async function moveEditingCitationPaper(index, direction) {
    if (!state.editingCitationControlId) {
      setStatus("先に本文中の引用を読み込んでください。");
      return;
    }
    const result = await applyCitationEdit(function (citation) {
      const paperIds = Array.isArray(citation.paperIds) ? citation.paperIds.map(String) : [];
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= paperIds.length) {
        return false;
      }
      const [paperId] = paperIds.splice(index, 1);
      paperIds.splice(nextIndex, 0, paperId);
      citation.paperIds = paperIds;
      return true;
    });
    setStatus(result.changed ? "引用内の文献順序を変更し、参考文献を更新しました。" : "文献順序は変更されませんでした。");
  }

  async function deleteEditingCitation() {
    const controlId = String(state.editingCitationControlId || "");
    if (!controlId) {
      setStatus("先に本文中の引用を読み込んでください。");
      return;
    }

    const documentState = await loadDocumentState();
    const prepared = await prepareBibliographyRefresh(documentState, controlId);

    await updateBibliographyFromState(documentState, prepared);
    await loadDocumentCitationSummary(documentState);
    state.hasLoadedDocumentCitations = true;
    await checkDocumentCitationSync(documentState);
    clearEditingCitation();
    selectionMessage.textContent = "文献を選ぶと本文に引用を挿入できます。";
    setStatus("引用を削除し、参考文献を更新しました。");
  }

  async function checkDocumentCitationSync(documentState) {
    const citationControlIds = await getCitationControlIdsInDocument();
    const controls = new Set(citationControlIds);
    const stateCitations = documentState.citations || [];
    const stateControlIds = new Set(stateCitations.map(function (citation) {
      return String(citation.controlId || "");
    }).filter(Boolean));
    const stateCitationIds = new Set(stateCitations.map(function (citation) {
      return String(citation.citationId || "");
    }).filter(Boolean));
    const dbCitationIds = new Set((state.documentCitations || []).map(function (citation) {
      return String(citation.citationId || "");
    }).filter(Boolean));
    const issues = [];

    stateCitations.forEach(function (citation) {
      if (citation.controlId && !controls.has(String(citation.controlId))) {
        issues.push({
          type: "missing_word_control",
          message: `本文から削除された引用があります: ${citation.renderedText || citation.citationId}`,
        });
      }
      if (citation.citationId && !dbCitationIds.has(String(citation.citationId))) {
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

    (state.documentCitations || []).forEach(function (citation) {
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

    state.documentSyncIssues = issues;
    renderDocumentSyncIssues();
    return issues;
  }

  async function fetchJson(url, init) {
    const requestInit = Object.assign({}, init || {});
    requestInit.headers = authHeaders(requestInit.headers);
    const response = await fetch(url, requestInit);
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      if (response.status === 409 && Array.isArray(payload?.missingPaperIds) && payload.missingPaperIds.length) {
        const error = missingCitationPapersError(payload.missingPaperIds);
        error.targets = payload.mergeTargets || [];
        throw error;
      }
      const detail = payload?.error ? ` - ${payload.error}` : "";
      if (/bad_jwt|invalid JWT|token signature is invalid/i.test(detail)) {
        saveAuthState(null);
        state.results = [];
        state.libraryResults = [];
        state.selectedPaper = null;
        renderResults();
        renderLibraryResults();
        throw new Error("ログイン情報が古くなっています。もう一度ログインしてください。");
      }
      throw new Error(`API request failed: ${response.status}${detail}`);
    }
    return response.json();
  }

  function buildCitationId() {
    return `cit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function buildWordDocumentId() {
    return `${DOCUMENT_ID_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function getCurrentDocumentTitle() {
    const url = Office.context && Office.context.document ? Office.context.document.url : "";
    if (!url) {
      return "Word document";
    }
    const normalized = String(url).split(/[\\/]/).filter(Boolean).pop() || "";
    return normalized || "Word document";
  }

  function formatDateTime(value) {
    if (!value) {
      return "";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    return date.toLocaleString("ja-JP", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function createEmptyDocumentState() {
    return {
      version: 3,
      wordDocumentId: buildWordDocumentId(),
      documentTitle: "Word document",
      style: DEFAULT_STYLE,
      customStyles: {},
      citations: [],
    };
  }

  function normalizeCitationEntry(citation) {
    if (!citation || !citation.controlId) {
      return null;
    }
    return {
      citationId: citation.citationId || buildCitationId(),
      controlId: citation.controlId,
      paperIds: Array.isArray(citation.paperIds) ? citation.paperIds.filter(Boolean).map(String) : [],
      style: normalizeStyleName(citation.style),
      locator: citation.locator || undefined,
      renderedText: citation.renderedText || "",
      contextText: citation.contextText || "",
      referenceNumber: citation.referenceNumber || null,
      referenceNumbers: Array.isArray(citation.referenceNumbers) ? citation.referenceNumbers : [],
    };
  }

  function normalizeDocumentState(value) {
    const base = Object.assign(createEmptyDocumentState(), value || {});
    base.wordDocumentId = base.wordDocumentId || buildWordDocumentId();
    base.documentTitle = base.documentTitle || getCurrentDocumentTitle();
    base.style = normalizeStyleName(base.style);
    base.customStyles = Object.fromEntries(Object.entries(base.customStyles || {}).filter(function ([id, definition]) {
      return /^custom-[a-z0-9-]+$/.test(id) && definition && typeof definition.name === "string";
    }));
    base.citations = (base.citations || [])
      .map(normalizeCitationEntry)
      .filter(Boolean);
    return base;
  }

  function formatReferenceLabel(referenceNumber) {
    return `${referenceNumber})`;
  }

  function formatReferenceLabels(referenceNumbers, style) {
    const activeStyle = normalizeStyleName(style);
    const numbers = Array.from(new Set((referenceNumbers || []).map(Number).filter(Boolean)))
      .sort(function (left, right) { return left - right; });
    if (numbers.length === 0) {
      return "";
    }

    const ranges = [];
    let start = numbers[0];
    let end = numbers[0];
    for (let index = 1; index < numbers.length; index += 1) {
      const current = numbers[index];
      if (current === end + 1) {
        end = current;
      } else {
        ranges.push([start, end]);
        start = current;
        end = current;
      }
    }
    ranges.push([start, end]);

    if (["plos", "science", "american-medical-association"].includes(activeStyle)) {
      const label = ranges.map(function (range) {
        return range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
      }).join(", ");
      return activeStyle === "plos" ? `[${label}]` : activeStyle === "science" ? `(${label})` : label;
    }

    if (!["ieee", "acs", "american-chemical-society", "nature"].includes(activeStyle)) {
      return ranges.map(function (range) {
        const rangeLength = range[1] - range[0] + 1;
        if (rangeLength >= 3) {
          return `${range[0]}-${range[1]})`;
        }
        if (rangeLength === 2) {
          return `${range[0]})${range[1]})`;
        }
        return `${range[0]})`;
      }).join("");
    }

    return ranges.map(function (range) {
      if (activeStyle === "ieee") {
        return range[0] === range[1] ? `[${range[0]}]` : `[${range[0]}]-[${range[1]}]`;
      }
      return range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
    }).join(",");
  }

  function toSuperscriptText(value) {
    const superscriptCharacters = {
      "0": "⁰",
      "1": "¹",
      "2": "²",
      "3": "³",
      "4": "⁴",
      "5": "⁵",
      "6": "⁶",
      "7": "⁷",
      "8": "⁸",
      "9": "⁹",
      "(": "⁽",
      ")": "⁾",
      "-": "⁻",
      "+": "⁺",
      "=": "⁼",
    };
    return String(value || "").replace(/[0-9()\-+=]/g, function (character) {
      return superscriptCharacters[character] || character;
    });
  }

  function mapCitationsByControlId(citations) {
    const byControlId = new Map();
    for (const citation of citations || []) {
      byControlId.set(String(citation.controlId), citation);
    }
    return byControlId;
  }

  function normalizeCitationContextText(text, renderedText) {
    const normalized = String(text || "").replace(/\s+/g, " ").trim();
    if (!normalized || normalized === String(renderedText || "").trim()) {
      return "";
    }
    return normalized.slice(0, 2000);
  }

  function trimCitationContextAroundMatch(text, matchText, beforeLength, afterLength) {
    const normalized = String(text || "").replace(/\s+/g, " ").trim();
    const needle = String(matchText || "").trim();
    const matchIndex = needle ? normalized.indexOf(needle) : -1;
    if (!normalized) {
      return "";
    }

    if (matchIndex < 0) {
      return normalized.length > beforeLength + afterLength
        ? `${normalized.slice(0, beforeLength + afterLength).trim()}...`
        : normalized;
    }

    const start = Math.max(0, matchIndex - beforeLength);
    const end = Math.min(normalized.length, matchIndex + needle.length + afterLength);
    const prefix = start > 0 ? "... " : "";
    const suffix = end < normalized.length ? " ..." : "";
    return `${prefix}${normalized.slice(start, end).trim()}${suffix}`;
  }

  function formatCitationContextSnippet(citation) {
    const contextText = String(citation && citation.contextText ? citation.contextText : "").trim();
    if (!contextText) {
      return "";
    }

    const candidates = citationTextCandidates(citation);
    const matchedCandidate = candidates.find(function (candidate) {
      return contextText.includes(candidate);
    });
    const snippet = trimCitationContextAroundMatch(
      contextText,
      matchedCandidate || citation.renderedText || "",
      48,
      80
    );
    return snippet ? `文脈: ${snippet}` : "";
  }

  function citationTextCandidates(citation) {
    const values = [];
    const renderedText = String(citation && citation.renderedText ? citation.renderedText : "").trim();
    if (renderedText) {
      values.push(renderedText);
      if (/^\d+(?:-\d+)?$/.test(renderedText)) {
        values.push(`${renderedText})`);
        values.push(`[${renderedText}]`);
      }
      values.push(toSuperscriptText(renderedText));
    }
    (citation && citation.referenceNumbers || []).forEach(function (number) {
      const value = String(number || "").trim();
      if (value) {
        values.push(value);
        values.push(`${value})`);
        values.push(`[${value}]`);
        values.push(toSuperscriptText(value));
        values.push(toSuperscriptText(`${value})`));
      }
    });
    return Array.from(new Set(values.filter(Boolean))).sort(function (left, right) {
      return right.length - left.length;
    });
  }

  function findParagraphContextForCitation(citation, paragraphTexts, startIndex) {
    const candidates = citationTextCandidates(citation);
    if (candidates.length === 0) {
      return { index: startIndex, text: "" };
    }

    for (const passStart of [startIndex, 0]) {
      for (let index = passStart; index < paragraphTexts.length; index += 1) {
        const text = paragraphTexts[index] || "";
        if (candidates.some(function (candidate) { return text.includes(candidate); })) {
          return { index, text };
        }
      }
    }
    return { index: startIndex, text: "" };
  }

  async function collectCitationContextTexts(citations) {
    const contextByControlId = new Map();
    let paragraphTexts = [];
    await Word.run(async function (context) {
      const paragraphs = context.document.body.paragraphs;
      context.load(paragraphs, "items/text");
      await context.sync();

      paragraphTexts = paragraphs.items.map(function (paragraph) {
        return paragraph.text || "";
      });

      const paragraphControlRefs = [];
      paragraphs.items.forEach(function (paragraph) {
        const controls = paragraph.getRange().contentControls;
        context.load(controls, "items/id,items/tag");
        paragraphControlRefs.push({
          paragraph,
          controls,
        });
      });
      await context.sync();

      paragraphControlRefs.forEach(function (entry) {
        (entry.controls.items || []).forEach(function (control) {
          if (control.tag === CITATION_TAG) {
            contextByControlId.set(String(control.id), entry.paragraph.text || "");
          }
        });
      });
    });

    let paragraphIndex = 0;
    return (citations || []).map(function (citation) {
      const paragraphText = contextByControlId.get(String(citation.controlId)) || "";
      const fallback = paragraphText
        ? { index: paragraphIndex, text: "" }
        : findParagraphContextForCitation(citation, paragraphTexts, paragraphIndex);
      paragraphIndex = fallback.index;
      return Object.assign({}, citation, {
        contextText: normalizeCitationContextText(
          paragraphText || fallback.text,
          citation.renderedText
        ),
      });
    });
  }

  function numberBibliographyEntries(entries, style) {
    return (entries || []).map(function (entry, index) {
      if (["american-medical-association", "plos", "science"].includes(normalizeStyleName(style))) {
        return `${index + 1}. ${stripLeadingBibliographyNumber(entry)}`;
      }
      return `${formatReferenceLabel(index + 1)} ${stripLeadingBibliographyNumber(entry)}`;
    });
  }

  function stripLeadingBibliographyNumber(entry) {
    return String(entry || "").replace(/^\s*(?:\[\d+\]|\d+[\.)])\s*/, "");
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function preserveSubSupHtml(value) {
    const tokens = [];
    const tokenized = normalizeChemicalBondText(value).replace(/<\/?(sub|sup)>/gi, function (tag) {
      const token = `__BUNKEN_INLINE_TAG_${tokens.length}__`;
      tokens.push(tag.toLowerCase());
      return token;
    });
    let escaped = escapeHtml(tokenized);
    tokens.forEach(function (tag, index) {
      escaped = escaped.replace(`__BUNKEN_INLINE_TAG_${index}__`, tag);
    });
    return escaped;
  }

  function buildBibliographyHtml(title, entries) {
    // Prevent Word's default paragraph margins from adding gaps to the list.
    const paragraphStyle = "margin-top:0pt;margin-bottom:0pt;";
    const entryHtml = (entries || []).map(function (entry) {
      return `<p style="${paragraphStyle}">${preserveSubSupHtml(entry)}</p>`;
    }).join("");
    return `<p style="${paragraphStyle}"><strong>${escapeHtml(title)}</strong></p>${entryHtml || `<p style="${paragraphStyle}"></p>`}`;
  }

  function shouldSuperscriptStyle(style) {
    const custom = getCustomStyle(style);
    if (custom) return custom.kind === "numeric" && custom.superscript;
    return ["vancouver", "acs", "american-chemical-society", "nature", "american-medical-association"].includes(normalizeStyleName(style));
  }

  function applyCitationFormatting(control, referenceLabel, style) {
    control.insertText(referenceLabel, Word.InsertLocation.replace);
    const citationRange = control.getRange();
    citationRange.font.superscript = shouldSuperscriptStyle(style);
  }

  function missingCitationPapersError(paperIds) {
    const uniqueIds = [...new Set(paperIds.map(String))];
    const ids = uniqueIds.slice(0, 10).join(", ");
    const remaining = uniqueIds.length > 10 ? `、ほか${uniqueIds.length - 10}件` : "";
    const error = new Error(`取得できない引用文献があります（文献ID: ${ids}${remaining}）。`);
    error.missingIds = uniqueIds;
    return error;
  }

  async function formatCompleteBibliography(paperIds, style) {
    const result = await formatBibliography(paperIds, style);
    if (Array.isArray(result.paperIds)) {
      const returned = new Set(result.paperIds.map(String));
      const missing = paperIds.filter((id) => !returned.has(String(id)));
      if (missing.length) throw missingCitationPapersError(missing);
    }
    if (!Array.isArray(result.entries) || result.entries.length !== paperIds.length ||
        result.entries.some(entry => typeof entry !== "string" || !entry.trim()) ||
        (result.paperIds != null && (!Array.isArray(result.paperIds) ||
          result.paperIds.length !== paperIds.length ||
          result.paperIds.some((id, i) => String(id) !== String(paperIds[i]))))) {
      throw new Error("参考文献の取得結果が本文引用と一致しないため、更新を中止しました。");
    }
    return result;
  }

  function assertRecognizedCitationControls(controlIds, citationsByControlId) {
    for (const controlId of controlIds) {
      if (!citationsByControlId.get(String(controlId))?.paperIds.length) {
        throw new Error("このアドインでは読み取れない引用があります。文書を変更せず中止しました。引用を挿入したアドインで開いてください。");
      }
    }
  }

  function requireCitationsForRefresh(numbering) {
    if (!numbering.orderedPaperIds.length) {
      throw new Error("読み取れる引用が0件のため、本文・参考文献・同期データを変更しませんでした。");
    }
  }

  function isBibliography(item) {
    return item.tag === BIBLIOGRAPHY_TAG || (!item.tag && item.title === "bunken bibliography");
  }

  async function readView(context) {
    const { contentControls, body } = context.document;
    context.load(contentControls, "items/id,items/tag,items/title,items/text,items/cannotEdit,items/cannotDelete");
    if (body) context.load(body, "text");
    await context.sync();

    // Never keep Word proxies across runs. Compare the actual text as well as IDs and order.
    const describe = control => ({
      id: String(control.id), tag: control.tag, title: control.title, text: control.text || "",
      cannotEdit: !!control.cannotEdit, cannotDelete: !!control.cannotDelete,
    });
    return {
      bodyText: body?.text || "",
      citations: contentControls.items.filter(item => item.tag === CITATION_TAG).map(describe),
      bibliographies: contentControls.items.filter(isBibliography).map(describe),
    };
  }

  function readDocumentView() {
    return Word.run(readView);
  }

  function inspectDocument(doc, view) {
    const blocked = [];
    const warnings = [];
    const records = mapCitationsByControlId(doc.citations);
    const visible = new Set(view.citations.map(item => item.id));
    const citationIds = new Set(doc.citations.map(c => String(c.citationId)));
    if (visible.size !== view.citations.length || records.size !== doc.citations.length ||
        citationIds.size !== doc.citations.length) {
      blocked.push("引用 ID または引用記録が重複しています。");
    }
    const orphaned = doc.citations.filter(c => !visible.has(String(c.controlId)));
    if (orphaned.length) warnings.push(`本文から削除された引用記録 ${orphaned.length} 件を除外します。`);
    const recordedOrder = doc.citations.filter(c => visible.has(String(c.controlId)));
    const reordered = recordedOrder.some((c, i) => String(c.controlId) !== view.citations[i]?.id);
    view.citations.forEach((control, i) => {
      const citation = records.get(control.id);
      const location = `本文の引用 ${i + 1}（${control.text || "空欄"}）`;
      if (!citation?.paperIds.length || citation.paperIds.some(id => !id.trim())) {
        blocked.push(`${location}: 読み取れない引用です。引用を挿入したアドインで確認してください。`);
        return;
      }
      if (control.cannotEdit) blocked.push(`${location}: 編集がロックされています。`);
      if (new Set(citation.paperIds).size !== citation.paperIds.length) {
        warnings.push(`${location}: 同じ引用内の重複文献をまとめます。`);
      }
      if (citation.renderedText && citation.renderedText !== control.text) {
        warnings.push(`${location}: 保存後に本文の表示が変更されています。`);
      }
    });
    if (view.bibliographies.length > 1) blocked.push("参考文献欄が重複しています。1 つに整理してください。");
    if (view.bibliographies.some(item => item.cannotDelete || item.cannotEdit)) {
      blocked.push("参考文献欄がロックされています。");
    }
    const bibliography = view.bibliographies[0];
    if (bibliography && doc.bibliographyControlId != null && String(doc.bibliographyControlId) !== bibliography.id) {
      blocked.push("参考文献欄の ID が保存記録と一致しません。");
    }
    return { blocked, warnings, reordered };
  }

  function missingDetails(id, doc, view, targets) {
    const target = Array.isArray(targets) && targets.find(t => t?.from === id);
    const title = paperTitleText(target?.fromTitle || findKnownPaper(id)?.title || doc.paperTitles?.[id]);
    const records = mapCitationsByControlId(doc.citations);
    const locations = [];
    let oldEntry = "";
    view.citations.forEach((control, i) => {
      const citation = records.get(control.id);
      if (!citation?.paperIds.includes(id)) return;
      if (!title && !oldEntry && view.bibliographies.length === 1) {
        const index = citation.paperIds.indexOf(id);
        const number = citation.referenceNumbers[index] || (index === 0 && citation.referenceNumber);
        const lines = bibliographyLines(view.bibliographies[0].text).filter(line => {
          const match = line.match(/^(?:\[(\d+)\]|(\d+)[.)])\s*/);
          return match && Number(match[1] || match[2]) === Number(number);
        });
        if (lines.length === 1) oldEntry = lines[0];
      }
      const label = [`本文の引用 ${i + 1}`, control.text, citation.locator].filter(Boolean).join(" / ");
      const synced = state.documentCitations.find(c => String(c.controlId) === control.id);
      const snippet = formatCitationContextSnippet({
        ...citation, contextText: citation.contextText || synced?.contextText,
      });
      locations.push([label, snippet].filter(Boolean).join("\n"));
    });
    return { title, locations, oldEntry };
  }

  function describeMissing(error, doc, view) {
    if (!error.missingIds?.length || error.details) return;
    error.details = new Map(error.missingIds.map(id => [id, missingDetails(id, doc, view, error.targets)]));
    const { title, locations, oldEntry } = error.details.get(error.missingIds[0]);
    error.message += [title || oldEntry, locations[0], "「整合性を確認」で引用先を確認してください。"].filter(Boolean).join(" ");
  }

  function checkForConflicts(doc, view, reviewed = false) {
    const { blocked, warnings } = inspectDocument(doc, view);
    if (blocked.length) throw new Error(blocked.join("\n"));
    if (!reviewed && warnings.length) {
      throw new Error(warnings.join(" ") + "「整合性を確認」で更新内容を確認してください。");
    }
  }

  async function prepareCitationRefresh(documentState, removeControlId = "", view, reviewed = false) {
    view = view || await readDocumentView();
    checkForConflicts(documentState, view, reviewed);
    const activeStyle = normalizeStyleName(documentState.style || getCurrentStyle());
    const orderedPaperIds = [];
    const nextById = mapCitationsByControlId(documentState.citations);
    const seenPaperIds = new Map();
    if (removeControlId && !view.citations.some(c => c.id === removeControlId && !c.cannotDelete)) {
      throw new Error("削除対象の引用が見つからないか、ロックされています。更新を中止しました。");
    }
    let nextCitations = view.citations.filter(c => c.id !== removeControlId).map(control => {
      const citation = nextById.get(control.id);
      const paperIds = [...new Set(citation.paperIds)];
      const referenceNumbers = paperIds.map(paperId => {
        if (!seenPaperIds.has(paperId)) {
          seenPaperIds.set(paperId, seenPaperIds.size + 1);
          orderedPaperIds.push(paperId);
        }
        return seenPaperIds.get(paperId);
      });
      return {
        ...citation, paperIds, style: activeStyle,
        referenceNumber: referenceNumbers[0], referenceNumbers, renderedText: "",
      };
    });

    if (isNumericStyle(activeStyle) && !getCustomStyle(activeStyle)) {
      nextCitations = nextCitations.map(function (citation) {
        return Object.assign({}, citation, {
          renderedText: formatReferenceLabels(citation.referenceNumbers, activeStyle),
        });
      });
    } else if (nextCitations.length > 0) {
      const flatItems = [];
      nextCitations.forEach(function (citation, citationIndex) {
        citation.paperIds.forEach(function (paperId, index) {
          flatItems.push({
            citationIndex,
            paperId,
            locator: citation.locator,
            referenceNumber: citation.referenceNumbers[index],
          });
        });
      });
      const response = await formatCitation({
        style: activeStyle,
        items: flatItems.map(function (item) {
          return {
            paperId: item.paperId,
            locator: item.locator,
            referenceNumber: item.referenceNumber,
          };
        }),
      });
      const renderedItems = response.items;
      if (!Array.isArray(renderedItems) || renderedItems.length !== flatItems.length ||
          renderedItems.some((item, i) => String(item?.paperId) !== String(flatItems[i].paperId) ||
            typeof item?.renderedText !== "string" || !item.renderedText.trim())) {
        throw new Error("文献の取得結果が本文引用と一致しないため、更新を中止しました。");
      }
      const renderedByCitation = new Map();
      renderedItems.forEach(function (item, index) {
        const source = flatItems[index];
        if (!source) {
          return;
        }
        const current = renderedByCitation.get(source.citationIndex) || [];
        current.push(item.renderedText);
        renderedByCitation.set(source.citationIndex, current);
      });
      nextCitations = nextCitations.map(function (citation, index) {
        return Object.assign({}, citation, {
          renderedText: (renderedByCitation.get(index) || []).join("; "),
        });
      });
    }

    return { activeStyle, orderedPaperIds, citations: nextCitations, view, removeControlId };
  }

  function documentChanged() {
    return new Error("文書または候補が変わりました。もう一度「整合性を確認」を実行してください。");
  }

  async function assertSettingsUnchanged(doc) {
    if (documentRevisions.get(doc) !== revisionOf(await readDocumentSettings())) throw documentChanged();
  }

  function bibliographyEntries(numbering, bibliography) {
    return isNumericStyle(numbering.activeStyle) && !getCustomStyle(numbering.activeStyle)
      ? numberBibliographyEntries(bibliography.entries, numbering.activeStyle)
      : bibliography.entries;
  }

  async function applyCitationRefresh(documentState, numbering, bibliography) {
    const { activeStyle, citations: nextCitations, view, removeControlId } = numbering;
    const html = bibliography && buildBibliographyHtml(bibliography.title, bibliographyEntries(numbering, bibliography));
    await assertSettingsUnchanged(documentState);
    await Word.run(async function (context) {
      const bodyEnd = bibliography && context.document.body.getRange(Word.RangeLocation.end);
      if (bodyEnd) bodyEnd.load("font/name,font/size");
      const current = await readView(context);
      if (JSON.stringify(current) !== JSON.stringify(view)) throw documentChanged();
      const controls = context.document.contentControls.items;
      const byId = new Map(controls.filter(c => c.tag === CITATION_TAG).map(c => [String(c.id), c]));

      // Issue all edits in one batch, only after every lookup and the last document check.
      if (removeControlId) byId.get(removeControlId).delete(false);
      for (const citation of nextCitations) {
        applyCitationFormatting(byId.get(String(citation.controlId)), citation.renderedText, activeStyle);
      }
      let control;
      if (bibliography) {
        const bibliographyFontName = bodyEnd.font.name;
        const bibliographyFontSize = bodyEnd.font.size;
        controls.filter(isBibliography).forEach(item => item.delete(false));
        control = context.document.body.getRange(Word.RangeLocation.end).insertContentControl();
        control.tag = BIBLIOGRAPHY_TAG;
        control.title = "bunken bibliography";
        control.insertHtml(html, Word.InsertLocation.replace);
        const bibliographyRange = control.getRange();
        if (bibliographyFontName) bibliographyRange.font.name = bibliographyFontName;
        if (bibliographyFontSize) bibliographyRange.font.size = bibliographyFontSize;
        context.load(control, "id");
      }
      await context.sync();
      if (control) documentState.bibliographyControlId = control.id;
    });

    documentState.citations = nextCitations;
    try {
      documentState.citations = await collectCitationContextTexts(nextCitations);
    } catch {
      // The text has already changed. Persist the new links even if paragraph reads fail.
      numbering.contextUnavailable = true;
    }
    documentState.documentTitle = getCurrentDocumentTitle();
    documentState.style = activeStyle;
    return numbering;
  }

  async function refreshCitationsForStyle(documentState, requireNonEmpty = false) {
    const view = await readDocumentView();
    try {
      const numbering = await prepareCitationRefresh(documentState, "", view);
      if (requireNonEmpty) requireCitationsForRefresh(numbering);
      if (numbering.orderedPaperIds.length && isNumericStyle(numbering.activeStyle) && !getCustomStyle(numbering.activeStyle)) {
        await formatCompleteBibliography(numbering.orderedPaperIds, numbering.activeStyle);
      }
      return applyCitationRefresh(documentState, numbering);
    } catch (error) {
      describeMissing(error, documentState, view);
      throw error;
    }
  }

  async function renumberDocumentCitations() {
    const documentState = await loadDocumentState();
    const numbering = await refreshCitationsForStyle(documentState);
    await saveAndSyncDocumentState(documentState);
    return {
      documentState,
      orderedPaperIds: numbering.orderedPaperIds,
    };
  }

  async function prepareBibliographyRefresh(documentState, removeControlId = "", view, reviewed = false) {
    view = view || await readDocumentView();
    try {
      const doc = { ...documentState, style: getCurrentStyle() };
      const numbering = await prepareCitationRefresh(doc, removeControlId, view, reviewed);
      if (!removeControlId) requireCitationsForRefresh(numbering);
      const bibliography = await formatCompleteBibliography(numbering.orderedPaperIds, numbering.activeStyle);
      return { numbering, bibliography, explicitRemoval: Boolean(removeControlId) };
    } catch (error) {
      describeMissing(error, documentState, view);
      throw error;
    }
  }

  async function updateBibliographyFromState(documentState, prepared) {
    const { numbering, bibliography } = prepared || await prepareBibliographyRefresh(documentState);
    clearReviews();
    await applyCitationRefresh(documentState, numbering, bibliography);

    const sync = await saveAndSyncDocumentState(documentState, prepared?.explicitRemoval === true);
    const contextCount = (documentState.citations || []).filter(function (citation) {
      return !!citation.contextText;
    }).length;
    return {
      orderedPaperIds: numbering.orderedPaperIds,
      bibliography,
      contextCount,
      contextUnavailable: numbering.contextUnavailable,
      sync,
    };
  }

  function readDocumentSettings() {
    return new Promise(function (resolve, reject) {
      Office.context.document.settings.refreshAsync(function (result) {
        if (result.status !== Office.AsyncResultStatus.Succeeded) {
          reject(new Error("document settings refresh failed"));
          return;
        }
        resolve(Office.context.document.settings.get(DOCUMENT_STATE_KEY));
      });
    });
  }

  function revisionOf(settings) {
    return JSON.stringify([Office.context.document.url, settings]);
  }

  async function loadDocumentState() {
    const raw = await readDocumentSettings();
    const documentState = normalizeDocumentState(raw);
    documentRevisions.set(documentState, revisionOf(raw));
    restoreCustomStyles(documentState);
    return documentState;
  }

  function saveDocumentState(nextState) {
    return new Promise(function (resolve, reject) {
      Office.context.document.settings.set(DOCUMENT_STATE_KEY, nextState);
      Office.context.document.settings.saveAsync(function (result) {
        if (result.status !== Office.AsyncResultStatus.Succeeded) {
          reject(new Error("文書設定を保存できませんでした。本文と引用記録を確認してください。"));
          return;
        }
        documentRevisions.set(nextState, revisionOf(nextState));
        resolve();
      });
    });
  }

  function buildCitationSyncPayload(documentState) {
    return {
      wordDocumentId: documentState.wordDocumentId,
      title: documentState.documentTitle || getCurrentDocumentTitle(),
      style: normalizeStyleName(documentState.style),
      locale: "ja-JP",
      citations: (documentState.citations || []).map(function (citation, citationIndex) {
        return {
          citationId: citation.citationId,
          controlId: String(citation.controlId || ""),
          renderedText: citation.renderedText || "",
          contextText: citation.contextText || "",
          sortOrder: citationIndex + 1,
          items: (citation.paperIds || []).map(function (paperId, itemIndex) {
            return {
              paperId: String(paperId),
              locator: citation.locator || null,
              referenceNumber: Array.isArray(citation.referenceNumbers)
                ? citation.referenceNumbers[itemIndex] || null
                : citation.referenceNumber || null,
            };
          }),
        };
      }),
    };
  }

  async function syncDocumentCitations(documentState, allowEmpty = false) {
    if (!(state.auth && state.auth.accessToken)) {
      return { synced: false, reason: "not_authenticated" };
    }
    return fetchJson(`${API_BASE_URL}/api/addin/documents/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...buildCitationSyncPayload(documentState), allowEmpty }),
    });
  }

  async function fetchDocumentCitations(wordDocumentId) {
    const url = new URL("/api/addin/documents/citations", API_BASE_URL);
    url.searchParams.set("wordDocumentId", wordDocumentId);
    return fetchJson(url.toString(), { method: "GET" });
  }

  async function loadDocumentCitationSummary(documentState) {
    if (!(state.auth && state.auth.accessToken)) {
      state.documentCitations = [];
      state.documentInfo = null;
      state.documentSyncIssues = [];
      renderDocumentCitations();
      renderDocumentSyncIssues();
      return;
    }
    const response = await fetchDocumentCitations(documentState.wordDocumentId);
    state.documentInfo = response.document || null;
    state.documentCitations = response.citations || [];
    renderDocumentCitations();
  }

  async function saveAndSyncDocumentState(documentState, allowEmpty = false) {
    if (!allowEmpty && !documentState.citations?.length) {
      throw new Error("引用が0件のため、同期記録を変更しませんでした。");
    }
    if (documentRevisions.get(documentState) !== revisionOf(await readDocumentSettings())) {
      throw new Error("操作中に文書設定が変わったため、設定を上書きせず同期を中止しました。本文と引用記録を確認してください。");
    }
    documentState.wordDocumentId = documentState.wordDocumentId || buildWordDocumentId();
    documentState.documentTitle = getCurrentDocumentTitle();
    const ids = new Set(documentState.citations.flatMap(citation => citation.paperIds));
    documentState.paperTitles = Object.fromEntries(Array.from(ids, id => [
      id, documentState.paperTitles?.[id] || paperTitleText(findKnownPaper(id)?.title),
    ]).filter(([, title]) => typeof title === "string" && title));
    await saveDocumentState(documentState);
    try {
      return await syncDocumentCitations(documentState, allowEmpty);
    } catch (error) {
      console.warn("bunken document citation sync failed", error);
      return {
        synced: false,
        error: error && error.message ? error.message : "sync failed",
      };
    }
  }

  async function searchPapers(query, useFilters = true) {
    const url = new URL("/api/addin/papers", API_BASE_URL);
    url.searchParams.set("q", query);
    const tagFilter = tagFilterInput.value.trim();
    const collectionFilter = collectionFilterInput.value.trim();
    if (useFilters && tagFilter) {
      url.searchParams.set("tag", tagFilter);
    }
    if (useFilters && collectionFilter) {
      url.searchParams.set("collection", collectionFilter);
    }
    const response = await fetchJson(url.toString(), {
      method: "GET",
      headers: {
        "X-Bunken-User-Id": state.auth && state.auth.userId ? state.auth.userId : "",
        "X-Bunken-Username": state.auth && state.auth.username ? state.auth.username : "",
        "X-Bunken-Email": state.auth && state.auth.email ? state.auth.email : "",
      },
    });
    return response.items || [];
  }

  async function refreshPaperViews() {
    const activeQuery = searchInput.value.trim();
    const searchPromise = activeQuery ? searchPapers(activeQuery) : Promise.resolve([]);
    const libraryPromise = state.isLibraryOpen ? searchPapers("") : Promise.resolve(state.libraryResults);
    const [searchItems, libraryItems] = await Promise.all([searchPromise, libraryPromise]);

    state.results = searchItems;
    state.libraryResults = libraryItems;
    state.hasLoadedLibrary = state.isLibraryOpen ? true : state.hasLoadedLibrary;

    searchMessage.textContent = activeQuery
      ? (searchItems.length === 0 ? "一致する文献はありません。" : `${searchItems.length} 件見つかりました。`)
      : "タイトル、著者、雑誌名で検索できます。";

    if (state.isLibraryOpen) {
      libraryMessage.textContent = libraryItems.length === 0
        ? "文献がまだありません。"
        : `${libraryItems.length} 件の文献を表示しています。`;
    }

    renderResults();
    renderLibraryResults();
  }

  async function formatCitation(payload) {
    return fetchJson(`${API_BASE_URL}/api/addin/citations/format`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bunken-User-Id": state.auth && state.auth.userId ? state.auth.userId : "",
        "X-Bunken-Username": state.auth && state.auth.username ? state.auth.username : "",
        "X-Bunken-Email": state.auth && state.auth.email ? state.auth.email : "",
      },
      body: JSON.stringify(Object.assign({}, payload, { customStyle: getCustomStyle(payload.style) })),
    });
  }

  async function formatBibliography(paperIds, style) {
    return fetchJson(`${API_BASE_URL}/api/addin/bibliography/format`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bunken-User-Id": state.auth && state.auth.userId ? state.auth.userId : "",
        "X-Bunken-Username": state.auth && state.auth.username ? state.auth.username : "",
        "X-Bunken-Email": state.auth && state.auth.email ? state.auth.email : "",
      },
      body: JSON.stringify({ paperIds, style, customStyle: getCustomStyle(style) }),
    });
  }

  async function login(email, password) {
    return fetchJson(`${API_BASE_URL}/api/addin/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  }

  async function loadSession() {
    return fetchJson(`${API_BASE_URL}/api/addin/auth/session`, { method: "POST" });
  }

  loginButton.addEventListener("click", async function () {
    setBusy(true);
    authMessage.textContent = "ログイン中...";
    try {
      const session = await login(emailInput.value.trim(), passwordInput.value);
      saveAuthState(session);
      const documentState = await loadDocumentState();
      await loadDocumentCitationSummary(documentState);
      passwordInput.value = "";
      authMessage.textContent = "ログインできました。";
      setStatus("bunkenn にログインしました。");
    } catch (error) {
      authMessage.textContent = error && error.message ? error.message : "ログインに失敗しました。";
      setStatus(authMessage.textContent);
    } finally {
      setBusy(false);
    }
  });

  logoutButton.addEventListener("click", function () {
    ++state.citationSelectionVersion;
    window.clearTimeout(state.citationSelectionTimerId);
    saveAuthState(null);
    state.results = [];
    state.documentCitations = [];
    state.documentInfo = null;
    state.documentSyncIssues = [];
    state.editingCitationControlId = "";
    state.editingCitation = null;
    state.selectedPaper = null;
    state.isDocumentCitationsOpen = false;
    state.hasLoadedDocumentCitations = false;
    searchInput.value = "";
    tagFilterInput.value = "";
    collectionFilterInput.value = "";
    searchResults.innerHTML = "";
    renderDocumentCitationsPanelState();
    renderDocumentCitations();
    renderDocumentSyncIssues();
    authMessage.textContent = "bunkenn のアカウントでログインすると、その人の文献だけが表示されます。";
    renderCitationEditPanel();
    selectionMessage.textContent = "文献を選ぶと本文に引用を挿入できます。";
    setStatus("ログアウトしました。");
  });

  searchInput.addEventListener("input", function () {
    const query = searchInput.value.trim();
    if (state.searchTimerId) { window.clearTimeout(state.searchTimerId); }
    if (!query && !tagFilterInput.value.trim() && !collectionFilterInput.value.trim()) {
      state.results = [];
      searchMessage.textContent = "タイトル、著者、雑誌名、DOI、年、タグ、コレクションで検索できます。";
      renderResults();
      return;
    }
    state.searchTimerId = window.setTimeout(async function () {
      setBusy(true);
      searchMessage.textContent = "検索中...";
      try {
        state.results = await searchPapers(query);
        searchMessage.textContent = state.results.length === 0
          ? "一致する文献はありません。"
          : `${state.results.length} 件見つかりました。`;
        renderResults();
      } catch (error) {
        searchMessage.textContent = formatOfficeError(error, "検索に失敗しました。");
      } finally {
        setBusy(false);
      }
    }, 350);
  });

  [tagFilterInput, collectionFilterInput].forEach(function (input) {
    input.addEventListener("input", function () {
      if (state.searchTimerId) { window.clearTimeout(state.searchTimerId); }
      state.searchTimerId = window.setTimeout(async function () {
        setBusy(true);
        searchMessage.textContent = "絞り込み中...";
        try {
          await refreshPaperViews();
        } catch (error) {
          searchMessage.textContent = formatOfficeError(error, "絞り込みに失敗しました。");
        } finally {
          setBusy(false);
        }
      }, 350);
    });
  });

  refreshPapersButton.addEventListener("click", async function () {
    setBusy(true);
    searchMessage.textContent = "文献を更新しています...";
    if (state.isLibraryOpen) {
      libraryMessage.textContent = "文献一覧を更新しています...";
    }
    try {
      await refreshPaperViews();
      setStatus("文献一覧を更新しました。");
    } catch (error) {
      const message = formatOfficeError(error, "文献の更新に失敗しました。");
      searchMessage.textContent = message;
      if (state.isLibraryOpen) {
        libraryMessage.textContent = message;
      }
      setStatus(message);
    } finally {
      setBusy(false);
    }
  });

  libraryToggleButton.addEventListener("click", async function () {
    state.isLibraryOpen = !state.isLibraryOpen;
    renderLibraryState();
    if (!state.isLibraryOpen || state.hasLoadedLibrary) {
      return;
    }

    setBusy(true);
    libraryMessage.textContent = "文献一覧を読み込んでいます...";
    try {
      state.libraryResults = await searchPapers("");
      state.hasLoadedLibrary = true;
      libraryMessage.textContent = state.libraryResults.length === 0
        ? "文献がまだありません。"
        : `${state.libraryResults.length} 件の文献を表示しています。`;
      renderLibraryResults();
    } catch (error) {
      libraryMessage.textContent = formatOfficeError(error, "文献一覧の読み込みに失敗しました。");
    } finally {
      setBusy(false);
    }
  });

  documentCitationsToggleButton.addEventListener("click", async function () {
    state.isDocumentCitationsOpen = !state.isDocumentCitationsOpen;
    renderDocumentCitationsPanelState();
    renderDocumentCitations();
    if (!state.isDocumentCitationsOpen || state.hasLoadedDocumentCitations) {
      return;
    }

    setBusy(true);
    documentCitationsMessage.textContent = "この文書の引用を読み込んでいます...";
    try {
      const documentState = await loadDocumentState();
      await loadDocumentCitationSummary(documentState);
      state.hasLoadedDocumentCitations = true;
    } catch (error) {
      const message = error && error.message ? error.message : "この文書の引用を読み込めませんでした。";
      documentCitationsMessage.textContent = message;
      setStatus(message);
    } finally {
      setBusy(false);
    }
  });

  insertCitationButton.addEventListener("click", async function () {
    await insertSelectedPaperCitation(state.selectedPaper);
  });

  loadSelectedCitationButton.addEventListener("click", async function () {
    setBusy(true);
    setStatus("選択中の引用を読み込んでいます。");
    try {
      await loadSelectedCitationForEditing();
    } catch (error) {
      setStatus(error && error.message ? error.message : "選択中の引用を読み込めませんでした。");
    } finally {
      setBusy(false);
    }
  });

  saveCitationLocatorButton.addEventListener("click", async function () {
    setBusy(true);
    setStatus("引用のページ番号を保存しています。");
    try {
      await saveSelectedCitationLocator();
    } catch (error) {
      setStatus(error && error.message ? error.message : "引用のページ番号を保存できませんでした。");
    } finally {
      setBusy(false);
    }
  });

  addPaperToCitationButton.addEventListener("click", async function () {
    setBusy(true);
    setStatus("選択中の引用に文献を追加しています。");
    try {
      await addSelectedPaperToEditingCitation();
    } catch (error) {
      setStatus(error && error.message ? error.message : "選択中の引用に文献を追加できませんでした。");
    } finally {
      setBusy(false);
    }
  });

  deleteCitationButton.addEventListener("click", async function () {
    setBusy(true);
    setStatus("引用を削除しています。");
    try {
      await deleteEditingCitation();
    } catch (error) {
      setStatus(error && error.message ? error.message : "引用を削除できませんでした。");
    } finally {
      setBusy(false);
    }
  });

  refreshDocumentCitationsButton.addEventListener("click", async function () {
    setBusy(true);
    documentCitationsMessage.textContent = "この文書の引用を更新しています...";
    try {
      const documentState = await loadDocumentState();
      const controls = await getCitationControlIdsInDocument();
      assertRecognizedCitationControls(controls, mapCitationsByControlId(documentState.citations));
      if (!controls.length || controls.length !== documentState.citations.length) {
        throw new Error("本文と引用記録が一致しません。先に参考文献を更新してください。");
      }
      documentState.citations = await collectCitationContextTexts(documentState.citations || []);
      const contextCount = (documentState.citations || []).filter(function (citation) {
        return !!citation.contextText;
      }).length;
      const sync = await saveAndSyncDocumentState(documentState);
      if (!sync?.synced) throw new Error("引用一覧を同期できません。参考文献を更新して引用先を確認してください。");
      await loadDocumentCitationSummary(documentState);
      state.hasLoadedDocumentCitations = true;
      await checkDocumentCitationSync(documentState);
      setStatus(`この文書の引用一覧を更新しました。引用文同期: ${contextCount}/${(documentState.citations || []).length}件`);
    } catch (error) {
      const message = error && error.message ? error.message : "この文書の引用一覧の更新に失敗しました。";
      documentCitationsMessage.textContent = message;
      setStatus(message);
    } finally {
      setBusy(false);
    }
  });

  checkDocumentCitationsButton.addEventListener("click", async function () {
    setBusy(true);
    documentCitationsMessage.textContent = "引用の同期状態を確認しています...";
    try {
      const documentState = await loadDocumentState();
      await loadDocumentCitationSummary(documentState);
      state.hasLoadedDocumentCitations = true;
      const issues = await checkDocumentCitationSync(documentState);
      setStatus(issues.length === 0 ? "引用の同期状態は正常です。" : "引用の同期確認が必要です。");
    } catch (error) {
      const message = error && error.message ? error.message : "引用の同期チェックに失敗しました。";
      documentCitationsMessage.textContent = message;
      setStatus(message);
    } finally {
      setBusy(false);
    }
  });

  repairDocumentCitationsButton.addEventListener("click", async function () {
    setBusy(true);
    setStatus("引用同期を修復しています。");
    try {
      const documentState = await loadDocumentState();
      await refreshCitationsForStyle(documentState, true);
      const sync = await saveAndSyncDocumentState(documentState);
      if (!sync?.synced) throw new Error("引用を更新しましたが、同期は未完了です。再試行してください。");
      await loadDocumentCitationSummary(documentState);
      state.hasLoadedDocumentCitations = true;
      const issues = await checkDocumentCitationSync(documentState);
      setStatus(issues.length === 0 ? "引用同期を修復しました。" : "一部の引用は手動確認が必要です。");
    } catch (error) {
      setStatus(error && error.message ? error.message : "引用同期の修復に失敗しました。");
    } finally {
      setBusy(false);
    }
  });

  newStyleButton.addEventListener("click", function () { openStyleEditor(""); });
  editStyleButton.addEventListener("click", function () { openStyleEditor(getCurrentStyle()); });
  cancelStyleButton.addEventListener("click", closeStyleEditor);
  saveStyleButton.addEventListener("click", saveCustomStyle);
  [styleNameInput, styleCitationTemplate, styleBibliographyTemplate, styleSuperscript].forEach(function (element) {
    element.addEventListener("input", scheduleStylePreview);
  });
  styleKindSelect.addEventListener("change", function () {
    resetStyleTemplates();
    scheduleStylePreview();
  });

  styleSelect.addEventListener("change", async function () {
    if (customStyleInput) {
      customStyleInput.value = "";
    }
    setBusy(true);
    setStatus("引用スタイルを更新しています。");
    try {
      const documentState = await loadDocumentState();
      documentState.style = getCurrentStyle();
      await updateBibliographyFromState(documentState);
      await loadDocumentCitationSummary(documentState);
      state.hasLoadedDocumentCitations = true;
      setStatus("引用スタイルを更新しました。");
    } catch (error) {
      setStatus(error && error.message ? error.message : "引用スタイルの更新に失敗しました。");
    } finally {
      setBusy(false);
    }
  });

  if (customStyleInput) {
    customStyleInput.addEventListener("change", async function () {
      setBusy(true);
      setStatus("引用スタイルを更新しています。");
      try {
        const documentState = await loadDocumentState();
        documentState.style = getCurrentStyle();
        syncStyleSelection(documentState.style);
        await updateBibliographyFromState(documentState);
        await loadDocumentCitationSummary(documentState);
        state.hasLoadedDocumentCitations = true;
        setStatus("引用スタイルを更新しました。");
      } catch (error) {
        setStatus(error && error.message ? error.message : "引用スタイルの更新に失敗しました。");
      } finally {
        setBusy(false);
      }
    });
  }

  function clearReviews() {
    pendingMerge = null;
    pendingPreview = null;
    mergeReview.classList.add("hidden");
    updateReview.classList.add("hidden");
    document.getElementById("merge-targets").textContent = "";
    document.getElementById("repair-items").replaceChildren();
    reviewContent.replaceChildren();
    reviewFeedback.textContent = "";
  }

  function reviewLine(parent, text, className = "", tag = "p") {
    const line = document.createElement(tag);
    line.className = className;
    line.textContent = text;
    parent.appendChild(line);
    return line;
  }

  async function reviewSource(previous) {
    const doc = await loadDocumentState();
    const view = await readDocumentView();
    const style = getCurrentStyle();
    const auth = state.auth;
    if (previous && (auth !== previous.auth || style !== previous.style ||
        documentRevisions.get(doc) !== documentRevisions.get(previous.doc) ||
        JSON.stringify(view) !== JSON.stringify(previous.view))) {
      throw documentChanged();
    }
    const inspection = inspectDocument(doc, view);
    if (!view.citations.length) inspection.blocked.unshift("読み取れる引用が0件のため、更新を中止しました。");
    return { doc, view, style, auth, inspection };
  }

  function mergePlan(error, source) {
    if (!error.missingIds?.length) return null;
    const { doc, view } = source;
    const records = mapCitationsByControlId(doc.citations);
    const ids = new Set(view.citations.flatMap(c => records.get(c.id)?.paperIds || []));
    const missing = error.missingIds;
    if (missing.some(id => !ids.has(id))) return null;
    const choices = new Map();
    const targets = Array.isArray(error.targets) ? error.targets : [];
    for (const id of missing) {
      const matches = targets.filter(t => t?.from === id);
      const target = matches[0];
      if (matches.length === 1 && typeof target.to === "string" && target.to.trim() &&
          !missing.includes(target.to)) {
        choices.set(id, { id: target.to, title: target.toTitle || "", fromTitle: target.fromTitle || "" });
      }
    }
    const history = JSON.stringify([missing, [...choices]]);
    return { source, missing, choices, history, details: error.details, manual: choices.size < missing.length };
  }

  function repairLabel(paper) {
    return [paperTitleText(paper.title), paper.authors, formatPaperMetadataLine(paper), `ID: ${paper.id}`]
      .filter(Boolean).join(" / ");
  }

  function repairSearch(row, plan, id, label) {
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = "タイトル、著者、DOI など";
    input.setAttribute("aria-label", `${label} の修復先を検索`);
    form.appendChild(input);
    const button = reviewLine(form, "検索", "toggle-button", "button");
    button.type = "submit";
    row.appendChild(form);
    const message = reviewLine(row, "修復先：未選択", "review-after");
    const results = reviewLine(row, "", "list", "div");

    input.addEventListener("input", () => {
      plan.choices.delete(id);
      message.textContent = "修復先：未選択";
      results.replaceChildren();
      updateDisabledState();
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (state.isBusy || pendingMerge !== plan) return;
      const query = input.value.trim();
      plan.choices.delete(id);
      results.replaceChildren();
      setBusy(true);
      message.textContent = "検索中...";
      try {
        const papers = await searchPapers(query, false);
        if (pendingMerge !== plan || state.auth !== plan.source.auth) return;
        const available = papers.filter(p => p?.id && !plan.missing.includes(String(p.id)));
        message.textContent = available.length ? `修復先の候補：${available.length} 件` : "一致する文献はありません。";
        renderPaperList(results, available, paper => {
          if (state.isBusy || pendingMerge !== plan) return;
          plan.choices.set(id, { id: String(paper.id), title: paper.title, query, label: repairLabel(paper) });
          message.textContent = "修復先：" + repairLabel(paper);
          results.replaceChildren();
          updateDisabledState();
        });
      } catch (error) {
        message.textContent = error.message || "検索に失敗しました。";
      } finally {
        setBusy(false);
      }
    });
  }

  async function showMergeReview(plan, error) {
    clearReviews();
    pendingMerge = plan;
    const { doc, view } = plan.source;
    const records = mapCitationsByControlId(doc.citations);
    const affected = view.citations.map(c => records.get(c.id)).filter(c => c.paperIds.some(id => plan.missing.includes(id)));
    try {
      const live = await collectCitationContextTexts(affected);
      const withContext = { ...doc, citations: live.map((c, i) => ({
        ...c, contextText: c.contextText || affected[i].contextText,
      })) };
      for (const id of plan.missing) {
        plan.details.set(id, missingDetails(id, withContext, view, error.targets));
      }
    } catch {
      // Older Word hosts may not expose paragraph ranges. Keep the saved snippets.
    }
    const targets = document.getElementById("merge-targets");
    targets.textContent = [...plan.choices].map(([id, target]) =>
      (plan.details.get(id).title || id) + " → " + (paperTitleText(target.title) || target.id)).join("\n");
    const items = document.getElementById("repair-items");
    const warnings = reviewSummary(plan.source);
    reviewLine(items, `本文引用 ${view.citations.length} 箇所 / 未解決 ${plan.missing.length} 件`, "message");
    if (warnings.length) reviewLine(items, warnings.join("\n"), "review-warning");
    for (const id of plan.missing) {
      const { title, locations, oldEntry } = plan.details.get(id);
      const row = reviewLine(items, "", "review-row", "div");
      reviewLine(row, `変更元：${title || "タイトル不明"}（ID: ${id}）`, "citation-label");
      if (oldEntry) reviewLine(row, "現在の参考文献欄：" + oldEntry, "review-before");
      for (const location of locations) reviewLine(row, location, "review-before");
      const choice = plan.choices.get(id);
      if (choice) reviewLine(row, "統合先：" + repairLabel(choice), "review-after");
      else repairSearch(row, plan, id, title || id);
    }
    applyMergeButton.textContent = plan.preview
      ? "変更内容を確認" : "統合先に変更して参考文献を更新";
    mergeReview.classList.remove("hidden");
    setStatus(plan.manual ? error.message + " 修復先を検索して選んでください。" :
      "統合先を確認してください。文書はまだ変更していません。");
  }

  async function prepareRepair(plan) {
    const source = await reviewSource(plan.source);
    const { doc, view } = source;
    let current;
    try {
      await prepareBibliographyRefresh(doc, "", view, true);
    } catch (error) {
      current = mergePlan(error, source);
      if (!current) throw error;
    }
    if (current?.history !== plan.history) throw documentChanged();
    const queries = new Map();
    for (const id of plan.missing) {
      const choice = plan.choices.get(id);
      if (!choice) throw documentChanged();
      if (choice.query !== undefined) {
        if (!queries.has(choice.query)) queries.set(choice.query, await searchPapers(choice.query, false));
        const matches = queries.get(choice.query).filter(p => String(p.id) === choice.id);
        if (matches.length !== 1 || repairLabel(matches[0]) !== choice.label) throw documentChanged();
      }
      rememberTitle(doc, choice);
    }
    for (const citation of doc.citations) {
      citation.paperIds = [...new Set(citation.paperIds.map(id => plan.choices.get(id)?.id || id))];
    }
    const prepared = await prepareBibliographyRefresh(doc, "", view, true);
    if (!Array.isArray(prepared.bibliography.paperIds)) {
      throw new Error("修復先の文献 ID を確認できないため、更新を中止しました。");
    }
    return { source, prepared, plan };
  }

  function bibliographyLines(text) {
    return text.split(/\r\n?|\n|\v/).map(line => line.trim()).filter(Boolean);
  }

  function reviewSummary(source) {
    const { view, inspection } = source;
    const warnings = [...inspection.blocked, ...inspection.warnings];
    if (inspection.reordered) warnings.push("保存された引用順と本文の順番が異なります。本文の初出順で振り直します。");
    if (!view.bibliographies.length) warnings.push("参考文献欄がありません。");
    for (const block of view.bibliographies) {
      const lines = bibliographyLines(block.text).map(stripLeadingBibliographyNumber);
      if (new Set(lines).size !== lines.length) warnings.push("参考文献欄に重複の可能性がある項目があります。");
    }
    return warnings;
  }

  function showPreview(source, prepared, plan = null) {
    clearReviews();
    const { view, doc } = source;
    const warnings = reviewSummary(source);
    const summary = reviewLine(reviewContent, "", "message");
    const issues = reviewLine(reviewContent, "", "review-warning");
    updateReview.classList.remove("hidden");
    applyPreviewButton.classList.toggle("hidden", !prepared);
    if (!prepared) {
      summary.textContent = "未解決の項目があるため更新できません。";
      issues.textContent = warnings.join("\n");
      setStatus(warnings[0]);
      return;
    }
    const { numbering, bibliography } = prepared;
    const records = mapCitationsByControlId(doc.citations);
    const before = view.bibliographies[0]?.text || "";
    const after = [bibliography.title, ...bibliographyEntries(numbering, bibliography).map(entry =>
      normalizeChemicalBondText(entry).replace(/<\/?(sub|sup)>/gi, ""))];
    const oldLines = bibliographyLines(before);
    if (view.bibliographies.length && oldLines.join("\n") !== after.join("\n")) {
      warnings.push("参考文献の件数・内容または並びが更新後と異なります。");
    }
    if (plan) {
      for (const id of plan.missing) {
        const { title, locations, oldEntry } = plan.details.get(id);
        const choice = plan.choices.get(id);
        const row = reviewLine(reviewContent, "", "review-row", "div");
        reviewLine(row, `変更元：${title || oldEntry || "タイトル不明"}（ID: ${id}）\n${locations.join("\n")}`, "review-before");
        reviewLine(row, "修復先：" + (choice.label || repairLabel(choice)), "review-after");
      }
    }
    let changed = 0;
    let renumbered = 0;
    const details = reviewLine(reviewContent, "", "", "details");
    reviewLine(details, "本文引用（初出順）", "", "summary");
    numbering.citations.forEach((citation, i) => {
      const control = view.citations[i];
      const record = records.get(control.id);
      const oldNumbers = record.referenceNumbers.length ? record.referenceNumbers : [record.referenceNumber];
      const newNumbers = citation.referenceNumbers;
      if (oldNumbers.join() !== newNumbers.join()) renumbered++;
      if (control.text !== citation.renderedText) changed++;
      const row = reviewLine(details, "", "review-row", "div");
      reviewLine(row, [`引用 ${i + 1}`, citation.locator].filter(Boolean).join(" / "), "citation-label");
      reviewLine(row, `更新前：${control.text || "空欄"}`, "review-before");
      reviewLine(row, `更新後：${citation.renderedText}（文献番号 ${newNumbers.join(", ")}）`, "review-after");
    });
    if (renumbered) warnings.push(`引用番号の変更：${renumbered} 箇所`);
    if (changed) warnings.push(`本文の表示変更：${changed} 箇所`);
    details.open = !!(changed || renumbered);
    const refs = reviewLine(reviewContent, "", "", "details");
    reviewLine(refs, "参考文献", "", "summary");
    const row = reviewLine(refs, "", "review-row", "div");
    reviewLine(row, "更新前：\n" + (before || "なし"), "review-before");
    reviewLine(row, "更新後：\n" + after.join("\n"), "review-after");
    refs.open = oldLines.join("\n") !== after.join("\n");
    summary.textContent = `本文引用 ${view.citations.length} 箇所 / 参照文献 ${numbering.orderedPaperIds.length} 件 / 未解決 0 件`;
    issues.textContent = warnings.join("\n") || "引用順・表示・参考文献は一致しています。";
    applyPreviewButton.textContent = plan ? "この修復先に変更して更新" : "この内容で更新";
    pendingPreview = { source, prepared, plan };
    setStatus("更新前後を確認してください。文書はまだ変更していません。");
  }

  async function finishUpdate({ source, prepared, plan }) {
    if (state.auth !== source.auth || source.style !== getCurrentStyle()) throw documentChanged();
    const result = await updateBibliographyFromState(source.doc, prepared);
    updateEditingCitationFromDocumentState(source.doc);
    const action = plan ? (plan.manual ? "引用先を変更し、" : "統合先に引用を変更し、") : "";
    const done = action + "参考文献を更新しました。";
    if (result.sync?.synced === false) {
      setStatus(done + "アプリへの同期は再試行してください。");
      return;
    }
    try {
      await loadDocumentCitationSummary(source.doc);
      state.hasLoadedDocumentCitations = true;
      setStatus(done + (result.contextUnavailable
        ? "文脈の再取得に失敗しました。引用一覧を更新してください。"
        : `引用文同期: ${result.contextCount}/${source.doc.citations.length}件`));
    } catch {
      setStatus(done + "引用一覧の再読み込みに失敗しました。");
    }
  }

  async function runReview(action) {
    if (state.isBusy || !state.auth?.accessToken) return;
    setBusy(true);
    setStatus("本文引用と参考文献を確認しています。");
    try {
      await action();
    } catch (error) {
      clearReviews();
      setStatus(error.message || "引用と参考文献を確認できませんでした。");
    } finally {
      setBusy(false);
      if (pendingMerge) document.getElementById("merge-heading").focus();
      else if (!updateReview.classList.contains("hidden")) document.getElementById("review-heading").focus();
      else {
        reviewFeedback.textContent = status.textContent;
        reviewFeedback.focus();
      }
    }
  }

  async function startReview(preview) {
    clearReviews();
    const source = await reviewSource();
    const { doc, view, inspection } = source;
    if (inspection.blocked.length) return showPreview(source, null);
    let prepared;
    try {
      prepared = await prepareBibliographyRefresh(doc, "", view, true);
    } catch (error) {
      const plan = mergePlan(error, source);
      if (!plan) throw error;
      plan.preview = preview || plan.manual || !!inspection.warnings.length;
      return showMergeReview(plan, error);
    }
    if (preview || inspection.warnings.length) return showPreview(source, prepared);
    return finishUpdate({ source, prepared });
  }

  function cancelReview() {
    clearReviews();
    renderCitationEditPanel();
    updateDisabledState();
    setStatus("文書を変更せずにキャンセルしました。");
    previewButton.focus();
  }

  cancelMergeButton.addEventListener("click", cancelReview);
  cancelPreviewButton.addEventListener("click", cancelReview);
  refreshBibliographyButton.addEventListener("click", () => runReview(() => startReview(false)));
  previewButton.addEventListener("click", () => runReview(() => startReview(true)));

  applyMergeButton.addEventListener("click", () => runReview(async () => {
    const plan = pendingMerge;
    clearReviews();
    const result = await prepareRepair(plan);
    if (plan.preview) {
      showPreview(result.source, result.prepared, plan);
    } else {
      await finishUpdate(result);
    }
  }));

  applyPreviewButton.addEventListener("click", () => runReview(async () => {
    const approved = pendingPreview;
    clearReviews();
    const { plan } = approved;
    let result;
    if (plan) {
      result = await prepareRepair(plan);
    } else {
      const source = await reviewSource(approved.source);
      const prepared = await prepareBibliographyRefresh(source.doc, "", source.view, true);
      result = { source, prepared };
    }
    const output = ({ numbering, bibliography }) => JSON.stringify([
      numbering.orderedPaperIds, numbering.citations.map(c => c.renderedText), bibliography,
    ]);
    if (output(approved.prepared) !== output(result.prepared)) throw documentChanged();
    await finishUpdate(result);
  }));

  function officeFileRequest(request, message) {
    return new Promise((resolve, reject) => request(result => {
      if (result.status === Office.AsyncResultStatus.Succeeded) resolve(result.value);
      else reject(new Error(message));
    }));
  }

  async function readCompressedDocument() {
    const file = await officeFileRequest(callback => Office.context.document.getFileAsync(
      Office.FileType.Compressed, { sliceSize: 1024 * 1024 }, callback
    ), "文書を読み取れません。DOCX 形式で開いてください。");
    try {
      const bytes = new Uint8Array(file.size);
      let offset = 0;
      for (let i = 0; i < file.sliceCount; i++) {
        const slice = await officeFileRequest(callback => file.getSliceAsync(i, callback), "文書の読み取りに失敗しました。");
        if (slice.index !== i || !slice.data?.length || slice.data.length > bytes.length - offset) {
          throw new Error("文書のデータが不完全です。");
        }
        bytes.set(slice.data, offset);
        offset += slice.data.length;
      }
      if (!offset || offset !== bytes.length) throw new Error("文書のデータが不完全です。");
      // A multiple of three avoids Base64 padding between chunks.
      const chunks = [];
      for (let i = 0; i < bytes.length; i += 24576) {
        chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
      }
      return chunks.join("");
    } finally {
      await officeFileRequest(callback => file.closeAsync(callback), "読み取り用ファイルを閉じられませんでした。");
    }
  }

  async function createSubmissionCopy() {
    if (!Office.context.requirements?.isSetSupported("WordApiHiddenDocument", "1.4") ||
        !Office.context.document.getFileAsync || !Office.FileType?.Compressed) {
      throw new Error("投稿用の別文書には対応する Windows 版または Mac 版 Word が必要です。");
    }
    const base64 = await readCompressedDocument();
    return Word.run(async context => {
      const copy = context.application.createDocument(base64);
      await context.sync();
      if (!copy || copy === context.document || copy.contentControls === context.document.contentControls ||
          copy.settings === context.document.settings) throw new Error("別文書を確認できません。");

      const isLink = item => item.tag === CITATION_TAG || isBibliography(item);
      const readCopy = async () => {
        const controls = copy.contentControls;
        const setting = copy.settings.getItemOrNullObject(DOCUMENT_STATE_KEY);
        context.load(controls, "items/id,items/tag,items/title,items/text,items/cannotDelete");
        context.load(copy.body, "text");
        await context.sync();
        const others = controls.items.filter(item => !isLink(item)).map(c => [c.id, c.tag, c.title, c.text]);
        return {
          links: controls.items.filter(isLink), setting,
          preserved: JSON.stringify([copy.body.text, others]),
        };
      };
      const before = await readCopy();
      if (!before.links.length) throw new Error("解除できる bunken の引用・参考文献がありません。");
      if (before.links.some(c => c.cannotDelete)) throw new Error("ロックされた引用・参考文献があります。");
      for (const control of before.links) control.delete(true);
      if (!before.setting.isNullObject) before.setting.delete();
      await context.sync();
      const after = await readCopy();
      if (after.links.length || !after.setting.isNullObject || before.preserved !== after.preserved) {
        throw new Error("リンクの解除または文書内容の保持を確認できません。");
      }
      copy.open();
      await context.sync();
      return before.links.length;
    });
  }

  submissionButton.addEventListener("click", async () => {
    if (state.isBusy || hasPendingReview()) return;
    setBusy(true);
    const message = document.getElementById("submission-message");
    message.textContent = "投稿用の別文書を作成しています。";
    try {
      const count = await createSubmissionCopy();
      message.textContent = `別文書で ${count} 件のリンクを解除しました。開いた文書を別名で保存してください。`;
    } catch (error) {
      message.textContent = `別文書を作成できませんでした。${error.message} 原本は変更していません。`;
    } finally {
      setStatus(message.textContent);
      setBusy(false);
    }
  });

  Office.onReady(async function (info) {
    if (info.host !== Office.HostType.Word) {
      setStatus("このアドインは Word 専用です。");
      return;
    }
    registerCitationSelectionHandler();
    renderAuthState();
    renderLibraryState();
    try {
      const documentState = await loadDocumentState();
      syncStyleSelection(documentState.style);
      if (state.auth && state.auth.accessToken) {
        const session = await loadSession();
        if (session.authenticated) {
          state.auth.userId = session.userId;
          state.auth.email = session.email;
          state.auth.username = session.username;
          saveAuthState(state.auth);
          setStatus("bunkenn に接続しました。");
        } else {
          saveAuthState(null);
          setStatus("ログインしてください。");
        }
      } else {
        setStatus("ログインしてください。");
      }
      setReady(true);
    } catch (error) {
      saveAuthState(null);
      setStatus(error && error.message ? error.message : "セッション確認に失敗しました。");
      setReady(true);
    }
  });
})();
