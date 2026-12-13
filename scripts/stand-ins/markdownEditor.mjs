// Instead of the modules of VS Code's Markdown extension that make its editor
// for formatted text. That editor is an experiment in VS Code too, made of API
// that is not stable, and the manifest here does not offer it. The rest of the
// extension, the preview included, does without.

export class MarkdownEditorProvider {
  static viewType = "vscode.markdown.editor";
  executeCommand = async () => undefined;
  endTelemetrySessions() {}
  dispose() {}
  resolveCustomTextEditor() {
    throw new Error("Twominal Code has no editor for formatted Markdown.");
  }
}

/** Editors for blocks of code, from other extensions. They are for that editor only. */
export const codeBlockEditorPresentation = {
  safeParse: (value) => ({ success: true, data: value }),
  parse: (value) => value,
};

/** What links show beside them, in that editor. */
export const createSharedLinkPresentationService = () => ({ refresh() {}, async openLink() {}, dispose() {} });
export const registerLinkPresentationProvider = () => ({ dispose() {} });
