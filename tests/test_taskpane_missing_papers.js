const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const dir = path.join(__dirname, "../bunkenn/word-app/static");
const source = fs.readFileSync(path.join(dir, "taskpane.js"), "utf8");
const html = fs.readFileSync(path.join(dir, "taskpane.html"), "utf8");

function setup(t, {
  mode, style = "american-chemical-society",
  storedIds = ["a", "b", "c"], visibleIds = ["a", "b", "c"],
}) {
  const dom = new JSDOM(html, { url: "https://example.test", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const ids = ["a", "b", "c"];
  const citations = storedIds.map((id) => ({
    controlId: String(ids.indexOf(id) + 1),
    citationId: "citation-" + id, paperIds: [id], locator: "p. " + (ids.indexOf(id) + 1),
  }));
  const original = { wordDocumentId: "test-doc", style: "vancouver", citations };
  let saved = structuredClone(original);
  const writes = [];
  const requests = [];
  const controls = visibleIds.map((id) => ({
    id: String(ids.indexOf(id) + 1), tag: "BUNKEN_CITATION", font: {}, text: `${ids.indexOf(id) + 1})`,
    insertText(value) { writes.push("citation"); this.text = value; },
    getRange() { return { font: this.font }; },
    delete() { writes.push("delete citation"); },
  }));
  const bibliography = {
    id: "old", title: "bunken bibliography", text: "Original references",
    delete() { writes.push("delete bibliography"); },
  };
  controls.push(bibliography);
  const replacement = {
    id: "new", font: {},
    insertHtml(value) { writes.push("new bibliography"); this.html = value; },
    getRange() { return { font: this.font }; },
  };
  dom.window.Word = {
    InsertLocation: { replace: "replace" }, RangeLocation: { end: "end" },
    run: async (fn) => fn({
      load() {}, sync: async () => {},
      document: { contentControls: { items: controls }, body: {
        getRange: () => ({
          load() {}, font: {},
          insertContentControl() { writes.push("insert control"); return replacement; },
        }),
      } },
    }),
  };
  dom.window.Office = {
    onReady() {}, AsyncResultStatus: { Succeeded: "succeeded" },
    context: { document: { settings: {
      refreshAsync(cb) { cb({ status: "succeeded" }); },
      get() { return structuredClone(saved); },
      set(key, value) { saved = structuredClone(value); },
      saveAsync(cb) { writes.push("settings"); cb({ status: "succeeded" }); },
    } } },
  };
  dom.window.fetch = async (url, init) => {
    requests.push(url);
    const payload = JSON.parse(init.body);
    if (mode.startsWith("merged") && payload.paperIds?.includes("b")) {
      const to = mode === "merged-stale" && requests.length > 1 ? "d" : "a";
      return { ok: false, status: 409, json: async () => ({
        missingPaperIds: ["b"], mergeTargets: [{ from: "b", to, fromTitle: "Old", toTitle: "Kept" }],
      }) };
    }
    if (mode === "missing") {
      return { ok: false, status: 409, json: async () => ({ missingPaperIds: ["b"] }) };
    }
    if (url.endsWith("/citations/format")) {
      const items = mode === "wrong-order" ? [...payload.items].reverse() : payload.items;
      return { ok: true, json: async () => ({ items: items.map(({ paperId, locator }) => ({
        paperId, renderedText: `${paperId} ${locator}`,
      })) }) };
    }
    const ids = mode === "legacy-short" ? payload.paperIds.filter((id) => id !== "b") : payload.paperIds;
    return { ok: true, json: async () => ({
      entries: ids.map((id) => `Paper ${id}`), title: "References",
      ...(mode === "legacy-short" ? {} : { paperIds: ids }),
    }) };
  };
  const hooks = `
    collectCitationContextTexts = async (citations) => citations;
    syncDocumentCitations = async () => ({ synced: true });
    loadDocumentCitationSummary = async () => {};
    checkDocumentCitationSync = async () => [];
    globalThis.testHooks = { state, syncStyleSelection, setBusy, insertSelectedPaperCitation, deleteEditingCitation };
  `;
  dom.window.eval(source.replace(/\}\)\(\);\s*$/, `${hooks}})();`));
  const { state, syncStyleSelection, setBusy, insertSelectedPaperCitation, deleteEditingCitation } = dom.window.testHooks;
  state.isReady = true;
  state.auth = { accessToken: "test" };
  syncStyleSelection(style);
  setBusy(false);
  return {
    writes, requests, controls, bibliography, replacement, original, saved: () => saved,
    document: dom.window.document,
    insert: (id) => insertSelectedPaperCitation({ id, title: "Test paper" }),
    remove: (controlId) => {
      state.editingCitationControlId = controlId;
      return deleteEditingCitation();
    },
    refresh: async (buttonId = "refresh-bibliography-button") => {
      const button = dom.window.document.getElementById(buttonId);
      if (buttonId === "repair-document-citations-button") button.disabled = false;
      button.click();
      const status = dom.window.document.getElementById("status");
      // All Office and HTTP operations here resolve immediately through promises.
      await new Promise((resolve) => setImmediate(resolve));
      return status.textContent;
    },
  };
}

