// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Source control of extensions (SRS EXT-6) with the real extension host,
// beside a Git that is made up.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { executeCommand } from "../../commands";
import { contextKeyService } from "../../services";
import { editors, inputName } from "../../editor/editors";
import { statusbarItems } from "../../statusbar/statusbar";
import { viewContainers } from "../../views/views";

let home: string;
let folder: string;
let opened: TestWindow;
const path = (name: string) => join(folder, name);
const ext = async <T = unknown>(body: string): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, home })) as string) as T;
const settled = { timeout: 20_000, interval: 20 };

const view = () => opened.sideBar.querySelector<HTMLElement>(".scm-view")!;
const texts = (selector: string, root: ParentNode = view()) => [...root.querySelectorAll(selector)].map((el) => el.textContent);
const row = (text: string) => [...view().querySelectorAll<HTMLElement>(".scm-row")].find((el) => el.textContent!.includes(text))!;
const button = (root: ParentNode, title: string) => root.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;

/** The items of the menu that opens. */
const menuAfter = async (what: () => void) => {
  world.menu = [];
  what();
  await vi.waitFor(() => expect(world.menu).not.toEqual([]), settled);
  return world.menu.map(({ text }) => text);
};
const menuOf = (element: HTMLElement) => menuAfter(() => element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));

const PROGRAM = `${RUNNER}
  const first = exports.activate;
  exports.activate = (context) => {
    first(context);
    for (const name of ["title", "group", "change", "commit", "branch", "source"]) vscode.commands.registerCommand("toy." + name, (...args) => seen.push([name, ...args.map((arg) => arg === kept.svn ? "svn" : arg === kept.work ? "work" : arg === kept.state ? "state" : arg?.resourceUri?.fsPath ?? arg?.rootUri?.fsPath ?? arg?.id ?? arg)]));
  };`;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-scm-")));
  folder = join(home, "work");
  await writeFiles(folder, { "a.txt": "one\ntwo\nthree\n", "sub/b.txt": "b\n" });
  const item = (command: string, group: string, when = "scmProvider == toy") => ({ command: `toy.${command}`, group, when });
  const { path: toys } = await makeExtension(join(home, "extensions"), "toys", {
    manifest: {
      activationEvents: ["*"],
      contributes: {
        commands: ["title", "group", "change", "commit", "branch", "source"].map((name) => ({ command: `toy.${name}`, title: `Toy ${name}`, icon: "$(beaker)" })),
        menus: {
          "scm/title": [item("title", "navigation"), item("branch", "1_more", "scmProvider")],
          "scm/sourceControl": [item("source", "a", "scmProvider")],
          "scm/resourceGroup/context": [item("group", "inline", "scmResourceGroupState == open"), item("group", "a", "scmResourceGroup")],
          "scm/resourceState/context": [item("change", "inline", "scmResourceState == edited"), item("change", "a", "scmResourceGroup")],
        },
      },
    },
    files: { "extension.js": PROGRAM },
  });
  Object.assign(world.handlers, {
    git_find: () => null,
    "plugin:window|is_focused": () => true,
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(toys)], launch: launchHost });
  (await import("../../scm/scmContribution")).startScm();
  await executeCommand("workbench.view.scm");
  await vi.waitFor(() => ext(""), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});

