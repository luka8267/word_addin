const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const dir = path.join(__dirname, "../bunkenn/word-app/static");
const html = fs.readFileSync(path.join(dir, "taskpane.html"), "utf8");
const source = fs.readFileSync(path.join(dir, "taskpane.js"), "utf8");

function setup(t, failure = "") {
  const dom = new JSDOM(html, { url: "https://example.test", runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());
  const element = id => window.document.getElementById(id);
  const calls = [];
  const data = Buffer.alloc(52601, 0xfa);
  const pieces = [data.subarray(0, 26000), data.subarray(26000)];
  const success = value => ({ status: "succeeded", value });
  const file = {
    sliceCount: pieces.length, size: data.length,
    getSliceAsync(index, callback) {
      calls.push("slice " + index);
      if (failure === "slice" && index === 1) return callback({ status: "failed" });
      callback(success({ index: failure === "order" ? 1 : index, data: [...pieces[index]] }));
    },
    closeAsync(callback) { calls.push("close"); callback(success()); },
  };
  const original = {
    settings: { bunkenDocumentState: { wordDocumentId: "source" }, unrelated: 42 },
    body: { text: "Text 1) References", fields: [{ code: "DATE" }, { code: "REF example" }] },
    contentControls: { items: [
      { id: 1, tag: "BUNKEN_CITATION", text: "1)", font: { superscript: true } },
      { id: 2, tag: "BUNKEN_BIBLIOGRAPHY", text: "References", font: { bold: true } },
      { id: 3, tag: "OTHER", title: "bunken bibliography", text: "Other" },
      { id: 4, tag: "BUNKEN_CITATION_NOTE", text: "Keep" },
      { id: 5, tag: "", title: "bunken bibliography", text: "Legacy" },
    ] },
  };
  const before = structuredClone(original);
  const copy = structuredClone(original);
  const retained = [];
  for (const item of copy.contentControls.items) {
    item.cannotDelete = failure === "locked" && item.id === 2;
    item.delete = keep => {
      calls.push(["unlink", item.id, keep]);
      if (failure === "unlink") throw new Error("unlink");
      if (failure === "ignored") return;
      if (failure === "text") copy.body.text = "changed";
      if (keep) retained.push([item.text, item.font]);
      copy.contentControls.items = copy.contentControls.items.filter(other => other !== item);
    };
  }
  copy.settings.getItemOrNullObject = key => ({
    isNullObject: !Object.hasOwn(copy.settings, key),
    delete() {
      calls.push("remove " + key);
      if (failure !== "settings") delete copy.settings[key];
    },
  });
  copy.open = () => {
    if (failure === "open") throw new Error("open");
    calls.push("opened");
  };
  window.Office = {
    onReady() {}, AsyncResultStatus: { Succeeded: "succeeded" }, FileType: { Compressed: "compressed" },
    context: {
      requirements: { isSetSupported(name, version) {
        return name === "WordApiHiddenDocument" && version === "1.4" && failure !== "unsupported";
      } },
      document: { settings: original.settings, getFileAsync(type, options, callback) {
        calls.push(type);
        callback(success(file));
      } },
    },
  };
  window.Word = {
    run: async fn => fn({
      document: original, load() {}, sync: async () => {},
      application: { createDocument(base64) {
        calls.push("create");
        assert.equal(base64, data.toString("base64"));
        if (failure === "create") throw new Error("create");
        return failure === "alias" ? original : copy;
      } },
    }),
  };
  window.fetch = async () => { calls.push("network"); throw new Error("offline"); };
  window.eval(source.replace(/\}\)\(\);\s*$/, `
    state.auth = { accessToken: "test" };
    state.isReady = true;
    renderAuthState();
  })();`));
  return {
    calls, copy, retained, before,
    async submit() {
      element("submission-copy").click();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(original, before);
      assert.ok(!calls.includes("network"));
      assert.equal(element("submission-copy").disabled, false);
      return element("status").textContent;
    },
  };
}

test("submission opens only a verified copy, retaining formatting, fields and non-bunken controls", async t => {
  const h = setup(t);
  assert.match(await h.submit(), /別文書で 3 件/);
  assert.deepEqual(h.calls, [
    "compressed", "slice 0", "slice 1", "close", "create",
    ["unlink", 1, true], ["unlink", 2, true], ["unlink", 5, true],
    "remove bunkenDocumentState", "opened",
  ]);
  assert.deepEqual(h.retained, [["1)", { superscript: true }], ["References", { bold: true }], ["Legacy", undefined]]);
  assert.deepEqual(h.copy.body, h.before.body);
  assert.equal(h.copy.settings.unrelated, 42);
  assert.deepEqual(h.copy.contentControls.items.map(item => item.id), [3, 4]);
});

for (const failure of ["unsupported", "slice", "order", "create", "alias", "locked", "unlink", "ignored", "settings", "text", "open"]) {
  test("submission preserves the original and fails closed on " + failure, async t => {
    const h = setup(t, failure);
    assert.match(await h.submit(), /原本は変更していません/);
    assert.ok(!h.calls.includes("opened"));
    if (failure === "unsupported") assert.deepEqual(h.calls, []);
    else assert.equal(h.calls.filter(c => c === "close").length, 1);
    if (["slice", "order"].includes(failure)) assert.ok(!h.calls.includes("create"));
    if (["alias", "locked"].includes(failure)) assert.ok(!h.calls.some(Array.isArray));
  });
}
