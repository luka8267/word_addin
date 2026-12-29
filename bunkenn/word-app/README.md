# bunken Word App

This folder contains the Word add-in UI and shared API code used by the Vercel
deployment.

## Structure

```text
word-app/
  static/          Office task pane files, icons, and command files
  api/shared/      Supabase and citation logic shared by Vercel handlers
```

The Vercel entry points live at the repository root under `api/addin/*`. They
import shared code from `api/shared`.

## Static Build

```powershell
npm run build
```

This copies `bunkenn\word-app\static` to the root `public` directory for Vercel.

## API Checks

```powershell
python -m py_compile `
  api\_bunken_vercel.py `
  bunkenn\word-app\api\shared\data_access.py `
  bunkenn\word-app\api\shared\bunken_service.py `
  bunkenn\word-app\api\shared\bunken_models.py
```

## 引用と参考文献の確認

1. Word のタスクペインで「参考文献」→「整合性を確認・更新をプレビュー」を選びます。
   この段階では本文・文書設定の変更や引用の同期は行いません。
2. 「本文引用（初出順）」と「参考文献」を開き、現在の表示と更新後の表示を比較します。
   初出順の番号、保存記録との差、欠落・重複、手編集された引用などを確認できます。
   同じ文献の別の箇所での再引用は正常です。同じ引用内の同一 ID は更新時にまとめます。
3. 「この内容で更新」で反映し、「閉じる」で取り消します。
   従来の「参考文献を更新」は通常は直接更新します。本文の手編集や古い引用記録が
   見つかった場合は確認に切り替わります。読めない引用、重複した引用 ID・参考文献欄、
   編集ロック等がある場合は、対象を確認してからやり直してください。

確認対象は bunken の引用と参考文献欄です。通常の文字列として手入力した引用は識別できません。
プレビューは文字と番号の比較で、Word 上の改行位置や書式を完全には再現しません。

## 削除・統合された文献の修復

1. 更新またはプレビューで「未解決の引用」が出たら、変更元のタイトル・ID・本文の引用位置・
   ページ番号・文脈を確認します。タイトルと文脈は取得できた場合に表示します。
   引用中の既知のタイトルは文書設定にも保存します。古い文書では参考文献欄の番号が
   一意に対応するときだけ、該当行を補足表示します。
2. 統合履歴があれば統合先が表示されます。候補がない文献は各行でタイトル・著者・DOI
   などを検索し、自分の文献から修復先を選びます。選択だけでは本文は変わりません。
3. 全件を選んで「変更内容を確認」→「この修復先に変更して更新」で確定します。
   同じ変更元 ID の全箇所を変更し、引用ごとのページ番号を保持します。
   通常更新で統合先のみが提示された場合は、従来どおり「統合先に変更して参考文献を更新」
   で確定できます。「キャンセル」「閉じる」では書き込みません。

適用前に本文・引用順・参考文献・保存設定と候補を再取得し、修復後の全 ID と整形結果を検証します。
変更や取得失敗があれば再確認してください。Word の編集と設定保存・同期は別処理です。
編集後に設定の競合や保存失敗が出た場合は、再更新する前に本文と記録を照合し、
必要なら Word の「元に戻す」を使ってください。同期のみ未完了なら「引用一覧を更新」を実行します。

## 投稿用の別文書

1. 編集用 DOCX の表示を確認し、必要な修復・更新を済ませてから「投稿用の別文書を作成」を選びます。
2. 新しく開いた文書で引用・書式・図表やフィールドを確認し、**原本とは別の名前**で保存します。

対応する Windows / Mac 版 Word が必要です（[WordApiHiddenDocument 1.4](https://learn.microsoft.com/en-us/javascript/api/requirement-sets/word/word-api-1-4-hidden-document-requirement-set?view=word-js-preview)）。
原本を [getFileAsync](https://learn.microsoft.com/en-us/javascript/api/office/office.document?view=common-js-preview)
で読み込み、文書全体のコピーでのみ bunken の引用・参考文献コントロールを
[delete(true)](https://learn.microsoft.com/en-us/javascript/api/word/word.contentcontrol?view=word-js-preview)
で解除し、アドイン設定の `bunkenDocumentState` を削除します。ほかのフィールドや書式は作り直しません。
コピーの本文・他のコントロールと解除結果を確認してから開きます。原本は保存・編集せず、
ファイルを外部送信しません。非対応環境・読み取り失敗・解除失敗時にも原本の編集には切り替えません。
コメント、変更履歴や個人情報を削除する機能ではありません。

## Word アドインのテスト

リポジトリのルートで、開発依存関係をインストール済みの環境から実行します。
Word、Office の文書設定、API 通信はモックを使用し、実アカウントや実 DB は不要です。

```powershell
node --test tests/test_taskpane_*.js
```
