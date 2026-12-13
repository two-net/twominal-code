// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { monaco } from "../../editor-core/monaco";

vi.mock("monaco-editor/editor/browser/stableEditorScroll", () => ({ StableEditorScrollState: { capture: () => ({ restore: () => undefined }) } }));
vi.mock("../../editor-core/monaco", () => ({ monaco: {} }));
const { EditorZone } = await import("./editorZone");

const LINE = 20;
const HEIGHT = 400;

/** An editor of 20 px lines in which 400 px are to be seen. */
function makeEditor() {
  let top = 0;
  const zones = { addZone: () => "1", removeZone: () => undefined, layoutZone: () => undefined };
  const nothing = { dispose: () => undefined };
  return {
    getModel: () => undefined,
    addOverlayWidget: () => undefined,
    removeOverlayWidget: () => undefined,
    changeViewZones: (change: (accessor: typeof zones) => void) => change(zones),
    onDidLayoutChange: () => nothing,
    getLayoutInfo: () => ({ contentLeft: 0, contentWidth: 600, height: HEIGHT }),
    getBottomForLineNumber: (line: number) => line * LINE,
    getScrollTop: () => top,
    setScrollTop: (to: number) => void (top = to),
  };
}

const made: InstanceType<typeof EditorZone>[] = [];
const zoneAfter = (editor: ReturnType<typeof makeEditor>, line: number, height: number) => {
  const zone = new EditorZone(editor as unknown as monaco.editor.ICodeEditor, { class: "box", after: () => line, height });
  made.push(zone);
  return zone;
};
afterEach(() => made.splice(0).forEach((zone) => zone.dispose()));

describe("a box between two lines", () => {
  it("comes to the screen from its top on", () => {
    const editor = makeEditor();
    zoneAfter(editor, 5, 100).reveal();
    expect(editor.getScrollTop()).toBe(0);
    zoneAfter(editor, 18, 100).reveal();
    expect(editor.getScrollTop()).toBe(18 * LINE - HEIGHT / 4);
  });

  it("shows its lower end, also if it is higher than the editor", () => {
    const editor = makeEditor();
    zoneAfter(editor, 5, 100).revealEnd();
    expect(editor.getScrollTop()).toBe(0);
    for (const [line, height] of [[15, 160], [3, 900]] as const) {
      zoneAfter(editor, line, height).revealEnd();
      const end = line * LINE + height;
      const below = editor.getScrollTop() + HEIGHT - end;
      expect([below >= 0, below < LINE]).toEqual([true, true]);
    }
  });
});
