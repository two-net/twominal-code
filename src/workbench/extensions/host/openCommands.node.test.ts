// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// VS Code's commands for opening things, as extensions call them (SRS EXT-6).

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { editors, inputFile, inputName, inputPath } from "../../editor/editors";

let home: string;
let folder: string;
let opened: TestWindow;
const path = (name: string) => join(folder, name);
/** Runs a command of the window from the extension. `uri(name)` is a file of the folder. */
const call = (command: string, args = "") => opened.run("run", `const uri = (n) => vscode.Uri.file(args.folder + "/" + n); return JSON.stringify((await vscode.commands.executeCommand(${JSON.stringify(command)}${args && `, ${args}`})) ?? null)`, { folder }).then((text) => JSON.parse(text as string) as unknown);
const shown = () => editors.groups.peek().map((group) => group.editors.peek().map(({ input }) => inputName(input)));
const active = () => editors.activeInput!;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-open-")));
  folder = join(home, "project");
  await writeFiles(folder, { "a.txt": "one\ntwo\nthree\n", "b.txt": "one\n2\nthree\n", "c.txt": "c\n" });
  const { path: runner } = await makeExtension(join(home, "extensions"), "runner", { manifest: { activationEvents: ["*"] }, files: { "extension.js": RUNNER } });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(runner)], launch: launchHost });
  await vi.waitFor(async () => expect(await call("vscode.getEditorLayout")).toBeTruthy(), { timeout: 20_000, interval: 100 });
}, 40_000);
afterAll(async () => {
  await opened.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  for (const group of editors.groups.peek()) {
    group.locked.value = false;
    await editors.close(group, [...group.editors.peek()], async () => true);
  }
});

describe("commands that open things", () => {
  it("open a file at a place, and in a column", async () => {
    await call("vscode.open", `uri("a.txt").with({ fragment: "L2,2" })`);
    expect(inputPath(active())).toBe(path("a.txt"));
    await vi.waitFor(() => expect(editors.activeCodeEditor()?.getPosition()).toMatchObject({ lineNumber: 2, column: 2 }));
    await call("vscode.open", `uri("b.txt"), { viewColumn: vscode.ViewColumn.Beside, preview: false, selection: new vscode.Range(2, 0, 2, 5) }`);
    expect(shown()).toEqual([["a.txt"], ["b.txt"]]);
    await vi.waitFor(() => expect(editors.activeCodeEditor()?.getSelection()).toMatchObject({ startLineNumber: 3, endColumn: 6 }));
    await expect(call("vscode.open", `uri("none.txt")`)).rejects.toThrow("none.txt");
    await expect(call("vscode.open")).rejects.toThrow("needs the address");
  });

  it("leave the outside to the browser", async () => {
    world.opened.length = 0;
    await call("vscode.open", `vscode.Uri.parse("https://example.org/a?b=c%20d")`);
    expect(world.opened).toEqual(["https://example.org/a?b=c%20d"]);
    expect(shown().flat()).toEqual([]);
  });

  it("compare two files", async () => {
    await call("vscode.diff", `uri("a.txt"), uri("b.txt"), "A and B"`);
    expect(active()).toMatchObject({ kind: "diff", label: "A and B" });
    expect(inputFile(active())!.path).toBe(path("b.txt"));
    // Again: the same tab.
    await call("vscode.diff", `uri("a.txt"), uri("b.txt")`);
    expect(shown().flat()).toEqual(["A and B"]);
    const { original } = active() as { original: { isDisposed(): boolean } } & ReturnType<typeof active>;
    const group = editors.activeGroup.peek();
    await editors.close(group, [...group.editors.peek()], async () => true);
    expect(original.isDisposed()).toBe(true);
    // A file with itself.
    await call("vscode.diff", `uri("a.txt"), uri("a.txt")`);
    expect(active()).toMatchObject({ kind: "diff", label: "a.txt ↔ a.txt" });
    await expect(call("vscode.diff", `uri("a.txt"), uri("none.txt")`)).rejects.toThrow("none.txt");
  });

  it("open with the text editor, and say that there is no other", async () => {
    await call("vscode.openWith", `uri("c.txt"), "default"`);
    expect(shown().flat()).toEqual(["c.txt"]);
    await expect(call("vscode.openWith", `uri("c.txt"), "some.editor"`)).rejects.toThrow("some.editor");
  });

  it("lay out the editor groups", async () => {
    await call("vscode.setEditorLayout", `{ orientation: 0, groups: [{ size: 0.7 }, { size: 0.3, groups: [{}, {}] }] }`);
    expect(await call("vscode.getEditorLayout")).toEqual({ orientation: 0, groups: [{ size: 0.7 }, { size: 0.3, groups: [{ size: 0.5 }, { size: 0.5 }] }] });
    await call("workbench.action.editorLayoutSingle");
    expect(await call("vscode.getEditorLayout")).toEqual({ orientation: 0, groups: [{}] });
  });

  it("pass over a locked group", async () => {
    await call("vscode.open", `uri("a.txt"), { preview: false }`);
    await call("workbench.action.lockEditorGroup");
    await call("vscode.open", `uri("b.txt"), { preview: false }`);
    expect(shown()).toEqual([["a.txt"], ["b.txt"]]);
    // What it has already is shown there.
    editors.focusGroup(editors.groups.peek()[0]!);
    await call("vscode.open", `uri("a.txt")`);
    expect(shown()).toEqual([["a.txt"], ["b.txt"]]);
    await call("workbench.action.unlockEditorGroup");
    await call("vscode.open", `uri("c.txt"), { preview: false }`);
    expect(shown()).toEqual([["a.txt", "c.txt"], ["b.txt"]]);
  });
});
