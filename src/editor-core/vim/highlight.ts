// Marks what the last search finds (`hlsearch`), in the lines in view.

import { monaco } from "../monaco";
import { matchesBetween, type Lines } from "./search";

const MARGIN = 20;
const MAX_MATCHES = 2000;

export class SearchHighlight {
  private query: RegExp | undefined;
  private frame = 0;
  private readonly decorations: monaco.editor.IEditorDecorationsCollection;

  constructor(
    private readonly editor: monaco.editor.ICodeEditor,
    private readonly lines: Lines,
    /** Whether the editor still shows these lines. The engine marks matches a little after a search, and the file may be gone by then. */
    private readonly shown: () => boolean,
  ) {
    this.decorations = editor.createDecorationsCollection();
  }

  /** Keeps up with what is in view. */
  attach(): monaco.IDisposable[] {
    const later = () => this.schedule();
    later();
    return [this.editor.onDidScrollChange(later), this.editor.onDidChangeModelContent(later), this.editor.onDidLayoutChange(later), { dispose: () => this.stop() }];
  }

  show(query: RegExp | undefined): void {
    this.query = query;
    this.update();
  }

  private schedule(): void {
    if (!this.query || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  private update(): void {
    const { query } = this;
    if (!this.shown()) return;
    if (!query) return this.decorations.clear();
    const count = this.lines.lineCount();
    const found = this.editor.getVisibleRanges().flatMap((r) => matchesBetween(this.lines, query, Math.max(0, r.startLineNumber - 1 - MARGIN), Math.min(count - 1, r.endLineNumber - 1 + MARGIN), MAX_MATCHES));
    this.decorations.set(
      found.map((m) => ({
        range: new monaco.Range(m.from.line + 1, m.from.ch + 1, m.to.line + 1, m.to.ch + 1),
        options: { className: "vim-search-match", stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      })),
    );
  }

  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}
