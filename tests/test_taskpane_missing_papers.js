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
    collectCitationContextTexts = async (citations) => {
      if (globalThis.failContext) throw new Error("paragraphs unavailable");
      return citations;
    };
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
    document: dom.window.document, window: dom.window, state,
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

function repairSetup(t, mixed = false) {
  const h = setup(t, { mode: "complete" });
  h.saved().paperTitles = { b: "Deleted <sub>2</sub>" };
  h.saved().citations[0].paperIds = ["a", "b"];
  h.saved().citations[1].contextText = "A sample 2) in the introduction";
  h.candidate = { id: "d", title: "Replacement <sub>3</sub>", doi: "10.1/d", year: 2025 };
  h.missing = mixed ? ["b", "c"] : ["b"];
  h.targets = mixed ? [{ from: "c", to: "a", fromTitle: "Lost C", toTitle: "Kept A" }] : [];
  h.search = [];
  const format = h.window.fetch;
  h.window.fetch = async (url, init) => {
    if (url.includes("/api/addin/papers?")) {
      h.search.push(new URL(url).searchParams.get("q"));
      assert.equal(init.headers["X-Bunken-Access-Token"], "test");
      return { ok: true, json: async () => ({ items: [{ id: "b", title: "Unavailable" }, h.candidate] }) };
    }
    const { paperIds } = JSON.parse(init.body);
    const missingPaperIds = h.missing.filter(id => paperIds.includes(id));
    if (missingPaperIds.length) return { ok: false, status: 409, json: async () => ({
      missingPaperIds, mergeTargets: h.targets,
    }) };
    if (h.beforeFormat) h.beforeFormat();
    return format(url, init);
  };
  h.choose = async () => {
    const form = h.document.querySelector("#repair-items form");
    form.querySelector("input").value = "A & B";
    form.querySelector("button").click();
    await new Promise(resolve => setImmediate(resolve));
    const choices = h.document.querySelectorAll("#repair-items .paper-item");
    assert.equal(choices.length, 1);
    choices[0].click();
    assert.equal(h.state.selectedPaper, null);
    assert.deepEqual(h.writes, []);
  };
  return h;
}

test("manual relink shows every occurrence and confirms the replacement separately from search", async t => {
  const h = repairSetup(t);
  assert.match(await h.refresh(), /取得できない引用文献.*Deleted 2/);
  const rows = h.document.getElementById("repair-items");
  assert.match(rows.textContent, /本文の引用 1.*p\. 1.*本文の引用 2.*p\. 2/s);
  assert.match(rows.textContent, /A sample 2\) in the introduction/);
  assert.equal(h.document.getElementById("apply-merge").disabled, true);
  await h.choose();
  assert.match(rows.textContent, /Replacement 3.*10\.1\/d/);
  assert.match(await h.refresh("apply-merge"), /更新前後/);
  const preview = h.document.getElementById("review-content").textContent;
  assert.match(preview, /Deleted 2.*Replacement 3.*更新前.*更新後/s);
  assert.match(preview, /Original references.*Paper d/s);
  assert.deepEqual(h.writes, []);
  assert.match(await h.refresh("apply-preview"), /引用先を変更/);
  assert.deepEqual(h.saved().citations.map(c => c.paperIds), [["a", "d"], ["d"], ["c"]]);
  assert.equal(h.saved().citations[1].locator, "p. 2");
  assert.equal(h.saved().paperTitles.d, "Replacement 3");
  assert.equal(h.saved().paperTitles.b, undefined);
  assert.deepEqual(h.search, ["A & B", "A & B", "A & B"]);
  assert.match(h.replacement.html, /Paper a.*Paper d.*Paper c/s);
});

test("mixed manual and automatic targets are confirmed together, deduplicating only within each citation", async t => {
  const h = repairSetup(t, true);
  h.candidate = { id: "a", title: "Kept A" };
  await h.refresh("preview-bibliography");
  assert.equal(h.document.querySelectorAll("#repair-items form").length, 1);
  assert.match(h.document.getElementById("merge-targets").textContent, /Lost C → Kept A/);
  await h.choose();
  await h.refresh("apply-merge");
  assert.deepEqual(h.writes, []);
  await h.refresh("apply-preview");
  assert.deepEqual(h.saved().citations.map(c => c.paperIds), [["a"], ["a"], ["a"]]);
  assert.deepEqual(h.controls.slice(0, 3).map(c => c.text), ["1", "1", "1"]);
  assert.equal(h.replacement.html.match(/Paper a/g).length, 1);
});

