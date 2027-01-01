const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const root = path.resolve(__dirname, "../bunkenn/word-app/static");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const version = "2026-12-01T02:00:00.000001Z";
const updated = "2026-12-01T02:00:00.000002Z";
const response = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });
const itemId = "00000000-0000-4000-8000-000000000002";

function setup(t) {
  const { window } = new JSDOM(read("taskpane.html"), { url: "https://example.test", runScripts: "outside-only" });
  t.after(() => window.close());
  const control = { id: 1, tag: "BUNKEN_CITATION", text: "1)" };
  let saved = { wordDocumentId: "doc", syncVersion: version, citations: [
    { citationId: "key", controlId: 1, paperIds: ["p"], renderedText: control.text },
  ] };
  const done = cb => cb({ status: "ok" });
  window.Office = { onReady() {}, AsyncResultStatus: { Succeeded: "ok" },
    context: { document: { url: "draft.docx", settings: {
      refreshAsync: done, saveAsync: done, get: () => structuredClone(saved),
      set(_, value) { saved = structuredClone(value); },
    } } } };
  window.Word = { run: fn => fn({ load() {}, sync: async () => {},
    document: { contentControls: { items: [control] } } }) };
  window.eval(require("./taskpane_source").replace(/\}\)\(\);\s*$/, [
    "state.auth = { accessToken: 'token' }; state.isReady = true;",
    "globalThis.testApi = {state, loadDocumentState, saveAndSyncDocumentState, retrySync,",
    "searchPapers, renderResults, combineCitationItems, formatCompleteBibliography};})();",
  ].join("\n")));
  return { ...window.testApi, window, control, saved: () => saved,
    el: id => window.document.getElementById(id) };
}

test("offline save, changed Word text, then checked retry with original version", async t => {
  const h = setup(t);
  const doc = await h.loadDocumentState();
  h.window.fetch = async () => { throw Error("offline"); };
  assert.equal((await h.saveAndSyncDocumentState(doc)).synced, false);
  assert.equal(h.saved().syncPending, true);
  assert.equal(h.saved().syncVersion, version);
  let posts = 0;
  h.window.fetch = async (url, init) => {
    if (url.endsWith("/sync")) {
      posts++;
      assert.equal(JSON.parse(init.body).expectedVersion, version);
      return response({ synced: true, syncedAt: updated });
    }
    return response({ citations: [] });
  };
  h.control.text = "modified";
  await h.retrySync(false);
  assert.equal(posts, 0);
  h.control.text = "1)";
  await h.retrySync(false);
  assert.equal(posts, 1);
  assert.equal(h.saved().syncPending, false);
  assert.equal(h.saved().syncVersion, updated);
});

test("a conflict needs a reviewed remote version and affirmative confirmation", async t => {
  const h = setup(t);
  const posted = [];
  h.window.fetch = async (url, init) => {
    if (url.endsWith("/sync")) {
      posted.push(JSON.parse(init.body).expectedVersion);
      if (posted.length === 1) return response({ code: "version_conflict", error: "conflict" }, 409);
      return response({ synced: true, syncedAt: updated });
    }
    return response({ document: { updatedAt: updated }, citations: [
      { renderedText: "<img src=x>", items: [{ paperId: "other" }] },
    ] });
  };
  await h.saveAndSyncDocumentState(await h.loadDocumentState());
  assert.match(h.el("sync-diff").textContent, /other/);
  assert.equal(h.el("sync-diff").querySelector("img"), null);
  await h.retrySync(true);
  assert.deepEqual(posted, [version]);
  h.el("replace-confirm").checked = true;
  await h.retrySync(true);
  assert.deepEqual(posted, [version, updated]);
  assert.equal(h.saved().syncPending, false);
});

test("filter-only searches retain filters on next page and do not repeat IDs", async t => {
  const h = setup(t);
  h.el("tag-filter-input").value = "Science";
  let request;
  h.window.fetch = async url => {
    request = new URL(url);
    return response(request.searchParams.has("offset") ?
      { items: [{ id: "p" }, { id: "q" }] } : { items: [{ id: "p" }], nextOffset: 100 });
  };
  h.state.results = await h.searchPapers("");
  h.renderResults();
  h.el("search-results").querySelector(".secondary").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(request.searchParams.get("tag"), "Science");
  assert.equal(request.searchParams.get("offset"), "100");
  assert.equal(h.el("search-results").querySelectorAll(".paper-item").length, 2);
});

test("APA allows a complete permutation, groups repeated authors, rejects missing IDs", async t => {
  const h = setup(t);
  h.window.fetch = async () => response({ entries: ["Acid", "Zinc"], paperIds: ["a", "z"] });
  await h.formatCompleteBibliography(["z", "a"], "apa");
  await assert.rejects(h.formatCompleteBibliography(["z", "a"], "nature"));
  await assert.rejects(h.formatCompleteBibliography(["z", "b"], "apa"));
  assert.equal(h.combineCitationItems([
    { referenceOrder: 1, renderedText: "(Smith, 2024b)" },
    { referenceOrder: 0, renderedText: "(Smith, 2024a)" },
  ], "apa"), "(Smith, 2024a, 2024b)");
});

test("locator links pass only the owned item ID and explicit page number", t => {
  const h = setup(t);
  const paper = { item_id: itemId, title: "private" };
  const link = h.window.bunkenPreview.link(paper, "pp. 25–27");
  assert.equal(new URL(link.href).search, "?item=" + itemId + "&pdf_page=25");
  assert.equal(new URL(h.window.bunkenPreview.link(paper, "chapter 2").href).search, "?item=" + itemId);
  assert.equal(h.window.bunkenPreview.link({ item_id: "invalid" }), null);
});
