// @vitest-environment happy-dom
// Opening a file from the Explorer.
import { afterEach, describe, expect, it, vi } from "vitest";

window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
const { editors } = await import("../editor/editors");
const { layout } = await import("../layout/layout");
const { explorer } = await import("./explorer");

const opened = () => vi.spyOn(editors, "openFile").mockResolvedValue({} as Awaited<ReturnType<typeof editors.openFile>>);
const panel = (visible: boolean, maximized: boolean) => {
  layout.panelVisible.value = visible;
  layout.panelMaximized.value = maximized;
};
afterEach(() => {
  vi.restoreAllMocks();
  panel(false, false);
});

describe("a file opened from the Explorer", () => {
  it("gives the editor area back from a maximized panel, as in VS Code", async () => {
    const open = opened();
    panel(true, true);
    await explorer.openFile("/w/a.txt", { preview: true, preserveFocus: true });
    expect(open).toHaveBeenCalledWith("/w/a.txt", { preview: true, preserveFocus: true });
    expect([layout.panelVisible.value, layout.panelMaximized.value]).toEqual([true, false]);
  });

  it("leaves a hidden panel to come back maximized", async () => {
    opened();
    panel(false, true);
    await explorer.openFile("/w/a.txt");
    expect([layout.panelVisible.value, layout.panelMaximized.value]).toEqual([false, true]);
  });
});
