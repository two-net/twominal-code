// A diff drawn into an editor: the lines the editor has are marked, and those
// that only the other text has are shown between them. It works both ways: for
// an agent's changes the editor has the text after them (SRS AP-4), and for
// inline assist the text before (AP-8).

import { plural } from "../../../base/l10n";
import type { Hunk } from "../../../base/lines";
import { monaco } from "../../../editor-core/monaco";

/** Lines drawn of one hunk's other text; the rest are only counted. */
const DRAWN_LINES = 400;

let nextId = 1;

interface Zone {
  id: string;
  zone: monaco.editor.IViewZone;
  text: string;
}

interface Actions {
  widget: monaco.editor.IOverlayWidget;
  node: HTMLElement;
  /** 1-based first line of the hunk in the editor, and the line above its zone. */
  after: number;
  last: number;
}

export class InlineDiff {
  private readonly decorations: monaco.editor.IEditorDecorationsCollection;
  private zones: Zone[] = [];
  private actions: Actions[] = [];
  private readonly listeners: monaco.IDisposable[];

  constructor(
    private readonly editor: monaco.editor.ICodeEditor,
    /** Which text is in the editor. */
    private readonly has: "before" | "after",
  ) {
    this.decorations = editor.createDecorationsCollection();
    this.listeners = [
      editor.onDidScrollChange(() => this.place()),
      editor.onDidLayoutChange(() => this.place()),
      editor.onDidChangeHiddenAreas(() => this.place()),
      editor.onDidChangeConfiguration((e) => {
        if (!e.hasChanged(monaco.editor.EditorOption.fontInfo) && !e.hasChanged(monaco.editor.EditorOption.lineHeight)) return;
        const hunks = this.shown;
        this.drawZones([]);
        this.drawZones(hunks);
      }),
    ];
  }

  private shown: readonly Hunk[] = [];

  /** Draws these hunks instead of those before. `actionsFor` makes what stands at the right of each. */
  show(hunks: readonly Hunk[], actionsFor?: (hunk: Hunk, index: number) => HTMLElement): void {
    this.shown = hunks;
    const after = this.has === "after";
    this.decorations.set(
      hunks.flatMap((hunk): monaco.editor.IModelDeltaDecoration[] => {
        const start = after ? hunk.modifiedStart : hunk.originalStart;
        const length = after ? hunk.modifiedLength : hunk.originalLength;
        if (!length) return [];
        const kind = after ? "added" : "removed";
        return [
          {
            range: new monaco.Range(start + 1, 1, start + length, 1),
            options: {
              isWholeLine: true,
              className: `inline-diff-line inline-diff-${kind}`,
              linesDecorationsClassName: `inline-diff-sign inline-diff-sign-${kind}`,
              overviewRuler: { color: { id: `editorOverviewRuler.${kind === "added" ? "added" : "deleted"}Foreground` }, position: monaco.editor.OverviewRulerLane.Full },
              stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            },
          },
        ];
      }),
    );
    this.drawZones(hunks);
    this.drawActions(hunks, actionsFor);
  }

  private otherLines(hunk: Hunk): readonly string[] {
    return this.has === "after" ? hunk.removed : hunk.added;
  }

  /** The line of the editor that the other text of a hunk stands under. */
  private lineAbove(hunk: Hunk): number {
    return this.has === "after" ? hunk.modifiedStart : hunk.originalStart + hunk.originalLength;
  }

  private drawZones(hunks: readonly Hunk[]): void {
    const wanted = hunks.filter((hunk) => this.otherLines(hunk).length).map((hunk) => ({ hunk, text: this.otherLines(hunk).join("\n") }));
    this.editor.changeViewZones((accessor) => {
      // While the user types, the same zones only move.
      if (wanted.length === this.zones.length && wanted.every(({ text }, index) => text === this.zones[index].text)) {
        wanted.forEach(({ hunk }, index) => {
          const { id, zone } = this.zones[index];
          const line = this.lineAbove(hunk);
          if (zone.afterLineNumber === line) return;
          zone.afterLineNumber = line;
          accessor.layoutZone(id);
        });
        return;
      }
      for (const { id } of this.zones) accessor.removeZone(id);
      this.zones = wanted.map(({ hunk, text }) => {
        const zone = this.newZone(this.otherLines(hunk), this.lineAbove(hunk));
        return { id: accessor.addZone(zone), zone, text };
      });
    });
  }

