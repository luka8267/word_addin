# Chrome Extension Release Checklist

Use this checklist before marking the bunken Chrome extension save flow as complete.

For v0.3, verify the API and Word taskpane together before publishing the ZIP.
Deploy the preview/save routes before distributing the new extension, then
update the Streamlit package. Older v0.2 save requests remain supported. If
rolling back, restore the previous download first; keep preview available for
users who already installed v0.3. For 0.3.1 apply both bunken migrations in [the deployment guide](DEPLOYMENT.md) before updating the API.

For an offline check with the repo's Playwright Chromium installation:

```powershell
npm run verify:extension-offline
```

## Static and API verification

Run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Verify-ExtensionRelease.ps1
```

Required result:

- Local extension checks pass.
- Python API tests pass.
- Python compile checks pass.
- GitHub raw manifest version matches the local manifest.
- Release ZIP manifest version matches the local manifest.
- Both `/api/addin/extension/preview` and `/api/addin/extension/save` return CORS headers and HTTP 401 without credentials.
- `chrome_extension/manifest.json` does not request `<all_urls>` host permission. Current-tab extraction should rely on `activeTab`.

## Authenticated production smoke

This writes to the database and Storage. Use only an authorized test account,
after verifying a restorable backup. The smoke script covers the older save
contract; use the browser checks below for the interactive v0.3 flow.

Run either:

```powershell
$env:BUNKEN_EXTENSION_ACCESS_TOKEN="<Supabase access token>"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Verify-ExtensionRelease.ps1 -RunAuthenticatedSmoke
```

or:

```powershell
$env:BUNKEN_EXTENSION_EMAIL="<email>"
$env:BUNKEN_EXTENSION_PASSWORD="<password>"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Verify-ExtensionRelease.ps1 -RunAuthenticatedSmoke
```

Required result:

- The smoke paper is saved through `/api/addin/extension/save`.
- Posting the same DOI again returns `duplicate=true`.
- `/api/addin/papers?q=<doi>` finds the saved paper.
- The response includes at least one `pdfCandidates` entry.
- `pdf.saved=true` confirms Storage + attachment creation. If intentionally testing a publisher that blocks API PDF fetching, rerun with `-AllowPdfCandidateOnly` and confirm the response includes `pdfCandidates` plus a manual-upload reason.

## Browser extension smoke

1. Open bunken and confirm the Chrome extension sidebar says the expected version, for example `ダウンロード版: v0.3.1`.
2. Download the ZIP and extract it.
3. Open `chrome://extensions` or `brave://extensions`.
4. Remove the old `bunken Web Importer` extension if installed.
5. Load the extracted `bunken-web-importer` folder with `Load unpacked`.
6. Open a real paper landing page with DOI metadata.
7. Open the extension popup.
8. Log in with the same test account.
9. Confirm the preview shows title, DOI and file choices. Edit one field and choose tags and a collection.
10. Click `bunken に保存`.

Required result:

- First save reports `文献を保存しました。` and preserves the edited field.
- Refreshing the page information detects the item. Compare differences, confirm that attachments cannot be replaced and that classifications are additive.
- Check title/year-only matches need confirmation; conflicting DOIs must not be joined.
- Check Scholar and PubMed selection, review, existing-item skip and unverified opt-in, without automatic PDF downloads.
- If a PDF can be fetched by the API, the popup reports PDF saved.
- If the publisher blocks API PDF fetching, the popup distinguishes the attachment error from the paper save. Confirm the candidate can still be opened.
- The paper appears in the bunken list after refresh.

## Completion decision

The goal can be marked complete only after:

- Static and API verification passes.
- Authenticated production smoke passes, or the browser extension smoke proves the same save + duplicate + list visibility flow.
- The downloaded extension ZIP version matches the version shown in bunken.
- No DB schema changes are pending.
