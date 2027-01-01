(() => {
  const appUrl = "https://bunken-h56cct98ayvusf55qxwewt.streamlit.app";
  const panel = document.getElementById("paper-preview");
  const notes = document.getElementById("paper-notes");
  let selection = null;

  function link(paper, locator = "") {
    if (!paper?.item_id || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(paper.item_id)) return null;
    const url = new URL(appUrl);
    url.searchParams.set("item", paper.item_id);
    const page = String(locator || "").trim().match(/^(?:pp?\.\s*)?([1-9]\d{0,4})(?:\s*[-–]\s*\d+)?$/i);
    if (page) url.searchParams.set("pdf_page", page[1]);
    const anchor = document.createElement("a");
    anchor.href = url.href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.textContent = page ? "PDFの" + page[1] + "ページ目を開く" : "文献詳細を開く";
    anchor.title = paper.title || "";
    return anchor;
  }

  function show(paper, getJson) {
    selection = paper;
    panel.hidden = true;
    panel.open = false;
    notes.textContent = "";
    const detail = link(paper);
    const links = document.getElementById("paper-links");
    links.replaceChildren();
    if (!detail) return;
    links.appendChild(detail);
    panel.hidden = false;
    panel.ontoggle = async () => {
      if (!panel.open || paper !== selection) return;
      notes.textContent = "読み込んでいます…";
      const url = new URL("/api/addin/papers", location.origin);
      url.searchParams.set("preview", paper.item_id);
      try {
        const result = await getJson(url.href, { method: "GET", cache: "no-store" });
        if (paper !== selection || !panel.open) return;
        notes.textContent = result.notes || "保存されたメモはありません。";
        if (result.hasPdf) {
          const pdf = link(paper, "1");
          pdf.textContent = "PDFを開く";
          links.replaceChildren(detail, document.createTextNode(" ・ "), pdf);
        }
      } catch {
        if (paper === selection) notes.textContent = "メモを取得できません。文献詳細で確認してください。";
      }
    };
  }

  globalThis.bunkenPreview = { link, show };
})();
