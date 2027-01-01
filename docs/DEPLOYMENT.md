# Deployment

## Word同期と文献管理の連携

この版は bunken リポジトリの新しいDB関数を使用します。リリース前に [移行・検証手順](https://github.com/luka8267/bunken/blob/main/docs/INTEGRITY_RELEASE.md) を確認し、移行履歴を照合し、未適用の 20270101025225（非公開バックアップ）、20270101025306、20270101025326 を順に適用してください。Vercel上のAPIとタスクペインを同じ版に更新します。移行前のDBには同期できません。

- 文献検索は100件ずつ表示します。タグ、コレクションだけの検索にも対応します。
- 選択文献のメモは開いたときに読み込みます。文書設定にメモをコピーしません。PDFのページはファイル先頭から数えた位置です。
- 同期に失敗したら文書を保存し「未同期の引用を再送」を使います。別の端末や bunken で更新された場合は、比較欄を確認するまでDBの版を置き換えません。手元の文書を正とする場合のみ確認欄にチェックを入れてください。
- APAでは複数文献を文書全体の参考文献順で表示します。著者名が団体名として登録されている場合はそのまま表示します。氏名が正しく出ない場合は bunken の構造化した姓・名を確認してください。

両リポジトリを隣に配置し、`python scripts/check-library-contract.py ../bunken` を実行すると共通モジュール、テストデータ、依存バージョン、RPC名、Chrome拡張のファイル構成を照合できます。

## Production Host

The Word add-in is deployed on Vercel. Vercel serves the static task pane and
the Python API from the same origin.

Production URL currently used by the manifest:

```text
https://word-addin-sooty.vercel.app
```

Vercel files in this repo:

- `vercel.json`
- `api/addin/*`
- `requirements.txt`
- `package.json`
- `bunkenn/word-app/static`
- `bunkenn/word-app/api/shared`

## Word Add-in Manifest

Use:

```text
bunkenn/manifest.production.xml
```

This manifest points Word to the Vercel URL, so Word does not need localhost.

Generate a production manifest for a new Vercel URL:

```powershell
$env:BUNKEN_PUBLIC_BASE_URL="https://<your-vercel-app>.vercel.app"
python bunkenn\generate_manifest.py
```

Use the generated `bunkenn/manifest.production.xml` in Word.

## Vercel Deployment

1. Import `luka8267/word_addin` into Vercel.
2. Use the repository root as the Vercel project root.
3. Keep the framework preset as `Other`.
4. Build command: `npm run build`.
5. Output directory: `public`.
6. Set environment variables:

```text
SUPABASE_URL=https://udhgdndfcmdgpnxpksvo.supabase.co
SUPABASE_PUBLISHABLE_KEY=<Supabase anon or publishable key>
```

Optional debug variable:

```text
BUNKEN_ENABLE_DEBUG_ENDPOINTS=true
```

Keep debug endpoints disabled in normal production:

```text
BUNKEN_ENABLE_DEBUG_ENDPOINTS=false
```

7. Deploy the `main` branch.
8. Check:

```powershell
curl.exe -L https://<your-vercel-app>.vercel.app/taskpane.html
curl.exe -L "https://<your-vercel-app>.vercel.app/api/addin/papers?_debug=version"
```

Expected API version:

```json
{"version":"citation-context-sync-v1"}
```

## Local Environment

For local Vercel-compatible testing:

```powershell
npm install
npm run build
npx vercel dev
```

Use the URL shown by Vercel, usually:

```text
http://localhost:3000/taskpane.html
```

Generate a local manifest for that URL:

```powershell
$env:BUNKEN_LOCAL_BASE_URL="http://localhost:3000"
python bunkenn\generate_manifest.py --local
```

Prepare the Word shared-folder catalog:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Prepare-LocalWordSideload.ps1 -BaseUrl "http://localhost:3000" -CheckLocalServer -CreateShare
```

If Word keeps showing old UI:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Clear-WordAddinCache.ps1 -CloseWord
```

## Manifest Management

- Production manifest: `bunkenn/manifest.production.xml`
- Default checked-in manifest: `bunkenn/manifest.xml`
- Local generated manifests: `bunkenn/manifest.local*.xml`, ignored by Git
- Windows shared-folder copy:
  `%USERPROFILE%\Documents\bunken-word-addin-catalog\manifest.xml`

When the Vercel URL changes:

```powershell
$env:BUNKEN_PUBLIC_BASE_URL="https://<new-vercel-app>.vercel.app"
python bunkenn\generate_manifest.py
git diff -- bunkenn\manifest.production.xml bunkenn\manifest.xml
```

After replacing a manifest in Word, restart Word and clear cache if necessary.

## Release Checks

Before pushing:

```powershell
python -m py_compile `
  api\_bunken_vercel.py `
  bunkenn\word-app\api\shared\data_access.py `
  bunkenn\word-app\api\shared\bunken_service.py `
  bunkenn\word-app\api\shared\bunken_models.py
python -m unittest discover -s tests -v
node --check bunkenn\word-app\static\taskpane.js
npm run build
```

After deploy:

- taskpane loads
- login works
- search works by title, DOI, year, tag, and collection
- citation insertion works
- reference list update does not duplicate old bibliography blocks
- style switching updates existing citations
- document citation sync updates context counts

## Logs and Troubleshooting

Vercel:

- Project > Deployments > latest deployment > Build Logs
- Project > Deployments > latest deployment > Functions logs
- Check `/api/addin/papers?_debug=version` only when debug endpoints are enabled.

Word Desktop:

- A 404 usually means the manifest URL points to the wrong static location.
- An old UI usually means Word cached the add-in.
- A login/search error usually means Vercel env vars or Supabase auth/RLS failed.

Supabase:

- API logs show REST/RLS failures.
- Auth logs show login/session failures.
- Postgres logs show SQL errors.
