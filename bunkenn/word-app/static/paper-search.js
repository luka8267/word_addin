// Search requests are cancellable reads. They never take Word's editing lock.
globalThis.bunkenPaperSearch = ({
  API_BASE_URL, state, fetchJson, renderPaperList, formatOfficeError, renderLibraryState,
  searchInput, tagFilterInput, collectionFilterInput, refreshPapersButton, libraryToggleButton,
  searchResults, searchMessage, libraryResults, libraryMessage,
}) => {
  const pageLinks = new WeakMap();
  const search = { list: searchResults, message: searchMessage, key: "results", hint: searchMessage.textContent };
  const library = { list: libraryResults, message: libraryMessage, key: "libraryResults", hint: libraryMessage.textContent };
  const clearKeyword = document.getElementById("clear-keyword");
  const clearFilters = document.getElementById("clear-filters");
  const inputs = [searchInput, tagFilterInput, collectionFilterInput];
  let composing = false;

  async function searchPapers(query, useFilters = true, next = null, signal) {
    const url = new URL("/api/addin/papers", API_BASE_URL);
    url.searchParams.set("q", query);
    if (useFilters) {
      const tag = tagFilterInput.value.trim();
      const collection = collectionFilterInput.value.trim();
      if (tag) url.searchParams.set("tag", tag);
      if (collection) url.searchParams.set("collection", collection);
      if (query) url.searchParams.set("match", "quick");
      url.searchParams.set("limit", "100");
    }
    // Next pages retain the exact original query. Repair searches stay unpaged.
    if (next) url.search = next;
    const response = await fetchJson(url.toString(), { method: "GET", cache: "no-store", signal });
    const items = response.items || [];
    if (Number.isInteger(response.nextOffset) && response.nextOffset > Number(url.searchParams.get("offset"))) {
      url.searchParams.set("offset", String(response.nextOffset));
      pageLinks.set(items, url.search);
    }
    return items;
  }

  function renderResults(view = search, start = 0) {
    const papers = state[view.key];
    renderPaperList(view.list, papers.slice(start), null, start > 0);
    const next = pageLinks.get(papers);
    if (!next) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary";
    button.textContent = "さらに読み込む";
    button.addEventListener("click", () => {
      if (state.isBusy || !state.auth?.accessToken || button.disabled) return;
      button.disabled = true;
      load(view, "", next, button);
    });
    view.list.appendChild(button);
  }

  function cancel(view) {
    window.clearTimeout(view.timer);
    view.request?.abort();
    view.request = null;
    view.list.setAttribute("aria-busy", "false");
    view.message.removeAttribute("data-error");
  }

  function clearView(view) {
    cancel(view);
    state[view.key] = [];
    view.list.replaceChildren();
    view.list.scrollTop = 0;
    view.message.textContent = view.hint;
    if (view === library) state.hasLoadedLibrary = false;
  }

  async function load(view, query, next, button) {
    cancel(view);
    const auth = state.auth;
    if (!auth?.accessToken) return;
    const request = new AbortController();
    view.request = request;
    const current = () => view.request === request && state.auth === auth;
    view.list.setAttribute("aria-busy", "true");
    view.message.textContent = next ? "続きを読み込んでいます…" : "検索中…";
    try {
      const items = await searchPapers(query, true, next, request.signal);
      if (!current()) return;
      const papers = state[view.key];
      const previous = papers.length;
      const ids = new Set(papers.map(item => item.id));
      for (const item of items) {
        if (ids.has(item.id)) continue;
        ids.add(item.id);
        papers.push(item);
      }
      pageLinks.set(papers, pageLinks.get(items));
      view.message.textContent = papers.length
        ? papers.length + " 件を表示" + (pageLinks.has(items) ? "（続きあり）" : "")
        : "一致する文献がありません。検索語や絞り込みを減らしてください。";
      if (view === library) state.hasLoadedLibrary = true;
      const focusNext = button && (document.activeElement === document.body || document.activeElement === button);
      button?.remove();
      renderResults(view, previous);
      if (focusNext) {
        const children = view.list.children;
        (children[previous] || children[previous - 1])?.focus();
      }
    } catch (error) {
      if (!current()) return;
      view.message.setAttribute("data-error", "");
      view.message.textContent = formatOfficeError(error, "検索に失敗しました。");
      if (button) button.disabled = false;
    } finally {
      if (current()) {
        view.request = null;
        view.list.setAttribute("aria-busy", "false");
      }
    }
  }

  function updateControls() {
    const count = [tagFilterInput, collectionFilterInput].filter(input => input.value.trim()).length;
    document.getElementById("filter-count").textContent = count ? "（" + count + "）" : "";
    clearKeyword.hidden = !searchInput.value;
    clearFilters.hidden = !count;
    return count;
  }

  function schedule(view, query, immediate) {
    if (immediate) return load(view, query);
    view.message.textContent = "検索中…";
    view.timer = window.setTimeout(() => load(view, query), 250);
  }

  function update({ filters = false, immediate = false } = {}) {
    const count = updateControls();
    clearView(search);
    if (filters) clearView(library);
    if (!state.auth?.accessToken || composing) return;
    const query = searchInput.value.trim();
    if (query || count) schedule(search, query, immediate);
    if (filters && state.isLibraryOpen) schedule(library, "", immediate);
  }

  for (const input of inputs) {
    const filters = input !== searchInput;
    input.addEventListener("compositionstart", () => {
      composing = true;
      cancel(search);
      if (filters) cancel(library);
    });
    input.addEventListener("compositionend", () => {
      composing = false;
      update({ filters });
    });
    input.addEventListener("input", event => {
      if (!event.isComposing && !composing) update({ filters });
    });
    input.addEventListener("keydown", event => {
      if (composing || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey) return;
      if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) update({ filters, immediate: true });
      } else if (event.key === "Escape" && input.value) {
        event.preventDefault();
        input.value = "";
        update({ filters, immediate: true });
      } else if (event.key === "ArrowDown" && searchResults.firstElementChild) {
        event.preventDefault();
        searchResults.firstElementChild.focus();
      }
    });
  }

  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || searchInput.disabled) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (event.key === "/" && !target.isContentEditable &&
        !target.closest("input, textarea, select, [role=textbox], [role=dialog], .review")) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (target.parentElement !== searchResults && target.parentElement !== libraryResults) return;
    const back = target.parentElement === searchResults ? searchInput : libraryToggleButton;
    if (["Escape", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "ArrowDown") target.nextElementSibling?.focus();
      else if (event.key === "ArrowUp" && target.previousElementSibling) target.previousElementSibling.focus();
      else back.focus();
    }
  });

  clearKeyword.addEventListener("click", () => {
    searchInput.value = "";
    update({ immediate: true });
    searchInput.focus();
  });
  clearFilters.addEventListener("click", () => {
    inputs.forEach(input => { input.value = ""; });
    update({ filters: true, immediate: true });
    searchInput.focus();
  });
  refreshPapersButton.addEventListener("click", () => {
    if (!inputs.some(input => input.value.trim())) {
      state.isLibraryOpen = true;
      renderLibraryState();
    }
    update({ filters: true, immediate: true });
  });
  libraryToggleButton.addEventListener("click", () => {
    state.isLibraryOpen = !state.isLibraryOpen;
    renderLibraryState();
    if (state.isLibraryOpen && !state.hasLoadedLibrary) load(library, "");
  });

  function resetSearch() {
    composing = false;
    inputs.forEach(input => { input.value = ""; });
    document.getElementById("paper-filters").open = false;
    updateControls();
    clearView(search);
    clearView(library);
    state.isLibraryOpen = false;
    renderLibraryState();
  }

  return { searchPapers, renderResults, resetSearch };
};