  private newZone(lines: readonly string[], afterLineNumber: number): monaco.editor.IViewZone {
    const kind = this.has === "after" ? "removed" : "added";
    const drawn = lines.slice(0, DRAWN_LINES);
    const rest = lines.length - drawn.length;
    const lineHeight = this.editor.getOption(monaco.editor.EditorOption.lineHeight);
    const domNode = document.createElement("div");
    domNode.className = `inline-diff-zone inline-diff-${kind}`;
    domNode.style.lineHeight = `${lineHeight}px`;
    this.editor.applyFontInfo(domNode);
    const code = document.createElement("div");
    code.className = "inline-diff-code";
    code.style.tabSize = String(this.editor.getModel()?.getOptions().tabSize ?? 4);
    code.textContent = drawn.join("\n");
    domNode.append(code);
    if (rest) {
      const more = document.createElement("div");
      more.className = "inline-diff-more";
      more.textContent = plural(rest, "… {0} more line", "… {0} more lines");
      domNode.append(more);
    }
    const language = this.editor.getModel()?.getLanguageId();
    if (language && language !== "plaintext") {
      // Monaco escapes the text it colours.
      void monaco.editor.colorize(drawn.join("\n"), language, { tabSize: this.editor.getModel()?.getOptions().tabSize ?? 4 }).then(
        (html) => (code.innerHTML = html),
        () => undefined,
      );
    }
    const marginDomNode = document.createElement("div");
    marginDomNode.className = `inline-diff-margin inline-diff-${kind}`;
    marginDomNode.style.lineHeight = `${lineHeight}px`;
    // Not by colour alone (ACC-2).
    marginDomNode.textContent = drawn.map(() => (kind === "removed" ? "−" : "+")).join("\n");
    const width = this.editor.getOption(monaco.editor.EditorOption.fontInfo).typicalHalfwidthCharacterWidth;
    return {
      afterLineNumber,
      heightInLines: drawn.length + (rest ? 1 : 0),
      minWidthInPx: Math.ceil(Math.max(...drawn.map((line) => line.length)) * width),
      domNode,
      marginDomNode,
      suppressMouseDown: true,
    };
  }

  private drawActions(hunks: readonly Hunk[], actionsFor?: (hunk: Hunk, index: number) => HTMLElement): void {
    for (const { widget } of this.actions) this.editor.removeOverlayWidget(widget);
    this.actions = !actionsFor
      ? []
      : hunks.map((hunk, index) => {
          const node = document.createElement("div");
          node.className = "inline-diff-actions";
          node.append(actionsFor(hunk, index));
          // The editor keeps the focus, and the place in it.
          node.addEventListener("mousedown", (e) => e.preventDefault());
          const id = `twominal.inlineDiff.${nextId++}`;
          const widget: monaco.editor.IOverlayWidget = { getId: () => id, getDomNode: () => node, getPosition: () => null };
          this.editor.addOverlayWidget(widget);
          const above = this.lineAbove(hunk);
          return { widget, node, after: above, last: this.has === "after" ? hunk.modifiedStart + hunk.modifiedLength : above };
        });
    this.place();
  }

  /** Each hunk's actions stand at its top, or at the top of the editor while the hunk goes on below it. */
  private place(): void {
    if (!this.actions.length || !this.editor.getModel()) return;
    const { width, height, contentLeft, contentWidth } = this.editor.getLayoutInfo();
    const lines = this.editor.getModel()!.getLineCount();
    const scrolled = this.editor.getScrollTop();
    const right = width - contentLeft - contentWidth + 12;
    for (const { node, after, last } of this.actions) {
      const top = (after > 0 ? this.editor.getBottomForLineNumber(Math.min(after, lines)) : 0) - scrolled;
      const bottom = (last > after ? this.editor.getBottomForLineNumber(Math.min(last, lines)) : last < lines ? this.editor.getTopForLineNumber(last + 1) : this.editor.getScrollHeight()) - scrolled;
      const visible = bottom > 0 && top < height;
      node.hidden = !visible;
      if (!visible) continue;
      node.style.top = `${Math.max(0, Math.min(top, height - 24))}px`;
      node.style.right = `${right}px`;
    }
  }

  dispose(): void {
    for (const listener of this.listeners) listener.dispose();
    this.show([]);
  }
}
