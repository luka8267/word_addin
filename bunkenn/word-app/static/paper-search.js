// Preserve the exact search parameters while loading additional pages.
globalThis.bunkenPaperSearch = ({
  API_BASE_URL, state, fetchJson, renderPaperList, setBusy, formatOfficeError, tagFilterInput, collectionFilterInput,
}) => {
  const pageLinks = new WeakMap();

  function renderPage(container, papers, message) {
    renderPaperList(container, papers);
    const next = pageLinks.get(papers);
    if (!next) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary";
    button.textContent = "さらに読み込む";
    button.addEventListener("click", async () => {
      if (state.isBusy || !state.auth?.accessToken) return;
      setBusy(true);
      try {
        const more = await searchPapers("", true, next);
        const ids = new Set(papers.map(item => item.id));
        papers.push(...more.filter(item => !ids.has(item.id)));
        pageLinks.set(papers, pageLinks.get(more));
        message.textContent = papers.length + " 件を表示しています。";
        renderPage(container, papers, message);
      } catch (error) {
        message.textContent = formatOfficeError(error, "次のページを取得できませんでした。");
      } finally {
        setBusy(false);
      }
    });
    container.appendChild(button);
  }

  async function searchPapers(query, useFilters = true, next = null) {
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
    if (useFilters) url.searchParams.set("limit", "100");
    if (next) url.search = next;
    const response = await fetchJson(url.toString(), {
      method: "GET",
      headers: {
        "X-Bunken-User-Id": state.auth && state.auth.userId ? state.auth.userId : "",
        "X-Bunken-Username": state.auth && state.auth.username ? state.auth.username : "",
        "X-Bunken-Email": state.auth && state.auth.email ? state.auth.email : "",
      },
    });
    const items = response.items || [];
    if (Number.isInteger(response.nextOffset) && response.nextOffset > Number(url.searchParams.get("offset"))) {
      url.searchParams.set("offset", String(response.nextOffset));
      pageLinks.set(items, url.search);
    }
    return items;
  }

  return { searchPapers, renderPage };
};
