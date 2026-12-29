const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const dir = path.join(__dirname, "../chrome_extension");
const read = name => fs.readFileSync(path.join(dir, name), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const paper = {
  title: "Page", doi: "10.1000/test", authors: ["Alice"], year: "2024",
  pdfCandidates: ["https://example.org/1.pdf", "https://example.org/2.pdf"],
  supportingCandidates: ["https://example.org/si.pdf"], isLikelyPaper: true,
};

async function popup(t, { page = paper, existing = null, expired = false, failure = false } = {}) {
  const dom = new JSDOM(read("popup.html"), { url: "https://test.local", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const calls = [], tabs = [];
  const storage = { accessToken: expired ? "expired" : "token", refreshToken: "refresh" };
  w.chrome = {
    tabs: { query: async () => [{ id: 1, url: "https://example.org/paper" }], create: tab => tabs.push(tab.url) },
    scripting: { executeScript: async () => [{ result: page }] },
    runtime: { getManifest: () => JSON.parse(read("manifest.json")) },
    storage: { sync: {
      get: async () => storage, set: async values => Object.assign(storage, values),
      remove: async keys => keys.forEach(key => delete storage[key]),
    } },
  };
  const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data });
  w.fetch = async (url, init) => {
    if (url.startsWith("https://raw.")) return response({});
    const action = url.split("/").pop();
    const payload = JSON.parse(init.body);
    calls.push({ action, payload });
    if (action === "refresh") return response({ accessToken: "token" });
    if (init.headers.Authorization === "Bearer expired") return response({}, 401);
    if (failure) return response({}, 503);
    if (action === "preview") {
      return response({
        preview: { ...payload, title: payload.reviewed ? payload.title : "Official" },
        verified: true, existing, collections: [{ id: "group", name: "Group" }], tags: ["Tag"],
      });
    }
    return response({
      itemId: "i1", applied: true, saved: !existing, title: payload.title, doi: payload.doi,
      classified: Boolean(payload.collectionId || payload.tags.length),
      pdf: { saved: Boolean(payload.pdfUrl) }, supporting: { saved: Boolean(payload.supportingUrl) },
    });
  };
  w.eval(read("extractor.js"));
  w.eval(read("popup.js"));
  await tick();
  const $ = id => w.document.getElementById(id);
  const input = (id, value) => {
    $(id).value = value;
    $(id).dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const click = async id => { $(id).click(); await tick(); };
  return { $, input, click, calls, tabs };
}

test("preview refreshes expired auth, edits persist and repeated clicks send one selected PDF", async t => {
  const { $, input, click, calls, tabs } = await popup(t, { expired: true });
  assert.deepEqual(calls.map(c => c.action), ["preview", "refresh", "preview"]);
  assert.equal($("title").textContent, "Official");
  await click("edit");
  input("editTitle", "Edited");
  input("editAuthors", "Author one\nAuthor two");
  await click("applyEdit");
  assert.equal(calls.at(-1).payload.lookup, false);
  input("collection", "group");
  input("tags", "Existing, New");
  input("pdfCandidate", paper.pdfCandidates[1]);
  input("supportingCandidate", paper.supportingCandidates[0]);
  $("save").click();
  $("save").click();
  await tick();
  assert.equal(calls.filter(c => c.action === "save").length, 1);
  const saved = calls.at(-1).payload;
  assert.equal(saved.title, "Edited");
  assert.deepEqual(saved.authors, ["Author one", "Author two"]);
  assert.equal(saved.collectionId, "group");
  assert.deepEqual(saved.tags, ["Existing", "New"]);
  assert.equal(saved.pdfUrl, paper.pdfCandidates[1]);
  assert.equal(saved.supportingUrl, paper.supportingCandidates[0]);
  await click("openItem");
  assert.match(tabs[0], /\?item=i1$/);
  assert.ok($("confirmMatchWrap").hidden);
  assert.ok($("save").disabled);
});

test("a changed DOI is looked up again and does not auto-attach the previous paper", async t => {
  const { $, input, click, calls } = await popup(t, { page: { ...paper, abstract: "Old abstract" } });
  await click("edit");
  input("editDoi", "10.1000/new");
  await click("applyEdit");
  assert.equal(calls.at(-1).payload.lookup, true);
  assert.equal($("pdfCandidate").value, "");
  await click("save");
  assert.equal(calls.at(-1).payload.abstract, "");
  assert.equal(calls.at(-1).payload.pdfUrl, "");
});

test("same title/year requires explicit confirmation and cannot replace attached files", async t => {
  const existing = { itemId: "i1", by: "titleYear", title: "Same", hasPdf: true };
  const { $, input, click, calls } = await popup(t, { existing });
  assert.ok($("pdfCandidate").disabled);
  assert.equal($("confirmMatchWrap").hidden, false);
  input("supportingCandidate", paper.supportingCandidates[0]);
  assert.ok($("save").disabled);
  await click("confirmMatch");
  await click("save");
  assert.equal(calls.at(-1).payload.existingItemId, "i1");
  assert.equal(calls.at(-1).payload.confirmTitleMatch, true);
  assert.equal(calls.at(-1).payload.pdfUrl, "");
});

test("comparison lists only changed fields and treats titles as text", async t => {
  const existing = { itemId: "i1", by: "doi", fields: {
    title: "<b>Old</b>", year: 2024, doi: paper.doi, authors: "Alice", pages: "014505",
  } };
  const { $, click, input, calls } = await popup(t, { existing });
  assert.equal($("comparison").hidden, false);
  assert.match($("comparisonTitle").textContent, /2件/);
  assert.match($("differences").textContent, /<b>Old<\/b>/);
  assert.equal($("differences").querySelector("b"), null);
  input("tags", "Tag");
  await click("save");
  assert.equal(calls.at(-1).payload.existingItemId, "i1");
  assert.match($("message").textContent, /分類を保存/);
  assert.ok($("save").disabled);
});

test("blocked pages stay blocked through popup normalization and preview failures never save", async t => {
  const blocked = await popup(t, { page: { ...paper, isLikelyPaper: false } });
  assert.equal(blocked.calls.length, 0);
  assert.ok(blocked.$("save").hidden);
  const offline = await popup(t, { failure: true });
  assert.ok(offline.$("save").hidden);
  assert.match(offline.$("message").textContent, /保存せず/);
});

test("selected search hits are reviewed before saving without PDFs", async t => {
  const { click, calls, $ } = await popup(t, { page: { searchResults: [paper, { ...paper, doi: "10.1000/b" }] } });
  await click("selectAll");
  await click("save");
  assert.deepEqual(calls.map(c => c.action), ["preview", "preview"]);
  $("batchRows").querySelector("input").click();
  await click("save");
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).payload.doi, "10.1000/b");
  assert.equal(calls.at(-1).payload.pdfUrl, undefined);
});
