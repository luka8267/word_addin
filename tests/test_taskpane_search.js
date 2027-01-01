const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const html = fs.readFileSync(path.join(__dirname, "../bunkenn/word-app/static/taskpane.html"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));
const paper = id => ({ id, title: "Study " + id, authors: "鈴木", year: 2024 });

function setup(t) {
  const { window } = new JSDOM(html, { url: "https://example.test", runScripts: "outside-only" });
  t.after(() => window.close());
  const document = window.document;
  const get = id => document.getElementById(id);
  const requests = [];
  const timers = new Map();
  let counter = 0;
  window.setTimeout = callback => { timers.set(++counter, callback); return counter; };
  window.clearTimeout = id => timers.delete(id);
  const flush = () => {
    for (const [id, callback] of [...timers]) {
      timers.delete(id);
      callback();
    }
  };
  window.Office = { onReady() {} };
  window.fetch = (url, init) => new Promise(resolve => {
    // Intentionally resolve cancelled requests too, as with buffered responses.
    requests.push({ params: new URL(url).searchParams, init,
      finish(data, status = 200) { resolve({ ok: status === 200, status, json: async () => data }); } });
  });
  window.eval(require("./taskpane_source").replace(/\}\)\(\);\s*$/, [
    "state.isReady = true; saveAuthState({accessToken:'token', userId:'owner'});",
    "const inserted = []; insertSelectedPaperCitation = async paper => inserted.push(paper.id);",
    "globalThis.test = {state, saveAuthState, searchPapers, inserted, setBusy};})();",
  ].join("\n")));
  const key = (el, key, more) => el.dispatchEvent(new window.KeyboardEvent("keydown",
    { key, bubbles: true, cancelable: true, ...more }));
  const type = (el, text) => { el.value = text; el.dispatchEvent(new window.Event("input", { bubbles: true })); };
  const query = get("search-input");
  return { ...window.test, window, document, get, requests, key, type, flush, query,
    tag: get("tag-filter-input"), results: get("search-results"), library: get("library-results") };
}

test("debounce, IME and Enter avoid partial requests and never disable typing", async t => {
  const h = setup(t);
  h.query.focus();
  h.type(h.query, "s");
  h.type(h.query, "su");
  h.query.dispatchEvent(new h.window.CompositionEvent("compositionstart"));
  h.type(h.query, "す");
  h.key(h.query, "Enter", { isComposing: true });
  h.flush();
  assert.equal(h.requests.length, 0);
  h.query.value = "鈴木";
  h.query.dispatchEvent(new h.window.CompositionEvent("compositionend"));
  h.type(h.query, "鈴木 2024");
  h.key(h.query, "Enter");
  h.flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].params.get("q"), "鈴木 2024");
  assert.equal(h.requests[0].params.get("match"), "quick");
  assert.equal(h.requests[0].init.headers["X-Bunken-User-Id"], "owner");
  assert.equal(h.query.disabled, false);
  assert.equal(h.state.isBusy, false);
  assert.equal(h.document.activeElement, h.query);
  h.requests[0].finish({ items: [paper("first")] });
  await settle();
  assert.match(h.results.textContent, /first/);
});

test("late responses, including earlier pages and errors, cannot replace a new search", async t => {
  const h = setup(t);
  h.type(h.query, "one");
  h.flush();
  h.type(h.query, "two");
  assert.equal(h.requests[0].init.signal.aborted, true);
  h.flush();
  h.requests[1].finish({ items: [paper("two")], nextOffset: 100 });
  await settle();
  h.requests[0].finish({ items: [paper("one")] });
  await settle();
  assert.equal(h.state.results[0].id, "two");
  h.results.querySelector(".secondary").click();
  assert.equal(h.requests[2].params.get("offset"), "100");
  h.type(h.query, "three");
  h.flush();
  h.requests[3].finish({ items: [paper("three")] });
  h.requests[2].finish({ error: "bad_jwt" }, 401);
  await settle();
  assert.equal(h.state.auth.userId, "owner");
  assert.equal(h.results.childElementCount, 1);
  assert.equal(h.state.results[0].id, "three");
  assert.equal(h.results.getAttribute("aria-busy"), "false");
});

