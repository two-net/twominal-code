// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// VS Code's own extension for references, calls and types, as it is: it
// comes with the app, and others fill its view. `npm run resources` fetches
// it; without it there is nothing to check here.

import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { contextKeyService } from "../../services";
import { editors } from "../../editor/editors";
import { layout } from "../../layout/layout";
import { executeCommand } from "../../commands";

const EXTENSION = join(process.cwd(), "src-tauri/resources/extensions/references-view");
const CONTAINER = "workbench.view.extension.references-view";
let home: string;
let folder: string;
let opened: TestWindow;

const rows = () => [...opened.sideBar.querySelectorAll<HTMLElement>(".tree-row")].sort((a, b) => parseInt(a.style.top) - parseInt(b.style.top));
const texts = () => rows().map((row) => `${" ".repeat(Number(row.getAttribute("aria-level")) - 1)}${row.querySelector(".tree-label")!.textContent}`);
const shows = (...expected: string[]) => vi.waitFor(() => expect(texts()).toEqual(expected), { timeout: 10_000 });
const key = (name: string) => contextKeyService().getContextKeyValue(name);

/** Knows the functions of a file by their names: "function a() { b() }". */
const LANGUAGE = `
  const name = "letters";
  const item = (Type, document, text) => { const at = document.getText().indexOf("function " + text) + 9; const range = new vscode.Range(document.positionAt(at), document.positionAt(at + text.length)); return new Type(11, text, "detail", document.uri, range, range); };
  const inFile = (one) => vscode.workspace.openTextDocument(one.uri);
  const at = (document, position) => document.getText(document.getWordRangeAtPosition(position));
  vscode.languages.registerReferenceProvider("plaintext", { provideReferences: (document, position) => [...document.getText().matchAll(new RegExp("\\\\b" + at(document, position) + "\\\\b", "g"))].map((found) => new vscode.Location(document.uri, new vscode.Range(document.positionAt(found.index), document.positionAt(found.index + found[0].length)))) });
  vscode.languages.registerCallHierarchyProvider("plaintext", {
    prepareCallHierarchy: (document, position) => item(vscode.CallHierarchyItem, document, at(document, position)),
    provideCallHierarchyIncomingCalls: async (one) => { const document = await inFile(one); return [...document.getText().matchAll(new RegExp("function (\\\\w+)\\\\(\\\\) \\\\{[^}]*\\\\b" + one.name + "\\\\(", "g"))].map((found) => new vscode.CallHierarchyIncomingCall(item(vscode.CallHierarchyItem, document, found[1]), [one.range])); },
    provideCallHierarchyOutgoingCalls: async (one) => { const document = await inFile(one); const body = new RegExp("function " + one.name + "\\\\(\\\\) \\\\{([^}]*)").exec(document.getText())[1]; return [...body.matchAll(/(\\w+)\\(/g)].map((found) => new vscode.CallHierarchyOutgoingCall(item(vscode.CallHierarchyItem, document, found[1]), [one.range])); },
  });`;

describe.skipIf(!existsSync(EXTENSION))("the References view that comes with the app", () => {
  beforeAll(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "twominal-references-")));
    folder = join(home, "project");
    await writeFiles(folder, { "calls.txt": "function one() { two() }\nfunction two() { three() }\nfunction three() { }\nfunction four() { two() }\n" });
    const { path } = await makeExtension(join(home, "extensions"), "letters", { manifest: { activationEvents: ["*"] }, files: { "extension.js": RUNNER } });
    opened = await startTestWindow({ home, folder, extensions: [await installedIn(EXTENSION, { kind: "builtin" }), await installedIn(path)], launch: launchHost });
    await vi.waitFor(async () => expect(await opened.run("run", "return 1")).toBe(1), { timeout: 20_000, interval: 100 });
    await opened.run("run", LANGUAGE);
    await opened.run("run", `const document = await vscode.workspace.openTextDocument(args.path); const editor = await vscode.window.showTextDocument(document); const place = new vscode.Position(1, 10); editor.selection = new vscode.Selection(place, place);`, { path: join(folder, "calls.txt") });
    await vi.waitFor(() => expect(editors.activeCodeEditor()?.getPosition()).toMatchObject({ lineNumber: 2, column: 11 }));
  }, 40_000);
  afterAll(async () => {
    await opened.dispose();
    await rm(home, { recursive: true, force: true });
  });

  it("lists all references by file", async () => {
    await executeCommand("references-view.findReferences");
    await shows("calls.txt", " one() { two() }", " function two() { three() }", " four() { two() }");
    expect(layout.activeViewContainer.value).toBe(CONTAINER);
    expect(opened.sideBar.querySelector(".pane-message")!.textContent).toBe("3 results in 1 file");
    expect(rows()[1]!.querySelector("mark")!.textContent).toBe("two");
    // To the next one, as F4 does.
    await executeCommand("references-view.next");
    await vi.waitFor(() => expect(editors.activeCodeEditor()?.getSelection()).toMatchObject({ startLineNumber: 4 }));
    // Without one of them.
    rows()[1]!.querySelector<HTMLElement>(".tree-end button")!.click();
    await shows("calls.txt", " function two() { three() }", " four() { two() }");
  });

  it("shows who calls a function, and what it calls", async () => {
    expect(key("editorHasCallHierarchyProvider")).toBe(true);
    expect(key("editorHasTypeHierarchyProvider")).toBe(false);
    editors.activeCodeEditor()!.setPosition({ lineNumber: 3, column: 11 });
    await vi.waitFor(async () => expect(await opened.run("run", "return vscode.window.activeTextEditor.selection.active.line")).toBe(2));
    await executeCommand("references-view.showCallHierarchy");
    await shows("threedetail", " twodetail");
    rows()[1]!.querySelector<HTMLElement>(".explorer-twistie")!.click();
    await shows("threedetail", " twodetail", "  onedetail", "  fourdetail");
    await executeCommand("references-view.showOutgoingCalls");
    await vi.waitFor(() => expect(key("references-view.callHierarchyMode")).toBe("showOutgoing"));
  });
});
