// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// The Timeline view with a Git that has a small history, and an extension
// with an item in its menu.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "../extensions/host/testWindow.node";
import { makeExtension, writeFiles } from "../../extension-host/node/testFiles.node";
import { launchHost } from "../../extension-host/node/testHost.node";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import type { GitFileCommit } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { editors } from "../editor/editors";
import { startExplorer } from "../explorer/explorerContribution";
import { gitUri, NOTHING, readGitUri } from "../scm/gitTexts";
import { startScm } from "../scm/scmContribution";
import { scm, scheduleRefresh } from "../scm/scmService";
import { following, model, timeline } from "./timeline";
import { startTimeline } from "./timelineContribution";

const settled = { timeout: 20_000, interval: 20 };
const [FIRST, SECOND, THIRD, FOURTH] = ["1", "2", "3", "4"].map((n) => n.repeat(40)) as [string, string, string, string];
const commit = (hash: string, parent: string | null, message: string, more: Partial<GitFileCommit> = {}): GitFileCommit => ({ hash, parent, author: "Ada", authored: Date.now() - 7200_000, committed: Date.now() - 3600_000, message, path: "new.txt", before: "new.txt", deleted: false, ...more });
let history: GitFileCommit[] = [];
const texts: Record<string, string> = { [`${FIRST}:old.txt`]: "one\n", [`${SECOND}:new.txt`]: "one\n", [`${THIRD}:new.txt`]: "one\ntwo\n", ":new.txt": "staged\n", "HEAD:new.txt": "one\ntwo\n" };
let status = { head: { branch: "main", commit: THIRD, upstream: null, ahead: 0, behind: 0 }, files: [] as object[], ignored: [] };
const asked: { path: string; limit: number }[] = [];

let home: string;
let folder: string;
let opened: TestWindow;
const rows = () => model.rows().map(({ value }) => (value.kind === "commit" ? value.commit.message.split("\n")[0] : value.kind));
/** The texts of the comparison that is open. */
const compared = () => {
  const input = editors.activeEntry.value?.input;
  return input?.kind === "diff" ? [input.label, input.original.getValue(), (input.modifiedModel ?? input.modified.model).getValue()] : undefined;
};
const open = async (index: number) => {
  const { openItem } = await import("./timeline");
  await openItem(model.rows()[index]!.value, { preview: true });
};

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-timeline-")));
  folder = join(home, "work");
  await writeFiles(folder, { "new.txt": "one\ntwo\nthree\n", "other.txt": "x\n" });
  history = [commit(THIRD, SECOND, "Third"), commit(SECOND, FIRST, "Second\n\nIt has a new name.", { before: "old.txt" }), commit(FIRST, null, "First", { path: "old.txt", before: null })];
  const { path } = await makeExtension(join(home, "extensions"), "lens", {
    manifest: { activationEvents: ["*"], contributes: { commands: [{ command: "lens.show", title: "Show in Lens" }], menus: { "timeline/item/context": [{ command: "lens.show", group: "1_actions", when: "timelineItem =~ /git:file:commit\\b/" }] } } },
    files: { "extension.js": RUNNER },
  });
  Object.assign(world.handlers, {
    "plugin:window|is_focused": () => true,
    git_find: () => ({ path: "git", version: "2.50.0" }),
    git_root: () => folder,
    git_status: () => status,
    git_file_history: ({ args }: { args: { path: string; limit: number } }) => {
      asked.push({ path: args.path, limit: args.limit });
      return args.path === "new.txt" ? history.slice(0, args.limit) : [];
    },
    git_show: ({ args: { rev, path: file } }: { args: { rev: string; path: string } }) => {
      const text = texts[`${rev}:${file}`];
      if (text === undefined) throw new Error(`${file} is not in ${rev}`);
      return new TextEncoder().encode(text).buffer;
    },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], settings: { "timeline.pageSize": 2 }, launch: launchHost });
  startExplorer();
  startScm();
  startTimeline();
  await executeCommand("workbench.view.explorer");
  await vi.waitFor(() => opened.run("run", `vscode.commands.registerCommand("lens.show", (...args) => seen.push(args)); return 1`), settled);
  await vi.waitFor(() => expect(scm.repositories.value).toHaveLength(1), settled);
}, 60_000);
afterAll(async () => {
  await opened.dispose();
  await rm(home, { recursive: true, force: true });
});