for (const [mode, style, message] of [
  ["missing", "american-chemical-society", /取得できない引用文献.*b/],
  ["legacy-short", "american-chemical-society", /更新を中止/],
  ["wrong-order", "apa", /更新を中止/],
]) {
  test(`refresh leaves Word unchanged on ${mode}`, async (t) => {
    const h = setup(t, { mode, style });
    assert.match(await h.refresh(), message);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.controls.slice(0, 3).map((control) => control.text), ["1)", "2)", "3)"]);
    assert.equal(h.bibliography.text, "Original references");
    assert.deepEqual(h.saved(), h.original);
  });
}

test("complete lookup updates the three citations and bibliography together", async (t) => {
  const h = setup(t, { mode: "complete" });
  assert.match(await h.refresh(), /参考文献を更新しました/);
  assert.deepEqual(h.controls.slice(0, 3).map((control) => control.text), ["1", "2", "3"]);
  assert.match(h.replacement.html, /Paper a.*Paper b.*Paper c/s);
  assert.equal(h.saved().citations.length, 3);
  assert.deepEqual(h.writes, [
    "citation", "citation", "citation", "delete bibliography", "insert control", "new bibliography", "settings",
  ]);
});

test("a confirmed merge relinks citations only after review and rechecks the full list", async (t) => {
  const h = setup(t, { mode: "merged" });
  assert.match(await h.refresh(), /統合先を確認/);
  assert.equal(h.document.getElementById("merge-targets").textContent, "Old → Kept");
  assert.deepEqual(h.writes, []);
  assert.match(await h.refresh("apply-merge"), /統合先に引用を変更/);
  assert.deepEqual(h.saved().citations.map(c => c.paperIds), [["a"], ["a"], ["c"]]);
  assert.equal(h.saved().citations[1].locator, "p. 2");
  assert.deepEqual(h.controls.slice(0, 3).map(c => c.text), ["1", "1", "2"]);
  assert.doesNotMatch(h.replacement.html, /Paper b/);
});

test("cancelled or stale merge previews never change the document", async (t) => {
  for (const action of ["cancel-merge", "apply-merge"]) {
    const h = setup(t, { mode: "merged-stale" });
    await h.refresh();
    assert.match(await h.refresh(action), /キャンセル|変わりました/);
    assert.deepEqual(h.writes, []);
  }
});

test("inserting a citation does not touch Word when a referenced paper is missing", async (t) => {
  const h = setup(t, { mode: "missing" });
  await h.insert("d");
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.saved(), h.original);
});

test("removing another citation stops before changing Word when a remaining paper is missing", async (t) => {
  const h = setup(t, { mode: "missing" });
  await assert.rejects(h.remove("1"), /取得できない引用文献.*b/);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.saved(), h.original);
});

for (const [name, storedIds, visibleIds, error] of [
  ["a different add-in owns all visible citations", [], ["a", "b", "c"], /読み取れない引用/],
  ["only one of the visible citations is recognized", ["a"], ["a", "b", "c"], /読み取れない引用/],
  ["a bibliography remains but there are no visible citations", [], [], /引用が0件/],
]) {
  test(`refresh preserves the original bibliography when ${name}`, async (t) => {
    const h = setup(t, { mode: "complete", storedIds, visibleIds });
    assert.match(await h.refresh(), error);
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.saved(), h.original);
  });
}
test("repair does not sync an empty citation list", async (t) => {
  const h = setup(t, { mode: "complete", storedIds: [], visibleIds: [] });
  assert.match(await h.refresh("repair-document-citations-button"), /引用が0件/);
  assert.deepEqual(h.writes, []);
});
test("explicitly deleting the last recognized citation is still allowed", async (t) => {
  const h = setup(t, { mode: "complete", storedIds: ["a"], visibleIds: ["a"] });
  await h.remove("1");
  assert.equal(h.saved().citations.length, 0);
  assert.ok(h.writes.includes("delete citation"));
});