for (const [label, change] of [
  ["missing paper restored", h => { h.missing = []; }],
  ["new merge history", h => { h.targets = [{ from: "b", to: "a" }]; }],
  ["different candidate", h => { h.candidate.id = "e"; }],
  ["metadata change", h => { h.candidate.doi = "10.1/updated"; }],
  ["document ID", h => { h.saved().wordDocumentId = "changed"; }],
  ["locator", h => { h.saved().citations[0].locator = "p. 90"; }],
  ["body order", h => { h.controls.reverse(); }],
  ["citation text", h => { h.controls[1].text = "edited"; }],
  ["bibliography", h => { h.bibliography.text = "edited"; }],
  ["last-moment Word edit", h => { h.beforeFormat = () => { h.controls[1].text = "changed"; }; }],
  ["last-moment settings edit", h => { h.beforeFormat = () => { h.saved().style = "apa"; }; }],
]) {
  test("manual approval rejects a stale " + label + " without any writes", async t => {
    const h = repairSetup(t);
    await h.refresh();
    await h.choose();
    await h.refresh("apply-merge");
    change(h);
    assert.match(await h.refresh("apply-preview"), /変わりました/);
    assert.deepEqual(h.writes, []);
  });
}

test("cancelled manual preview and logout discard all pending replacements", async t => {
  const h = repairSetup(t);
  await h.refresh();
  await h.choose();
  await h.refresh("apply-merge");
  assert.match(await h.refresh("cancel-preview"), /キャンセル/);
  assert.equal(h.document.getElementById("review-content").textContent, "");
  await h.refresh();
  await h.choose();
  await h.refresh("logout-button");
  assert.equal(h.document.getElementById("repair-items").textContent, "");
  assert.deepEqual(h.writes, []);
});

test("preview reports changed citation order, duplicate entries and before/after without writes", async t => {
  const h = setup(t, { mode: "complete", visibleIds: ["c", "a", "b"] });
  h.bibliography.text = "References\r1) Paper a\r2) Paper a";
  h.saved().citations[2].paperIds = ["c", "c"];
  h.saved().citations[2].referenceNumbers = [3, 3];
  await h.refresh("preview-bibliography");
  const preview = h.document.getElementById("review-content").textContent;
  assert.match(preview, /本文引用 3 箇所.*参照文献 3 件.*未解決 0 件/);
  assert.match(preview, /保存された引用順/);
  assert.match(preview, /参考文献欄に重複/);
  assert.match(preview, /同じ引用内の重複/);
  assert.match(preview, /更新前：3\)更新後：1/);
  assert.match(preview, /1\) Paper c.*2\) Paper a.*3\) Paper b/s);
  assert.deepEqual(h.writes, []);
  assert.match(await h.refresh("apply-preview"), /参考文献を更新しました/);
  assert.deepEqual(h.saved().citations.map(c => c.paperIds), [["c"], ["a"], ["b"]]);
});

test("reusing the same paper in separate citations is consistent, even without a final line break", async t => {
  const h = setup(t, { mode: "complete" });
  h.saved().citations[2].paperIds = ["a"];
  h.saved().citations.forEach((c, i) => {
    const number = [1, 2, 1][i];
    c.referenceNumbers = [number];
    c.renderedText = h.controls[i].text = String(number);
  });
  h.bibliography.text = "References\r1) Paper a\r2) Paper b";
  await h.refresh("preview-bibliography");
  assert.match(h.document.getElementById("review-content").textContent, /一致しています/);
  await h.refresh("cancel-preview");
  assert.deepEqual(h.writes, []);
});

for (const [message, corrupt] of [
  [/参考文献欄が重複/, h => h.controls.push({ id: 91, tag: "BUNKEN_BIBLIOGRAPHY" })],
  [/引用記録が重複/, h => { h.saved().citations[1].citationId = "citation-a"; }],
  [/ロック/, h => { h.controls[1].cannotEdit = true; }],
  [/読み取れない引用/, h => { h.controls[1].id = "foreign"; }],
  [/保存記録と一致しません/, h => { h.saved().bibliographyControlId = "different"; }],
]) {
  test("unsafe document blocks update: " + message, async t => {
    const h = setup(t, { mode: "complete" });
    corrupt(h);
    assert.match(await h.refresh("preview-bibliography"), message);
    assert.equal(h.document.getElementById("apply-preview").disabled, true);
    assert.match(await h.refresh(), message);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.requests, []);
  });
}