describe("source control of an extension", () => {
  it("is in the view, with its message and its groups", async () => {
    await ext(`
      const { scm, Uri, ThemeIcon } = vscode;
      const uri = (name) => Uri.file(args.folder + "/" + name);
      const svn = (kept.svn = scm.createSourceControl("toy", "Toy", Uri.file(args.folder)));
      svn.inputBox.placeholder = "Message ({0})";
      svn.inputBox.value = "from the extension";
      svn.acceptInputCommand = { command: "toy.commit", title: "$(check) Keep", tooltip: "Keeps it", arguments: [svn] };
      svn.statusBarCommands = [{ command: "toy.branch", title: "$(git-branch) trunk", tooltip: "Where it is", arguments: ["trunk"] }];
      kept.work = svn.createResourceGroup("work", "Work");
      kept.work.contextValue = "open";
      const none = svn.createResourceGroup("none", "Nothing"); none.hideWhenEmpty = true;
      svn.createResourceGroup("empty", "Empty");
      kept.state = { resourceUri: uri("a.txt"), contextValue: "edited", decorations: { tooltip: "Edited", strikeThrough: true, dark: { iconPath: new ThemeIcon("edit") }, light: { iconPath: new ThemeIcon("edit") } }, command: { command: "toy.change", title: "", arguments: ["opened", 1] } };
      kept.work.resourceStates = [kept.state, { resourceUri: uri("sub/b.txt"), decorations: { faded: true } }];`);
    await vi.waitFor(() => expect(texts(".scm-group-title")).toEqual(["Work", "Empty"]), settled);
    await vi.waitFor(() => expect(texts(".scm-name")).toEqual(["a.txt", "b.txt"]), settled);
    const [a, b] = [row("a.txt"), row("b.txt")];
    expect(a.title).toBe(`${path("a.txt")} • Edited`);
    expect(a.querySelector(".scm-name")!.className).toContain("deleted");
    expect(a.querySelector(".scm-letter")!.className).toContain("codicon-edit");
    expect(b.className).toContain("faded");
    expect(texts(".scm-folder", b)).toEqual(["sub"]);
    const input = view().querySelector<HTMLTextAreaElement>(".scm-message")!;
    expect(input.value).toBe("from the extension");
    expect(input.placeholder).toMatch(/^Message \(.+\)$/);
    expect(viewContainers.value.find(({ id }) => id === "workbench.view.scm")!.badge!()).toBe(2);
    expect(contextKeyService().getContextKeyValue("scmProvider")).toBe("toy");
  });

  it("gets what the user does", async () => {
    const input = view().querySelector<HTMLTextAreaElement>(".scm-message")!;
    input.value = "typed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(async () => expect(await ext("return [kept.svn.inputBox.value, vscode.scm.inputBox === kept.svn.inputBox]")).toEqual(["typed", true]), settled);
    view().querySelector<HTMLButtonElement>(".scm-commit")!.click();
    input.focus();
    await executeCommand("scm.acceptInput");
    const status = statusbarItems.value.find(({ id }) => id === "status.scm.0")!;
    expect(status).toMatchObject({ text: "$(git-branch) trunk", tooltip: "Where it is" });
    await executeCommand(status.command!, ...status.args!);
    row("a.txt").click();
    button(row("Work"), "Toy group").click();
    button(row("a.txt"), "Toy change").click();
    await vi.waitFor(async () => expect(await ext("return seen")).toHaveLength(6), settled);
    expect(await ext("return seen.splice(0)")).toEqual([["commit", "svn"], ["commit", "svn"], ["branch", "trunk"], ["change", "opened", 1], ["group", "work"], ["change", "state"]]);

    expect(await menuOf(row("b.txt"))).toEqual(["Toy change"]);
    // It says nothing about what opens it, so the file is opened.
    row("b.txt").click();
    await vi.waitFor(() => expect(editors.activeInput && inputName(editors.activeInput)).toBe("b.txt"), settled);
  });

  it("changes as the extension says", async () => {
    await ext("kept.svn.inputBox.value = ''; kept.svn.inputBox.enabled = false; kept.svn.count = 7; kept.work.label = 'Work now'; kept.work.resourceStates = [{ resourceUri: vscode.Uri.file(args.folder + '/c.txt') }]");
    await vi.waitFor(() => expect(texts(".scm-name")).toEqual(["c.txt"]), settled);
    expect(texts(".scm-group-title")).toEqual(["Work now", "Empty"]);
    const input = view().querySelector<HTMLTextAreaElement>(".scm-message")!;
    expect([input.value, input.disabled]).toEqual(["", true]);
    expect(viewContainers.value.find(({ id }) => id === "workbench.view.scm")!.badge!()).toBe(7);
  });

  it("knows what a file was before, for the bars beside its lines", async () => {
    await ext(`
      kept.before = "one\\nthree\\n";
      kept.changed = new vscode.EventEmitter();
      vscode.workspace.registerTextDocumentContentProvider("toy-before", { onDidChange: kept.changed.event, provideTextDocumentContent: () => kept.before });
      kept.svn.quickDiffProvider = { provideOriginalResource: (uri) => { seen.push(uri.fsPath); return uri.path.endsWith("a.txt") ? uri.with({ scheme: "toy-before" }) : undefined; } };`);
    await editors.openFile(path("a.txt"));
    const { adjacentChange } = await import("../../scm/quickDiff");
    const model = await vi.waitFor(() => {
      const found = editors.activeCodeEditor()?.getModel();
      expect(found?.uri.fsPath).toBe(path("a.txt"));
      return found!;
    }, settled);
    await vi.waitFor(() => expect(adjacentChange(model as never, 1, true)).toBe(2), settled);
    expect(await ext("return seen.splice(0)")).toContain(path("a.txt"));
    await ext("kept.before = 'one\\ntwo\\n'; kept.changed.fire(vscode.Uri.file(args.folder + '/a.txt').with({ scheme: 'toy-before' }))");
    await vi.waitFor(() => expect(adjacentChange(model as never, 1, true)).toBe(3), settled);
    await ext("kept.svn.quickDiffProvider = undefined; seen.length = 0");
    await vi.waitFor(() => expect(adjacentChange(model as never, 1, true)).toBeUndefined(), settled);
  });

  it("has a section of its own beside others, and goes", async () => {
    await ext("kept.other = vscode.scm.createSourceControl('other', 'Other'); kept.other.inputBox.visible = false;");
    await vi.waitFor(() => expect(texts(".scm-repository-header .scm-group-title")).toEqual(["work", "Other"]), settled);
    expect(view().querySelectorAll(".scm-message")).toHaveLength(1);
    expect(await menuAfter(() => button(row("Other"), "More Actions...").click())).toEqual(["Toy branch"]);
    expect(await menuOf(row("Other"))).toEqual(["Toy source"]);
    await ext("kept.svn.dispose(); kept.other.dispose(); kept.other.count = 3;");
    await vi.waitFor(() => expect(view().className).toContain("scm-empty"), settled);
    expect(statusbarItems.value.some(({ id }) => id.startsWith("status.scm."))).toBe(false);
  });
});

