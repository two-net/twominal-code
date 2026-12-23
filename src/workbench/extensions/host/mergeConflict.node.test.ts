// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// A file with conflicts, opened from the Source Control view: VS Code's own
// extension for them, as it is, with a real merge and the real extension
// host. `npm run resources` fetches it; without it there is nothing to check.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import { Reference } from "../../../extension-host/client/sharedTypes";
import { GIT } from "../../../extension-host/protocol/scm";
import { executeCommand } from "../../commands";
import { editors } from "../../editor/editors";
import { menuItems } from "../../menus";
import type { StatusType } from "../../scm/gitModel";
import { Repository } from "../../scm/repository";
import { openChange } from "../../scm/scmService";

const EXTENSION = join(process.cwd(), "src-tauri/resources/extensions/merge-conflict");
const settled = { timeout: 20_000, interval: 50 };
const BUTTONS = ["Accept Current Change", "Accept Incoming Change", "Accept Both Changes", "Compare Changes"];
let home: string;
let folder: string;
let opened: TestWindow;
let repository: Repository;

const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=Somebody", "-c", "user.email=somebody@example.org", ...args], { env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8", stdio: "pipe" });
/** Opens a change as a click on it does. */
const open = async (rel: string, group: "merge" | "workingTree", type: StatusType) => {
  await openChange(repository, { group, type, rel, root: folder });
  await vi.waitFor(() => expect(editors.activeCodeEditor()?.getModel()?.uri.fsPath).toBe(join(folder, rel)), settled);
};
const text = () => editors.activeCodeEditor()!.getModel()!.getValue();
const drawn = (editor = editors.activeCodeEditor()!) => {
  // Only what is in view is drawn, and without a layout that is one line.
  editor.layout({ width: 800, height: 600 });
  return [...editor.getContainerDomNode().querySelectorAll<HTMLElement>(".codelens-decoration a")];
};
/** The buttons that an editor draws, in their order. */
const buttons = (editor = editors.activeCodeEditor()!) => drawn(editor).map((one) => one.textContent);
/** What a click on one does. Without a layout, no click finds it. */
const press = async (label: string) => {
  const target = drawn().find((one) => one.textContent === label)!;
  const lenses = editors.activeCodeEditor()!.getContribution("css.editor.codeLens") as unknown as { _lenses: { getCommand(target: HTMLElement): monaco.languages.Command | undefined }[] };
  const command = lenses._lenses.map((lens) => lens.getCommand(target)).find(Boolean)!;
  await executeCommand(command.id, ...(command.arguments ?? []));
};
/** The lines with a background of their own, and which. */
const backgrounds = (editor = editors.activeCodeEditor()!) => {
  const css = [...document.head.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  const found = editor.getDecorationsInRange(editor.getModel()!.getFullModelRange())!.flatMap(({ range, options }) => {
    const color = options.className?.startsWith("ext-decoration") && new RegExp(`\\.${options.className} \\{[^}]*background-color: ([^;]+);`).exec(css)?.[1];
    return color ? [[range.startLineNumber, range.endLineNumber, color] as const] : [];
  });
  return found.sort(([a], [b]) => a - b);
};
/** The colours of VS Code for the side that is there, and for the one that comes in. */
const HIGHLIGHT = [
  [2, 2, "rgba(64, 200, 174, 0.5)"],
  [3, 3, "rgba(64, 200, 174, 0.2)"],
  [5, 5, "rgba(64, 166, 255, 0.2)"],
  [6, 6, "rgba(64, 166, 255, 0.5)"],
];

describe.skipIf(!existsSync(EXTENSION))("a file with conflicts (WB-9)", () => {
  beforeAll(async () => {
    home = await temporaryFolder("conflict");
    folder = join(home, "work");
    const names = ["a.txt", "b.txt", "c.txt"];
    const all = (line: string) => writeFiles(folder, Object.fromEntries(names.map((name) => [name, `first\n${line}\nlast\n`])));
    await all("base");
    git("init", "--quiet", "--initial-branch=trunk");
    git("add", ".");
    git("commit", "--quiet", "--message=Base");
    git("switch", "--quiet", "--create", "topic");
    await all("theirs");
    git("commit", "--quiet", "--all", "--message=Theirs");
    git("switch", "--quiet", "trunk");
    await all("ours");
    git("commit", "--quiet", "--all", "--message=Ours");
    expect(() => git("merge", "topic")).toThrow();
    expect(git("status", "--porcelain", ...names)).toBe(names.map((name) => `UU ${name}\n`).join(""));
    world.handlers.git_show = ({ args }: { args: { rev: string; path: string } }) => {
      try {
        return new TextEncoder().encode(git("cat-file", "blob", `${args.rev}:${args.path}`)).buffer;
      } catch {
        throw { code: "ENOENT", message: `${args.path} is not there` };
      }
    };
    opened = await startTestWindow({ home, folder, extensions: [await installedIn(EXTENSION, { kind: "builtin" })], launch: launchHost });
    repository = new Repository("git", folder);
  }, 60_000);
  afterAll(async () => {
    await opened.dispose();
    await removeFolder(home);
  });

  it("opens as the file, with both sides in colour and the buttons above", async () => {
    await open("a.txt", "merge", "BOTH_MODIFIED");
    expect(editors.activeEntry.value?.input.kind).toBe("text");
    await vi.waitFor(() => expect(backgrounds()).toEqual(HIGHLIGHT), settled);
    await vi.waitFor(() => expect(buttons()).toEqual(BUTTONS), settled);
  });

  it("shows one side beside the other", async () => {
    await press("Compare Changes");
    const input = await vi.waitFor(() => {
      const found = editors.activeEntry.value!.input;
      if (found.kind !== "diff") throw new Error(`Still shows ${found.kind}.`);
      return found;
    }, settled);
    expect([input.label, input.original.getValue(), input.modified.model.getValue()]).toEqual(["a.txt: Current Changes ↔ Incoming Changes", "first\nours\nlast\n", "first\ntheirs\nlast\n"]);
    await open("a.txt", "merge", "BOTH_MODIFIED");
    await vi.waitFor(() => expect(buttons()).toEqual(BUTTONS), settled);
  });

  it("is settled by a button", async () => {
    await press("Accept Incoming Change");
    await vi.waitFor(() => expect(text()).toBe("first\ntheirs\nlast\n"), settled);
    await vi.waitFor(() => expect([backgrounds(), buttons()]).toEqual([[], []]), settled);
  });

  it("is an ordinary comparison when Git knows of no conflict, whatever is in the text", async () => {
    git("add", "b.txt");
    git("reset", "--quiet", "b.txt");
    expect(git("status", "--porcelain", "b.txt")).toBe(" M b.txt\n");
    await open("b.txt", "workingTree", "MODIFIED");
    expect(editors.activeEntry.value?.input.kind).toBe("diff");
    const comparison = editors.activeCodeEditor()!;
    // The file itself beside it has them, so the extension has looked at both.
    const beside = editors.splitGroup(editors.activeGroup.value, "right", false);
    await editors.openFile(join(folder, "b.txt"), { group: beside });
    await vi.waitFor(() => expect(editors.activeCodeEditor()?.getModel()).toBe(comparison.getModel()), settled);
    const file = editors.activeCodeEditor()!;
    expect(file).not.toBe(comparison);
    await vi.waitFor(() => expect(backgrounds(file)).toEqual(HIGHLIGHT), settled);
    await vi.waitFor(() => expect(buttons(file)).toEqual(BUTTONS), settled);
    expect([backgrounds(comparison), buttons(comparison)]).toEqual([[], []]);
    const arrows = (isInDiffEditor: boolean) => menuItems("editor/title", { isInDiffEditor }).flatMap(({ command }) => (command?.startsWith("merge-conflict.") ? [command] : []));
    await vi.waitFor(() => expect(arrows(false)).toEqual(["merge-conflict.previous", "merge-conflict.next"]), settled);
    expect(arrows(true)).toEqual([]);
  });

  it("can be settled from the menu of the change", async () => {
    const items = menuItems("scm/resourceState/context", { scmProvider: "git", scmResourceGroup: "merge" });
    expect(items.map(({ label }) => label)).toEqual(["Accept All Current", "Accept All Incoming"]);
    expect(menuItems("scm/resourceState/context", { scmProvider: "git", scmResourceGroup: "workingTree" })).toEqual([]);
    await executeCommand(items[0]!.command!, new Reference(GIT.change, [folder, "merge", join(folder, "c.txt")]));
    await vi.waitFor(() => expect(textFiles.get(join(folder, "c.txt"))?.model.getValue()).toBe("first\nours\nlast\n"), settled);
  });
});