test("a manual text edit requires approval and later format changes invalidate that approval", async t => {
  const h = setup(t, { mode: "complete" });
  h.saved().citations[1].renderedText = "original";
  h.controls[1].text = "user edit";
  await h.refresh();
  assert.match(h.document.getElementById("review-content").textContent, /保存後.*user edit/s);
  h.window.fetch = async () => ({ ok: true, json: async () => ({
    paperIds: ["a", "b", "c"], entries: ["Changed paper", "Paper b", "Paper c"], title: "References",
  }) });
  assert.match(await h.refresh("apply-preview"), /変わりました/);
  assert.deepEqual(h.writes, []);
});

test("preview rejects a changed body even when the citation controls still match", async t => {
  const h = setup(t, { mode: "complete", style: "apa" });
  const run = h.window.Word.run;
  let text = "original";
  h.window.Word.run = fn => run(context => {
    context.document.body.text = text;
    return fn(context);
  });
  await h.refresh("preview-bibliography");
  assert.match(h.document.getElementById("review-content").textContent, /更新後：a p\. 1/);
  text = "changed";
  assert.match(await h.refresh("apply-preview"), /変わりました/);
  assert.deepEqual(h.writes, []);
});

test("previewing a known merge still shows the actual before/after output before any edits", async t => {
  const h = setup(t, { mode: "merged" });
  await h.refresh("preview-bibliography");
  assert.match(await h.refresh("apply-merge"), /更新前後/);
  assert.deepEqual(h.writes, []);
  assert.match(await h.refresh("apply-preview"), /統合先に引用を変更/);
});

test("legacy references and cached titles are shown as text, not guessed as repair targets", async t => {
  const h = setup(t, { mode: "missing" });
  h.saved().citations[1].referenceNumbers = [2];
  h.bibliography.text = "References\r1) A\r2) Old title <img src=x>\r3) C";
  await h.refresh();
  const items = h.document.getElementById("repair-items");
  assert.match(items.textContent, /現在の参考文献欄：2\) Old title/);
  assert.equal(items.querySelector("img"), null);
  assert.equal(h.document.getElementById("apply-merge").disabled, true);
  await h.refresh("cancel-merge");
  h.state.results = [{ id: "b", title: "Known <sub>2</sub>" }];
  assert.match(await h.refresh("repair-document-citations-button"), /Known 2.*引用 2.*p\. 2/);
  assert.deepEqual(h.writes, []);
});

test("a matching item count without IDs is not sufficient to confirm relinking", async t => {
  const h = repairSetup(t);
  await h.refresh();
  await h.choose();
  const fetch = h.window.fetch;
  h.window.fetch = async (...args) => {
    const result = await fetch(...args);
    const payload = await result.json();
    delete payload.paperIds;
    return { ...result, json: async () => payload };
  };
  assert.match(await h.refresh("apply-merge"), /文献 ID を確認できない/);
  assert.deepEqual(h.writes, []);
});

test("paragraph read failures keep confirmed links and explicitly warn about stale context", async t => {
  const h = setup(t, { mode: "merged" });
  h.window.failContext = true;
  h.saved().citations[1].contextText = "Stored context";
  await h.refresh();
  assert.match(h.document.getElementById("repair-items").textContent, /Stored context/);
  assert.match(await h.refresh("apply-merge"), /文脈の再取得に失敗/);
  assert.deepEqual(h.saved().citations[1].paperIds, ["a"]);
});

test("an insertion first checks for manual edits in existing controls", async t => {
  const h = setup(t, { mode: "complete" });
  h.saved().citations[1].renderedText = "previous";
  await h.insert("d");
  assert.match(h.document.getElementById("status").textContent, /保存後/);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.writes, []);
});

test("a concurrent settings update during the Word write is not overwritten", async t => {
  const h = setup(t, { mode: "complete" });
  h.controls[0].insertText = () => { h.saved().style = "apa"; };
  assert.match(await h.refresh(), /設定を上書きせず/);
  assert.equal(h.saved().style, "apa");
  assert.ok(!h.writes.includes("settings"));
});

test("a pending preview blocks other document writes and cancel restores editing", async t => {
  const h = setup(t, { mode: "complete" });
  h.state.selectedPaper = { id: "d" };
  h.state.editingCitation = h.saved().citations[0];
  h.state.editingCitationControlId = "1";
  const ids = ["style-select", "insert-citation-button", "delete-citation-button", "submission-copy"];
  await h.refresh("preview-bibliography");
  for (const id of ids) assert.equal(h.document.getElementById(id).disabled, true);
  await h.insert("d");
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.writes, []);
  await h.refresh("cancel-preview");
  for (const id of ids) assert.equal(h.document.getElementById(id).disabled, false);
});