describe("the app's own Git", () => {
  it("is given to commands of extensions as they know it", async () => {
    const { Repository } = await import("../../scm/repository");
    const { scm } = await import("../../scm/scmService");
    const repository = new Repository("git", folder);
    repository.groups.value = { merge: [], index: [], untracked: [], workingTree: [{ group: "workingTree", rel: "a.txt", type: "MODIFIED" }] as never };
    scm.repositories.value = [repository];
    scm.repository.value = repository;
    scm.state.value = "ready";
    await vi.waitFor(() => expect(texts(".scm-name")).toEqual(["a.txt"]), settled);
    const use = async (text: string) => {
      await menuOf(row(text));
      const before = await ext<number>("return seen.length");
      world.menu.find((item) => item.text.startsWith("Toy"))!.choose();
      await vi.waitFor(async () => expect(await ext("return seen.length")).toBe(before + 1), settled);
    };
    await use("a.txt");
    await use("Changes");
    expect(await ext("return seen.splice(0)")).toEqual([["change", path("a.txt")], ["group", "workingTree"]]);
    // An extension has the same repository: its objects are the ones.
    await ext(`
      kept.svn = vscode.scm.createSourceControl("git", "Git", vscode.Uri.file(args.folder));
      kept.work = kept.svn.createResourceGroup("workingTree", "Changes");
      kept.state = { resourceUri: vscode.Uri.file(args.folder + "/a.txt") };
      kept.work.resourceStates = [kept.state];`);
    await vi.waitFor(() => expect(view().querySelectorAll(".scm-repository-header")).toHaveLength(2), settled);
    await use("a.txt");
    await use("Changes");
    expect(await ext("return seen.splice(0)")).toEqual([["change", "state"], ["group", "work"]]);
  });
});

describe("several changes", () => {
  it("are shown in one editor", async () => {
    await ext(`
      const uri = (name) => vscode.Uri.file(args.folder + "/" + name);
      await vscode.commands.executeCommand("vscode.changes", "All of it", [[uri("a.txt"), uri("sub/b.txt"), uri("a.txt")], [uri("new.txt"), undefined, uri("sub/b.txt")], [uri("gone.txt"), uri("a.txt"), undefined], [uri("x"), uri("none"), uri("none")]]);`);
    expect(inputName(editors.activeInput!)).toBe("All of it");
    const page = () => document.querySelector<HTMLElement>(".changes-page")!;
    await vi.waitFor(() => expect(page().querySelectorAll(".changes-file-body .monaco-diff-editor")).toHaveLength(3), settled);
    expect(texts(".changes-file-header", page())).toEqual(["a.txt", "new.txtAdded", "gone.txtDeleted", "x"]);
    expect(texts(".changes-file-error", page())[0]).toContain("none is not there");
    button(page(), "Collapse All").click();
    await vi.waitFor(() => expect(page().querySelectorAll(".changes-file-body")).toHaveLength(0), settled);
    button(page(), "Expand All").click();
    button(page().querySelector(".changes-file")!, "Open File").click();
    await vi.waitFor(() => expect(inputName(editors.activeInput!)).toBe("a.txt"), settled);
  });
});
