// Create an unlinked copy without mutating the original or contacting the API.
globalThis.bunkenSubmissionCopy = ({ CITATION_TAG, DOCUMENT_STATE_KEY, isBibliography }) => {
  function officeFileRequest(request, message) {
    return new Promise((resolve, reject) => request(result => {
      if (result.status === Office.AsyncResultStatus.Succeeded) resolve(result.value);
      else reject(new Error(message));
    }));
  }

  async function readCompressedDocument() {
    const file = await officeFileRequest(callback => Office.context.document.getFileAsync(
      Office.FileType.Compressed, { sliceSize: 1024 * 1024 }, callback
    ), "文書を読み取れません。DOCX 形式で開いてください。");
    try {
      const bytes = new Uint8Array(file.size);
      let offset = 0;
      for (let i = 0; i < file.sliceCount; i++) {
        const slice = await officeFileRequest(callback => file.getSliceAsync(i, callback), "文書の読み取りに失敗しました。");
        if (slice.index !== i || !slice.data?.length || slice.data.length > bytes.length - offset) {
          throw new Error("文書のデータが不完全です。");
        }
        bytes.set(slice.data, offset);
        offset += slice.data.length;
      }
      if (!offset || offset !== bytes.length) throw new Error("文書のデータが不完全です。");
      // A multiple of three avoids Base64 padding between chunks.
      const chunks = [];
      for (let i = 0; i < bytes.length; i += 24576) {
        chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
      }
      return chunks.join("");
    } finally {
      await officeFileRequest(callback => file.closeAsync(callback), "読み取り用ファイルを閉じられませんでした。");
    }
  }

  async function createSubmissionCopy() {
    if (!Office.context.requirements?.isSetSupported("WordApiHiddenDocument", "1.4") ||
        !Office.context.document.getFileAsync || !Office.FileType?.Compressed) {
      throw new Error("投稿用の別文書には対応する Windows 版または Mac 版 Word が必要です。");
    }
    const base64 = await readCompressedDocument();
    return Word.run(async context => {
      const copy = context.application.createDocument(base64);
      await context.sync();
      if (!copy || copy === context.document || copy.contentControls === context.document.contentControls ||
          copy.settings === context.document.settings) throw new Error("別文書を確認できません。");

      const isLink = item => item.tag === CITATION_TAG || isBibliography(item);
      const readCopy = async () => {
        const controls = copy.contentControls;
        const setting = copy.settings.getItemOrNullObject(DOCUMENT_STATE_KEY);
        context.load(controls, "items/id,items/tag,items/title,items/text,items/cannotDelete");
        context.load(copy.body, "text");
        await context.sync();
        const others = controls.items.filter(item => !isLink(item)).map(c => [c.id, c.tag, c.title, c.text]);
        return {
          links: controls.items.filter(isLink), setting,
          preserved: JSON.stringify([copy.body.text, others]),
        };
      };
      const before = await readCopy();
      if (!before.links.length) throw new Error("解除できる bunken の引用・参考文献がありません。");
      if (before.links.some(c => c.cannotDelete)) throw new Error("ロックされた引用・参考文献があります。");
      for (const control of before.links) control.delete(true);
      if (!before.setting.isNullObject) before.setting.delete();
      await context.sync();
      const after = await readCopy();
      if (after.links.length || !after.setting.isNullObject || before.preserved !== after.preserved) {
        throw new Error("リンクの解除または文書内容の保持を確認できません。");
      }
      copy.open();
      await context.sync();
      return before.links.length;
    });
  }

  return createSubmissionCopy;
};
