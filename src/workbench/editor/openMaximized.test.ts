// @vitest-environment happy-dom
// Opening something while the panel is maximized.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
const { editors } = await import("./editors");
const { layout } = await import("../layout/layout");

const page = (id: string) => ({ kind: "custom" as const, id, title: id, icon: "file", render: () => null });
const panel = (visible: boolean, maximized: boolean) => {
  layout.panelVisible.value = visible;
  layout.panelMaximized.value = maximized;
};
const isPanel = () => [layout.panelVisible.value, layout.panelMaximized.value];

beforeEach(() => void editors.openInput(page("first"), { preview: false }));
afterEach(async () => {
  for (const group of [...editors.groups.value]) await editors.close(group, [...group.editors.value], async () => true);
  panel(false, false);
});

describe("a maximized panel, as in VS Code", () => {
  it("gives the editor area back to whatever opens", () => {
    panel(true, true);
    editors.openInput(page("second"), { preserveFocus: true });
    expect(isPanel()).toEqual([true, false]);
  });

  it("gives it back to a file", async () => {
    panel(true, true);
    await editors.openFile("/w/picture.png");
    expect(isPanel()).toEqual([true, false]);
  });

  it("gives it back to what is open already", () => {
    panel(true, true);
    editors.openInput(editors.activeInput!);
    expect(isPanel()).toEqual([true, false]);
  });

  it("gives it back to an editor that goes to another group", () => {
    const from = editors.activeGroup.value;
    const to = editors.splitGroup(from, "right", false);
    panel(true, true);
    editors.moveEditor(from, from.active.value!, to);
    expect(isPanel()).toEqual([true, false]);
  });

  it("stays for a tab that is only added", () => {
    panel(true, true);
    editors.openInput(page("second"), { background: true });
    expect(isPanel()).toEqual([true, true]);
  });

  it("stays if a file cannot be opened", async () => {
    panel(true, true);
    await expect(editors.openFile("/w/gone.txt")).rejects.toThrow();
    expect(isPanel()).toEqual([true, true]);
  });

  it("comes back maximized if it is hidden", () => {
    panel(false, true);
    editors.openInput(page("second"));
    expect(isPanel()).toEqual([false, true]);
  });
});
