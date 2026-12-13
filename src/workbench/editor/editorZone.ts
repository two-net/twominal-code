// A box of the app's between two lines of an editor, as high as what is in
// it. The lines below make room for it.

import { StableEditorScrollState } from "monaco-editor/editor/browser/stableEditorScroll";
import { monaco } from "../../editor-core/monaco";

/** Longer lines are hard to read. */
const MAX_WIDTH = 760;
const MARGIN = 16;

let nextId = 1;

export interface ZoneOptions {
  class: string;
  /** The line that the box stands under, or 0 for the top. */
  after(): number;
  /** Among several at one line, the lowest comes first. */
  ordinal?: number;
  /** Until it is known. */
  height?: number;
}

export class EditorZone {
  /** What is in the box goes in here. */
  readonly node = document.createElement("div");
  private readonly widget: monaco.editor.IOverlayWidget;
  private readonly zone: monaco.editor.IViewZone;
  private id = "";
  private readonly sizes: ResizeObserver;
  private readonly listener: monaco.IDisposable;

  constructor(
    readonly editor: monaco.editor.ICodeEditor,
    private readonly options: ZoneOptions,
  ) {
    this.node.className = options.class;
    const name = `twominal.zone.${nextId++}`;
    this.widget = { getId: () => name, getDomNode: () => this.node, getPosition: () => null };
    this.zone = {
      afterLineNumber: options.after(),
      heightInPx: options.height ?? 70,
      ordinal: options.ordinal ?? 0,
      showInHiddenAreas: true,
      domNode: document.createElement("div"),
      onDomNodeTop: (top) => (this.node.style.top = `${top}px`),
    };
    editor.addOverlayWidget(this.widget);
    this.change((accessor) => (this.id = accessor.addZone(this.zone)));
    this.sizes = new ResizeObserver(() => this.resize());
    this.sizes.observe(this.node);
    this.listener = editor.onDidLayoutChange(() => this.widen());
    this.widen();
  }

  /** The text on the screen stays where it is, also when the box is above it. */
  private change(what: (accessor: monaco.editor.IViewZoneChangeAccessor) => void): void {
    const before = this.editor.getModel() ? StableEditorScrollState.capture(this.editor) : undefined;
    this.editor.changeViewZones(what);
    before?.restore(this.editor);
  }

  private widen(): void {
    const { contentLeft, contentWidth } = this.editor.getLayoutInfo();
    this.node.style.left = `${contentLeft}px`;
    this.node.style.width = `${Math.min(MAX_WIDTH, contentWidth - MARGIN)}px`;
  }

  private resize(): void {
    const height = this.node.offsetHeight;
    if (!height || height === this.zone.heightInPx) return;
    this.zone.heightInPx = height;
    this.layout();
  }

  private layout(): void {
    // Monaco moves a zone with the text, but places it anew where it was told.
    this.zone.afterLineNumber = this.options.after();
    this.change((accessor) => accessor.layoutZone(this.id));
  }

  /** The line may be another one now. Says whether it is. */
  move(): boolean {
    if (this.options.after() === this.zone.afterLineNumber) return false;
    this.layout();
    return true;
  }

  /** Brings the box to the screen. */
  reveal(): void {
    const line = this.options.after();
    const { height } = this.editor.getLayoutInfo();
    const own = this.zone.heightInPx ?? 0;
    const scrolled = this.editor.getScrollTop();
    const top = line > 0 ? this.editor.getBottomForLineNumber(line) : 0;
    if (top < scrolled || top + own > scrolled + height) this.editor.setScrollTop(Math.max(0, top - height / 4));
  }

  /** Brings the lower end of the box to the screen, where one writes. */
  revealEnd(): void {
    const line = this.options.after();
    const end = (line > 0 ? this.editor.getBottomForLineNumber(line) : 0) + (this.zone.heightInPx ?? 0);
    const { height } = this.editor.getLayoutInfo();
    if (end > this.editor.getScrollTop() + height) this.editor.setScrollTop(end + MARGIN - height);
  }

  /** Whoever drew into the node has to clear it. */
  dispose(): void {
    this.listener.dispose();
    this.sizes.disconnect();
    this.change((accessor) => accessor.removeZone(this.id));
    this.editor.removeOverlayWidget(this.widget);
  }
}
