# word_addin

Word citation add-in for bunken. The production task pane and API are deployed
on Vercel.

## Word同期と文献管理の連携

この版は bunken リポジトリの新しいDB関数を使用します。リリース前に [移行・検証手順](https://github.com/luka8267/bunken/blob/main/docs/INTEGRITY_RELEASE.md) を確認し、移行履歴を照合し、未適用の 20270101025225（非公開バックアップ）、20270101025306、20270101025326 を順に適用してください。Vercel上のAPIとタスクペインを同じ版に更新します。移行前のDBには同期できません。

- 文献検索は100件ずつ表示します。タグ、コレクションだけの検索にも対応します。
- 選択文献のメモは開いたときに読み込みます。文書設定にメモをコピーしません。PDFのページはファイル先頭から数えた位置です。
- 同期に失敗したら文書を保存し「未同期の引用を再送」を使います。別の端末や bunken で更新された場合は、比較欄を確認するまでDBの版を置き換えません。手元の文書を正とする場合のみ確認欄にチェックを入れてください。
- APAでは複数文献を文書全体の参考文献順で表示します。著者名が団体名として登録されている場合はそのまま表示します。氏名が正しく出ない場合は bunken の構造化した姓・名を確認してください。

両リポジトリを隣に配置し、`python scripts/check-library-contract.py ../bunken` を実行すると共通モジュール、テストデータ、依存バージョン、RPC名、Chrome拡張のファイル構成を照合できます。

## Wordで文献を探して引用する

1. アドイン内で文字を入力していないときに `/` を押すと検索欄に移動します。入力を止めると自動で検索します。Enter ですぐに検索できます。
2. `Suzuki 2024` や `２０２４　鈴木` のように、先頭または末尾に発行年を加えられます。年を含むタイトルをそのまま探す場合は `"Report 2024"` と入力してください。DOI の URL も貼り付けられます。
3. `絞り込み` でタグやコレクションを指定します。検索欄の × や Esc は検索語だけを消します。`すべて解除` で絞り込みも解除できます。
4. ↓ で検索結果に移り、↑ ↓ で候補を移動して Enter で選択します。選択しただけでは文書は変更されません。`引用設定へ` で様式とページ番号を確認し、`本文に引用を挿入` を押します。`検索に戻る` で検索語を保ったまま戻れます。
5. 現在の設定ですぐに挿入する場合は、候補にフォーカスした状態で Ctrl + Enter（Mac は ⌘ + Enter）、またはダブルクリックを使います。文書の編集や整合性確認が進行中のときは、そちらを先に完了してください。

## Deployment

- [Deployment without localhost](docs/DEPLOYMENT.md)

## App Layout

- `bunkenn\word-app\static`: Word task pane static files.
- `bunkenn\word-app\api\shared`: shared API logic used by Vercel handlers.
- `api\addin\*`: Vercel Python API entry points.
- `public`: generated static output for Vercel.
- `chrome_extension`: Chrome / Brave MV3 extension for saving paper pages to bunken.

## Chrome Extension

The extension is distributed as a ZIP from the bunken app sidebar. It uses the
production API URL baked into `chrome_extension\popup.js` and authenticates with
the same Supabase account as bunken.

Release checklist: [docs/CHROME_EXTENSION_RELEASE_CHECKLIST.md](docs/CHROME_EXTENSION_RELEASE_CHECKLIST.md)

Local install / update:

1. Download the ZIP from the bunken sidebar.
2. Extract the ZIP.
3. Open `chrome://extensions` or `brave://extensions`.
4. Enable developer mode.
5. Remove the old `bunken Web Importer` extension if it is already installed.
6. Choose `Load unpacked` and select the extracted `bunken-web-importer` folder.
7. Log in once. The extension stores a refresh token, not the password.

Smoke test:

1. Open a paper landing page with citation metadata, DOI, or PDF links.
2. Open the extension popup.
3. Confirm title, DOI, and PDF candidate count are shown.
4. Review the Crossref match, edit missing fields, then choose a PDF, supplement, collection and tags as needed.
5. Click `bunken に保存`. For an existing record, compare differences and add only missing files or classifications.
6. Use `文献詳細を開く` to check the saved item. If the publisher blocks API fetching, open the candidate and upload manually.
7. See [the extension guide](chrome_extension/README.md) for search result imports and update instructions.

API smoke test with a real authenticated user:

```powershell
$env:BUNKEN_EXTENSION_ACCESS_TOKEN="<Supabase access token>"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Smoke-ExtensionSave.ps1
```

You can also let the script request an access token through the add-in login API:

```powershell
$env:BUNKEN_EXTENSION_EMAIL="<email>"
$env:BUNKEN_EXTENSION_PASSWORD="<password>"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Smoke-ExtensionSave.ps1
```

This creates one smoke-test paper, posts the same DOI again to verify duplicate
handling, searches it through `/api/addin/papers`, and attempts to save a small
public PDF candidate to Storage. By default it fails if the PDF is not saved.
Use a test account when possible.

Release verification without a user token:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Verify-ExtensionRelease.ps1
```

Release verification with an authenticated smoke save:

```powershell
$env:BUNKEN_EXTENSION_ACCESS_TOKEN="<Supabase access token>"
# or set BUNKEN_EXTENSION_EMAIL and BUNKEN_EXTENSION_PASSWORD
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Verify-ExtensionRelease.ps1 -RunAuthenticatedSmoke
```

For a publisher that blocks server-side PDF fetching, add `-AllowPdfCandidateOnly`.

## Local Taskpane and API

### 引用様式

引用挿入の「引用様式」から Vancouver、APA、ACS、Nature、IEEE、Elsevier Harvard、
Chicago Author-Date、AMA、MLA、Harvard (Cite Them Right)、PLOS、Science を選択できます。
その他のインストール済み様式は「その他の既存様式をCSL IDで指定」から指定します。
存在しないIDはエラーになり、別の様式へ自動的に置き換えません。
標準様式には [CSLの様式定義](https://github.com/citation-style-language/styles)を使用します。
CSLパッケージは検証した版に固定し、従来の `vancouver` IDは `nlm-citation-sequence` に対応付けています。

独自の様式は「自分の様式を作成」から作成できます。

1. 名前と引用形式（著者・年／番号）を選びます。
2. 本文引用と参考文献のテンプレートを編集し、サンプルのプレビューを確認します。
3. 「保存して適用」で、このWord文書内に保存し、既存の引用・参考文献を更新します。
4. 保存後は一覧の「自分の様式」から選択し、「様式を編集」で変更できます。

本文引用の例: `{author}（{year}）[[, {locator}]]`

参考文献の例: `{authors}. {title}.[[ {journal}.]][[ {doiUrl}]]`

`[[...]]` 内の項目が空なら、その部分全体を省略します。利用可能な項目は編集画面に表示されます。
番号形式では、本文・参考文献の両方に `{number}` が必要です。番号は文書中の初出順に振り直され、
複数文献のカスタム本文引用は各文献を整形して `; ` で連結します。本文の上付きも選択できます。
様式はWord文書に保存されます（アカウント全体への同期や別文書への自動共有は行いません）。
カスタム様式はプレーンテキストのテンプレート方式で、CSL XMLやHTMLの直接編集には対応しません。

Build the static task pane into `public`:

```powershell
npm run build
```

Run Vercel locally when you want the task pane and API on one origin:

```powershell
npx vercel dev
```

Then open the local URL shown by Vercel, usually:

```text
http://localhost:3000/taskpane.html
```

Generate local sideload manifests:

```powershell
python bunkenn\generate_manifest.py --local
```

This writes `bunkenn\manifest.local.xml` plus diagnostic variants such as
`manifest.local.minimal.xml`. These files point to `http://localhost:4280` by
default and are ignored by Git. Override the URL when needed:

```powershell
$env:BUNKEN_LOCAL_BASE_URL="http://localhost:3000"
python bunkenn\generate_manifest.py --local
```

For Windows Word Desktop, use `bunkenn\manifest.local.xml` as the sideload
manifest after the local Vercel-compatible server is running. If Word does not
refresh after replacing the manifest, close Word and clear the Office add-in
cache before trying again.

To prepare a Windows shared-folder catalog copy:

```powershell
.\scripts\Prepare-LocalWordSideload.ps1 -BaseUrl "http://localhost:3000" -CheckLocalServer
```

This generates the local manifest and copies it to
`%USERPROFILE%\Documents\bunken-word-addin-catalog\manifest.xml`. Windows Word
loads test add-ins from a trusted shared-folder catalog, so either share that
folder manually or run PowerShell as Administrator with `-CreateShare`:

```powershell
.\scripts\Prepare-LocalWordSideload.ps1 -BaseUrl "http://localhost:3000" -CheckLocalServer -CreateShare
```

If Word keeps showing an old taskpane or 404 after the manifest changes, close
Word and clear the local add-in cache:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Clear-WordAddinCache.ps1
```

If Word or WebView processes are stuck, rerun with `-CloseWord`.

Then add the network share, for example `\\localhost\bunken-word-addin-catalog`,
under Word's trusted add-in catalogs, restart Word, and open the add-in from
`Insert > My Add-ins > Shared Folder`.

Reference: [Microsoft Learn - Sideload Office Add-ins from a network share](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/create-a-network-shared-folder-catalog-for-task-pane-and-content-add-ins).

## Test

```powershell
python -m unittest discover -s tests -v
npm ci --ignore-scripts
npm test
npx playwright install chromium --no-shell
npm run verify:taskpane-offline
npm run verify:extension-offline
python -m json.tool chrome_extension\manifest.json
node --check chrome_extension\popup.js
node tests\test_chrome_extension.js
python -m py_compile `
  api\_bunken_vercel.py `
  bunkenn\word-app\api\shared\data_access.py `
  bunkenn\word-app\api\shared\bunken_service.py `
  bunkenn\word-app\api\shared\bunken_models.py
node --check bunkenn\word-app\static\taskpane.js
npm run build
```

## Production checklist

Before release:

- confirm Vercel env vars: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`
- keep `BUNKEN_ENABLE_DEBUG_ENDPOINTS=false` unless actively debugging
- run the test commands above
- generate a production manifest only when the public URL changed
- clear Word add-in cache after replacing a local manifest

After release:

```powershell
curl.exe -L "https://word-addin-sooty.vercel.app/taskpane.html"
curl.exe -L "https://word-addin-sooty.vercel.app/api/addin/papers?_debug=version"
curl.exe -i -X POST "https://word-addin-sooty.vercel.app/api/addin/extension/save" -H "Content-Type: application/json" -H "Origin: chrome-extension://test" -d "{}"
```

Then smoke-test login, search, citation insertion, bibliography update, style
switching, and document citation sync in Word.
