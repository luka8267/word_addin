const { chromium } = require("playwright");
const path = require("node:path");
const assert = require("node:assert/strict");

const dir = path.resolve(__dirname, "../chrome_extension");
const manifest = require("../chrome_extension/manifest.json");
const host = "https://word-addin-sooty.vercel.app";
// The test tab uses an origin permitted by the manifest. No real requests are made.
const fixture = host + "/test-fixture";
const html = [
  '<title>Page</title><meta name="citation_title" content="Test Title">',
  '<meta name="citation_doi" content="10.1234/abc"><meta name="citation_author" content="Tester">',
  '<meta name="citation_year" content="2025"><a href="/main.pdf">PDF</a>',
  '<a href="/extra.pdf">Supporting information PDF</a>',
].join("");

async function verify(context) {
  const calls = [];
  await context.route(/^https?:/, async route => {
    const req = route.request();
    if (req.url() === fixture) return route.fulfill({ contentType: "text/html", body: html });
    if (req.url().startsWith("https://raw.githubusercontent.com/")) {
      return route.fulfill({ json: { version: manifest.version } });
    }
    if (!req.url().startsWith(host + "/api/addin/extension/")) return route.abort();
    const action = req.url().split("/").pop();
    const body = req.postDataJSON();
    calls.push({ action, body, token: req.headers().authorization });
    const result = action === "preview"
      ? { preview: { ...body, title: "Reviewed title" }, verified: true, collections: [], tags: ["Tag"] }
      : { saved: true, applied: true, itemId: "test", title: body.title, doi: body.doi,
          pdf: { saved: true }, supporting: { saved: true } };
    await route.fulfill({ json: result });
  });
  const manager = context.pages()[0];
  await manager.goto("chrome://extensions/");
  const tile = manager.locator("extensions-item").filter({ hasText: manifest.name });
  await tile.waitFor({ state: "attached" });
  const extId = await tile.getAttribute("id");
  assert(extId);
  const popup = await context.newPage();
  const errors = [];
  popup.on("pageerror", e => errors.push(e.message));
  await popup.goto("chrome-extension://" + extId + "/popup.html");
  await popup.waitForSelector("#login:enabled");
  assert.equal(await popup.evaluate(() => chrome.runtime.getManifest().version), manifest.version);
  await popup.evaluate(() => chrome.storage.sync.set({ accessToken: "mock-token" }));
  const tab = await context.newPage();
  await tab.goto(fixture);
  await tab.bringToFront();
  await popup.evaluate(async () => {
    await loadSettings();
    await perform(extract);
  });
  assert.equal(await popup.locator("#title").textContent(), "Reviewed title");
  assert.deepEqual(calls[0].body.authors, ["Tester"]);
  assert.equal(calls[0].body.doi, "10.1234/abc");
  assert.equal(calls[0].body.title, "Test Title");
  await popup.bringToFront();
  await popup.selectOption("#supportingCandidate", { index: 1 });
  await popup.click("#save");
  await popup.getByText("文献を保存しました。", { exact: false }).first().waitFor();
  assert.deepEqual(calls.map(c => c.action), ["preview", "save"]);
  assert.ok(calls.every(c => c.token === "Bearer mock-token"));
  assert.equal(calls[1].body.pdfUrl, host + "/main.pdf");
  assert.equal(calls[1].body.supportingUrl, host + "/extra.pdf");
  assert.equal(calls[1].body.title, "Reviewed title");
  assert.deepEqual(errors, []);
  console.log("MV3 offline: isolated extraction, preview and selected PDF + supplement save request: OK");
}

async function main() {
  const context = await chromium.launchPersistentContext("", {
    headless: true, channel: "chromium", offline: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  });
  try {
    context.setDefaultTimeout(6000);
    await verify(context);
  } finally {
    await context.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
