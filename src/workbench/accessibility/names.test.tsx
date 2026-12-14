// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render, type ComponentChild } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

const { monaco } = await import("../../editor-core/monaco");
const { setEditorSettings } = await import("../../editor-core/settings");
const { CODE, MARKUP } = await import("../../extension-host/protocol/notebooks");
const { configuration } = await import("../config/configuration");
const { breakpoints, placeOfFrame } = await import("../debug/debugService");
const { DebugView, registerDebugPanes } = await import("../debug/DebugView");
const { spokenCell } = await import("../notebook/CellView");
const { NotebookModel, textCell } = await import("../notebook/notebookModel");
const { GroupHeader, SectionHeader, toggle } = await import("../scm/parts");
const { StateIcon } = await import("../testing/TestingView");
const { tabContentProps, tabProps } = await import("../ui/tabStrip");
const { Tree } = await import("../ui/Tree");
const { TreeModel } = await import("../ui/treeModel");

setEditorSettings(configuration);

let root: HTMLElement;
beforeEach(() => void document.body.append((root = document.createElement("div"))));
afterEach(() => {
  act(() => render(null, root));
  root.remove();
});
const draw = (what: ComponentChild) => act(() => render(what, root));
const nameOf = (selector: string) => root.querySelector(selector)?.getAttribute("aria-label");
const namesOf = (selector: string) => [...root.querySelectorAll(selector)].map((element) => element.getAttribute("aria-label"));

describe("what a row is called says what one sees of it (ACC-3)", () => {
  it("for the groups of Source Control", () => {
    draw(<GroupHeader id="/w:index" label="Staged Changes" count={1} actions={null} />);
    expect(nameOf("[role=treeitem]")).toBe("Staged Changes, 1 change");
    expect(root.querySelector("[role=treeitem]")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("for a repository, whose header is a button next to its actions", () => {
    draw(<SectionHeader id="/w" title="/w" name="w" active count={3} actions={<button type="button">Commit</button>} />);
    const button = root.querySelector(".header-toggle")!;
    expect(button.querySelector("button")).toBeNull();
    expect([button.getAttribute("aria-expanded"), button.textContent, nameOf(".scm-count")]).toEqual(["true", "w", "3 changes"]);
    act(() => void toggle("/w"));
    expect(root.querySelector(".header-toggle")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("for breakpoints", () => {
    registerDebugPanes();
    breakpoints.addFunction("main");
    act(() => breakpoints.setEnabled(breakpoints.functions.peek(), false));
    draw(<DebugView />);
    expect(namesOf(".debug-row")).toContain("Function breakpoint main, disabled");
  });

  it("for where the debugger stopped", () => {
    expect(placeOfFrame({ id: 1, name: "main", line: 12, column: 1, source: { path: "/w/app.ts" } })).toBe("app.ts, line 12");
    expect(placeOfFrame({ id: 1, name: "main", line: 0, column: 0 })).toBe("");
  });

  it("for tests", () => {
    draw(<StateIcon state="failed" faded />);
    expect(nameOf("[role=img]")).toBe("failed, outdated");
  });

  it("for the cells of a notebook", () => {
    const notebook = new NotebookModel(monaco.Uri.file("/w/a.nb"), "test", { cells: [textCell(MARKUP, "# One"), textCell(CODE, "\n  print(1)\nprint(2)", "plaintext"), textCell(CODE)] });
    const [, code, empty] = notebook.cells.peek();
    const view = { notebook, selected: signal(new Set([code, empty])) } as never;
    notebook.setSummary(code!, { success: false });
    expect(spokenCell(view, notebook.cells.peek()[0]!)).toBe("Cell 1 of 3, Markdown, # One");
    expect(spokenCell(view, code!)).toBe("Cell 2 of 3, code, print(1), failed, selected");
    expect(spokenCell(view, empty!)).toBe("Cell 3 of 3, code, empty, selected");
    notebook.dispose();
  });

  it("for a tree, with how many there are", async () => {
    const model = new TreeModel<string>({ children: async (parent) => (parent ? [] : ["a.ts", "b.ts"]), idOf: (name) => name, stateOf: () => "leaf" });
    await model.load();
    draw(<Tree model={model} label="Files" row={({ value }) => ({ label: value, text: value, state: value === "b.ts" ? "Modified" : undefined, description: "src" })} onOpen={() => undefined} />);
    expect(namesOf("[role=treeitem]")).toEqual(["a.ts, src", "b.ts, Modified, src"]);
    expect([...root.querySelectorAll("[role=treeitem]")].map((row) => [row.getAttribute("aria-posinset"), row.getAttribute("aria-setsize")])).toEqual([["1", "2"], ["2", "2"]]);
  });
});

it("ties a tab to what it shows (ACC-3)", () => {
  draw(
    <>
      <button type="button" {...tabProps("settings", "one", true)} />
      <div {...tabContentProps("settings", "one")} />
    </>,
  );
  const [tab, content] = [root.querySelector("[role=tab]")!, root.querySelector("[role=tabpanel]")!];
  expect([tab.getAttribute("aria-controls"), tab.getAttribute("aria-selected")]).toEqual([content.id, "true"]);
  expect(content.getAttribute("aria-labelledby")).toBe(tab.id);
});