describe("addresses of files in Git", () => {
  it("are those of VS Code's Git", async () => {
    const path = join(folder, "new.txt");
    const uri = gitUri(path, THIRD);
    expect([uri.scheme, uri.path, JSON.parse(uri.query)]).toEqual(["git", monaco.Uri.file(path).path, { path, ref: THIRD }]);
    expect(readGitUri(uri)).toEqual({ path, ref: THIRD });
    expect(readGitUri(uri.with({ query: "original-1" }))).toEqual({ path, ref: "HEAD" });
    const textAt = async (ref: string) => (await textFiles.openResource(gitUri(path, ref))).model.getValue();
    expect(await Promise.all([THIRD, "", "~", "HEAD", NOTHING].map(textAt))).toEqual(["one\ntwo\n", "staged\n", "staged\n", "one\ntwo\n", ""]);
    // Git must not take a name for one of its options.
    await expect(textAt("--output=x")).rejects.toThrow("names no commit");
    await expect(textFiles.openResource(gitUri("/elsewhere/a.txt", "HEAD"))).rejects.toThrow("in no repository");
  });
});

describe("the Timeline view", () => {
  it("reads only when it is on the screen, and then page by page", async () => {
    await editors.openFile(join(folder, "new.txt"), { preview: false });
    expect(asked).toEqual([]);
    await executeCommand("timeline.focus");
    await vi.waitFor(() => expect(rows()).toEqual(["Third", "Second", "more"]), settled);
    expect(asked.at(-1)).toEqual({ path: "new.txt", limit: 3 });
    await open(2);
    expect(rows()).toEqual(["Third", "Second", "First"]);
    expect(model.focused.value?.id).toBe(FIRST);
    const shown = [...opened.sideBar.querySelectorAll<HTMLElement>('[data-pane="timeline"] .tree-row')].map((row) => row.textContent);
    expect(shown[0]).toContain("Third");
    expect(shown[0]).toContain("Ada, 1 h ago");
  });

  it("shows what a commit changed, also with a new name", async () => {
    await open(0);
    expect(compared()).toEqual([`new.txt (3333333)`, "one\n", "one\ntwo\n"]);
    await open(1);
    expect(compared()).toEqual([`new.txt (2222222)`, "one\n", "one\n"]);
    await open(2);
    expect(compared()).toEqual([`old.txt (1111111, added)`, "", "one\n"]);
    // What it was called then is no other file.
    await new Promise((done) => setTimeout(done, 50));
    expect([timeline.value?.path, rows()]).toEqual([join(folder, "new.txt"), ["Third", "Second", "First"]]);
  });

  it("has its own items and those of extensions in its menu", async () => {
    await executeCommand("files.openTimeline", join(folder, "new.txt"));
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(1), settled);
    const row = [...opened.sideBar.querySelectorAll<HTMLElement>('[data-pane="timeline"] .tree-row')].find((one) => one.textContent!.includes("Third"))!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(world.menu.map(({ text }) => text)).toEqual(["Open Changes", "Compare with the File on Disk", "Open File at This Commit", "Show in Lens", "Copy Commit ID", "Copy Commit Message"]), settled);
    world.menu.find(({ text }) => text === "Compare with the File on Disk")!.choose();
    await vi.waitFor(() => expect(compared()).toEqual(["new.txt (3333333) ↔ new.txt", "one\ntwo\n", "one\ntwo\nthree\n"]), settled);
    world.menu.find(({ text }) => text === "Show in Lens")!.choose();
    await vi.waitFor(async () => expect(await opened.run("run", "return seen.map(([item, uri, source]) => [item.ref, item.previousRef, uri.fsPath, source])")).toEqual([[THIRD, SECOND, join(folder, "new.txt"), "git-history"]]), settled);
  });

  it("follows the repository and the editor, unless it is pinned", async () => {
    await editors.openFile(join(folder, "new.txt"), { preview: false });
    following.value = true;
    history = [commit(FOURTH, THIRD, "Fourth"), ...history];
    status = { ...status, head: { ...status.head, commit: FOURTH }, files: [{ path: "new.txt", xy: ".M", origPath: null, indexHash: "a" }] };
    scheduleRefresh(0);
    await vi.waitFor(() => expect(rows()).toEqual(["change", "Fourth", "Third", "Second", "First"]), settled);
    await executeCommand("timeline.toggleFollowActiveEditor");
    await editors.openFile(join(folder, "other.txt"), { preview: false });
    await new Promise((done) => setTimeout(done, 50));
    expect(timeline.value?.path).toBe(join(folder, "new.txt"));
    await executeCommand("timeline.toggleFollowActiveEditor");
    await vi.waitFor(() => expect(timeline.value).toMatchObject({ path: join(folder, "other.txt"), items: [] }), settled);
    expect(opened.sideBar.querySelector('[data-pane="timeline"]')!.textContent).toContain("No commit has changed this file yet.");
    await configuration.update("git.timeline.showUncommitted", false);
    await editors.openFile(join(folder, "new.txt"), { preview: false });
    await vi.waitFor(() => expect(rows()).toEqual(["Fourth", "Third", "more"]), settled);
  });
});