test("Escape clears only the keyword, reset clears all filters and closed library cache", async t => {
  const h = setup(t);
  const toggle = h.get("library-toggle-button");
  toggle.click();
  h.requests[0].finish({ items: [paper("old")] });
  await settle();
  toggle.click();
  h.type(h.tag, "review");
  h.type(h.query, "Suzuki");
  h.key(h.query, "Escape");
  assert.equal(h.query.value, "");
  assert.equal(h.requests[1].params.get("tag"), "review");
  assert.equal(h.state.hasLoadedLibrary, false);
  assert.equal(h.library.childElementCount, 0);
  h.requests[1].finish({ items: [paper("review")] });
  await settle();
  toggle.click();
  assert.equal(h.requests[2].params.get("tag"), "review");
  h.get("clear-filters").click();
  assert.equal(h.tag.value, "");
  assert.equal(h.results.childElementCount, 0);
  assert.equal(h.requests[2].init.signal.aborted, true);
  assert.equal(h.requests[3].params.has("tag"), false);
  assert.equal(h.document.activeElement, h.query);
});

test("selection keeps focus and scroll, insertion needs an explicit gesture", async t => {
  const h = setup(t);
  h.get("locator-input").focus();
  h.key(h.document.activeElement, "/");
  assert.equal(h.document.activeElement, h.get("locator-input"));
  h.key(h.document.body, "/");
  assert.equal(h.document.activeElement, h.query);
  h.type(h.query, "study");
  h.flush();
  h.requests[0].finish({ items: [paper("a"), paper("b")] });
  await settle();
  const [a, b] = h.results.children;
  h.key(h.query, "ArrowDown");
  assert.equal(h.document.activeElement, a);
  h.key(a, "ArrowDown");
  assert.equal(h.document.activeElement, b);
  h.results.scrollTop = 125;
  b.click();
  assert.equal(h.document.activeElement, b);
  assert.equal(b.getAttribute("aria-pressed"), "true");
  assert.equal(h.results.scrollTop, 125);
  h.key(b, "Enter", { ctrlKey: true, isComposing: true });
  h.key(b, "Enter", { ctrlKey: true, repeat: true });
  assert.equal(h.inserted.length, 0);
  h.key(b, "Enter", { metaKey: true });
  assert.equal(h.inserted.join(","), "b");
  a.dispatchEvent(new h.window.MouseEvent("dblclick"));
  assert.equal(h.inserted.join(","), "b,a");
  assert.equal(b.getAttribute("aria-pressed"), "false");
  h.key(b, "Escape");
  assert.equal(h.document.activeElement, h.query);
});

test("logout discards pending work, even if another account has logged in", async t => {
  const h = setup(t);
  h.type(h.query, "secret");
  h.flush();
  h.type(h.tag, "private");
  h.get("logout-button").click();
  h.saveAuthState({ accessToken: "new", userId: "new-owner" });
  h.flush();
  h.requests[0].finish({ items: [paper("secret")] });
  await settle();
  assert.equal(h.requests.length, 1);
  assert.equal(h.results.childElementCount, 0);
  assert.equal(h.query.value, "");
  assert.equal(h.tag.value, "");
  assert.equal(h.state.selectedPaper, null);
});

test("repair stays unfiltered, unpaged and literal", async t => {
  const h = setup(t);
  h.tag.value = "ignored";
  const result = h.searchPapers("literal 2024", false);
  assert.deepEqual([...h.requests[0].params], [["q", "literal 2024"]]);
  h.requests[0].finish({ items: [] });
  assert.equal((await result).length, 0);
});

test("loading another page keeps existing cards, allows retry and follows the original filters", async t => {
  const h = setup(t);
  h.type(h.tag, "test");
  h.flush();
  h.requests[0].finish({ items: [paper("a")], nextOffset: 100 });
  await settle();
  const a = h.results.firstElementChild;
  const more = h.results.lastElementChild;
  a.click();
  more.click();
  h.requests[1].finish({ error: "offline" }, 503);
  await settle();
  assert.equal(more.disabled, false);
  assert.equal(h.results.firstElementChild, a);
  more.click();
  assert.equal(h.requests[2].params.get("offset"), "100");
  assert.equal(h.requests[2].params.get("tag"), "test");
  h.query.focus();
  h.requests[2].finish({ items: [paper("a"), paper("b"), paper("b")] });
  await settle();
  assert.equal(h.results.firstElementChild, a);
  assert.equal(a.getAttribute("aria-pressed"), "true");
  assert.equal(h.results.childElementCount, 2);
  assert.equal(h.document.activeElement, h.query);
});

test("an active search is cancelled by logout and cannot set results after sign-in", async t => {
  const h = setup(t);
  h.type(h.query, "private");
  h.flush();
  h.get("logout-button").click();
  assert.equal(h.requests[0].init.signal.aborted, true);
  h.saveAuthState({ accessToken: "new", userId: "another" });
  h.requests[0].finish({ items: [paper("private")] });
  await settle();
  assert.equal(h.results.childElementCount, 0);
  assert.equal(h.state.results.length, 0);
});
