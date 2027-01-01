const { chromium } = require("playwright");
const path = require("node:path");
const assert = require("node:assert/strict");
const dir = path.resolve(__dirname, "../bunkenn/word-app/static");

// Mock Office.js and every request, including the session bootstrap.
function officeFixture() {
  localStorage.setItem("bunkenWordAuthV3", JSON.stringify({ accessToken: "example", userId: "u" }));
  const settings = {
    refreshAsync: done => done({ status: "ok" }),
    get: () => ({ wordDocumentId: "draft-id", citations: [], style: "apa" }),
  };
  window.Office = { HostType: { Word: "word" }, onReady: fn => fn({ host: "word" }),
    AsyncResultStatus: { Succeeded: "ok" }, context: { document: { settings } } };
  window.Word = { run: fn => fn({ load() {}, sync: async () => {}, document: {
    getSelection: () => ({ parentContentControlOrNullObject: { isNullObject: true }, contentControls: { items: [] } }),
    contentControls: { items: [] },
  } }) };
}

async function verify(browser, width, touch) {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch, locale: "ja-JP" });
  const errors = [], requests = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.hostname === "appsforoffice.microsoft.com") {
      return route.fulfill({ contentType: "application/javascript", body: "(" + officeFixture + ")()" });
    }
    if (url.hostname !== "test.invalid") return route.abort();
    if (/^\/[\w-]+\.(?:js|html)$/.test(url.pathname)) {
      return route.fulfill({ path: path.join(dir, url.pathname) });
    }
    if (url.pathname.endsWith("/auth/session")) return route.fulfill({ json: {
      userId: "u", authenticated: true, username: "テスト", email: "sample@example.invalid",
    } });
    if (url.pathname.endsWith("/papers")) {
      requests.push(url);
      return route.fulfill({ json: { items: Array.from({ length: 12 }, (_, i) => ({
        id: String(i + 1), title: "溶液中での相互作用と反応速度の測定 " + (i + 1),
        authors: "鈴木, 一郎 · Suzuki, I.", journal: "Journal of Methods", year: 2024, doi: "10.1234/sample-" + (i + 1),
      })) } });
    }
    return route.abort();
  });
  await page.goto("https://test.invalid/taskpane.html");
  await page.waitForSelector("#search-input:enabled");
  const query = page.locator("#search-input");
  const results = page.locator("#search-results .paper-item");
  if (touch) await query.tap();
  else await page.keyboard.press("/");
  assert(await query.evaluate(el => document.activeElement === el));
  await query.fill("鈴木 2024");
  await query.press("Enter");
  await results.first().waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("match"), "quick");
  assert.equal(requests[0].searchParams.get("q"), "鈴木 2024");
  const item = results.nth(1);
  if (touch) await item.tap();
  else {
    await query.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
  }
  assert.equal(await item.getAttribute("aria-pressed"), "true");
  assert(!await page.locator("#insert-citation-button").isDisabled());
  if (!touch) assert(await item.evaluate(el => document.activeElement === el));
  if (!touch) {
    await page.keyboard.press("Escape");
    assert(await query.evaluate(el => document.activeElement === el));
  }
  await page.locator("#jump-citation").click();
  assert(await page.locator("#citation-heading").evaluate(el => document.activeElement === el));
  await page.locator("#jump-search").click();
  assert(await query.evaluate(el => document.activeElement === el));
  if (touch) await page.locator("#clear-keyword").tap();
  else await page.keyboard.press("Escape");
  assert.equal(await results.count(), 0);
  await page.locator("#paper-filters summary").click();
  const tag = page.locator("#tag-filter-input");
  await tag.fill("review");
  await tag.press("Enter");
  await results.first().waitFor();
  assert.equal(requests.at(-1).searchParams.get("tag"), "review");
  await page.locator("#clear-filters").click();
  assert.equal(await results.count(), 0);
  assert.equal(await tag.inputValue(), "");
  await page.locator("#library-toggle-button").click();
  await page.locator("#library-results .paper-item").first().waitFor();
  assert.deepEqual(errors, []);
  const clipped = await page.evaluate(() => Array.from(document.querySelectorAll(
    ".card:not(.hidden),.paper-list,main,body"
  )).filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.id || el.tagName));
  assert.deepEqual(clipped, [], "Horizontal clipping at " + width + " px");
  await page.close();
}
(async () => {
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  try {
    await verify(browser, 280, false);
    await verify(browser, 375, true);
    console.log("Word offline search, keyboard navigation and touch selection passed.");
  } finally { await browser.close(); }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
