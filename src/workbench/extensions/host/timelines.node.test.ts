// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Timelines of extensions, in the Timeline view.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { executeCommand } from "../../commands";
import { editors } from "../../editor/editors";
import { startExplorer } from "../../explorer/explorerContribution";
import { contextKeyService } from "../../services";
import { forWorkspace, model, sources, timeline } from "../../timeline/timeline";
import { startTimeline } from "../../timeline/timelineContribution";
import { openItem } from "../../timeline/TimelineView";
import { getOutputChannel } from "../../output/output";
import { LOG_CHANNEL } from "./log";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";

const settled = { timeout: 20_000, interval: 20 };
let home: string;
let folder: string;
let opened: TestWindow;
const pane = () => opened.sideBar.querySelector<HTMLElement>('[data-pane="timeline"]')!;
const rows = () => [...pane().querySelectorAll<HTMLElement>(".tree-row")];
const names = () => model.rows().map(({ value }) => (value.kind === "other" ? value.label : value.kind));
const menuOn = async (name: string) => {
  world.menu = [];
  rows().find((row) => row.textContent!.includes(name))!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(world.menu.length).toBeGreaterThan(0), settled);
  return world.menu;
};

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-timelines-")));
  folder = join(home, "work");
  await writeFiles(folder, { "a.txt": "a\n", "b.txt": "b\n", "sub/c.txt": "c\n" });
  // It starts when the view is seen, so the view has to be there before anybody has anything to show.
  const maker = await makeExtension(join(home, "extensions"), "maker", {
    manifest: { activationEvents: ["onView:timeline"], contributes: { commands: [{ command: "maker.own", title: "Mine" }], menus: { "timeline/item/context": [{ command: "maker.own", group: "1_actions", when: "timelineItem == saved" }] } } },
    files: { "extension.js": RUNNER },
  });
  const reader = await makeExtension(join(home, "extensions"), "reader", {
    manifest: {
      activationEvents: [],
      contributes: {
        commands: [{ command: "reader.show", title: "Read" }, { command: "reader.title", title: "Look", icon: "$(eye)" }],
        menus: { "timeline/item/context": [{ command: "reader.show", group: "1_actions", when: "timelineSource == saves && !listMultiSelection" }], "timeline/title": [{ command: "reader.title", group: "navigation" }] },
      },
    },
    files: { "extension.js": `const { commands } = require("vscode"); globalThis.got = []; exports.activate = () => ["show", "title"].forEach((id) => commands.registerCommand("reader." + id, (...args) => void globalThis.got.push([id, ...args])));` },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(maker.path), await installedIn(reader.path)], settings: { "timeline.pageSize": 2 }, launch: launchHost });
  startExplorer();
  startTimeline();
  await executeCommand("workbench.view.explorer");
  await editors.openFile(join(folder, "a.txt"), { preview: false });
}, 60_000);
afterAll(async () => {
  await opened.dispose();
  await rm(home, { recursive: true, force: true });
});

describe("timelines of extensions", () => {
  it("are read a page at a time when the view is seen", async () => {
    expect(contextKeyService().getContextKeyValue("timelineHasProvider")).toBe(true);
    await executeCommand("timeline.focus");
    await vi.waitFor(() => opened.run("run", `
      kept.asked = [];
      kept.changed = new vscode.EventEmitter();
      kept.items = [40, 30, 20, 10].map((time) => Object.assign(new vscode.TimelineItem("Saved " + time, time), { id: "s" + time, contextValue: "saved", description: "by Ada", command: { command: "maker.own", title: "", arguments: ["opened", time] } }));
      vscode.commands.registerCommand("maker.own", (...args) => { seen.push(args); });
      kept.provider = {
        onDidChangeTimeline: kept.changed.event,
        provideTimeline(uri, { cursor, limit, triggerKind }, token) {
          kept.asked.push([uri instanceof vscode.Uri, uri.path.split("/").at(-1), cursor, limit, triggerKind, token.isCancellationRequested]);
          if (uri.path.endsWith("b.txt")) return undefined;
          const from = Number(cursor ?? 0);
          return { items: kept.items.slice(from, from + limit), cursor: from + limit < kept.items.length ? String(from + limit) : undefined };
        },
      };
      kept.registration = vscode.workspace.registerTimelineProvider("saves", "Saves", "file", kept.provider);`), settled);
    await vi.waitFor(() => expect(names()).toEqual(["Saved 40", "Saved 30", "more"]), settled);
    await openItem(model.rows()[2]!.value, {});
    expect(names()).toEqual(["Saved 40", "Saved 30", "Saved 20", "Saved 10"]);
    expect(rows()[0]!.textContent).toContain("by Ada");
    expect(await opened.run("run", "return kept.asked")).toEqual([[true, "a.txt", undefined, 2, 2, false], [true, "a.txt", "2", 2, 2, false]]);
    await expect(opened.run("run", `vscode.workspace.registerTimelineProvider("saves", "Other", "*", kept.provider)`)).rejects.toThrow("already registered");
  });

  it("give commands the item, and other extensions a copy that cannot be changed", async () => {
    await openItem(model.rows()[1]!.value, {});
    await vi.waitFor(async () => expect(await opened.run("run", "return seen.splice(0)")).toEqual([["opened", 30]]), settled);
    const menu = await menuOn("Saved 30");
    expect(menu.map(({ text }) => text)).toEqual(["Open", "Mine", "Read"]);
    menu.find(({ text }) => text === "Mine")!.choose();
    menu.find(({ text }) => text === "Read")!.choose();
    await vi.waitFor(async () => expect(await opened.run("run", "return seen.map(([item, uri, source, all]) => [item === kept.items[1], uri.path.split('/').at(-1), source, all])")).toEqual([[true, "a.txt", "saves", undefined]]), settled);
    await vi.waitFor(async () =>
      expect(await opened.run("run", `return globalThis.got.map(([id, item]) => [id, item === kept.items[1], item instanceof vscode.TimelineItem, item.label, item.contextValue, item.command, Object.isFrozen(item)])`)).toEqual([["show", false, true, "Saved 30", "saved", undefined, true]]), settled);
  });

  it("can show a file as it was, and compare two of them", async () => {
    await opened.run("run", `
      const at = (file, time) => new vscode.TimelineItem(vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, file), time);
      kept.items = [at("b.txt", 9), Object.assign(at("sub/c.txt", 8), { label: "Named", iconPath: new vscode.ThemeIcon("save") }), new vscode.TimelineItem("None", 7)];
      kept.changed.fire([vscode.Uri.file("/elsewhere"), vscode.window.activeTextEditor.document.uri]);`);
    await vi.waitFor(() => expect(names()).toEqual(["b.txt", "Named", "None"]), settled);
    expect(model.rows().map(({ value }) => (value.kind === "other" ? [value.icon, !!value.alike] : []))).toEqual([[{ path: join(folder, "b.txt"), kind: "file" }, true], [{ codicon: "save", color: undefined }, false], ["circle-small", false]]);
    (await menuOn("b.txt")).find(({ text }) => text === "Select for Compare")!.choose();
    const second = await menuOn("Named");
    expect(second.map(({ text }) => text)).toEqual(["Read", "Compare with Selected", "Select for Compare"]);
    second.find(({ text }) => text === "Compare with Selected")!.choose();
    await vi.waitFor(() => expect(editors.activeEntry.value?.input).toMatchObject({ kind: "diff", label: "b.txt (b.txt) ↔ c.txt (Named)" }), settled);
    // Nothing is known about "None" that could be compared.
    expect((await menuOn("None")).map(({ text }) => text)).toEqual(["Read"]);
  });

  it("are asked again only where something has changed", async () => {
    await editors.openFile(join(folder, "a.txt"), { preview: false });
    await vi.waitFor(() => expect(timeline.value?.resource?.fsPath).toBe(join(folder, "a.txt")), settled);
    await opened.run("run", "await new Promise((done) => setTimeout(done, 50)); kept.asked = []; kept.changed.fire(vscode.Uri.file('/elsewhere'))");
    await executeCommand("timeline.refresh");
    await opened.run("run", "kept.changed.fire(undefined)");
    await vi.waitFor(async () => expect(((await opened.run("run", "return kept.asked")) as unknown[][]).map((one) => one[4])).toEqual([1, 2]), settled);
    // An error is for the log, and the view stays usable.
    await opened.run("run", "kept.provider.provideTimeline = () => { throw new Error('broken history'); }; kept.changed.fire(undefined)");
    await vi.waitFor(() => expect(pane().textContent).toContain("Nothing is known about the history of this file yet."), settled);
    await vi.waitFor(() => expect(getOutputChannel(LOG_CHANNEL).lines.value.join("\n")).toMatch(/\[test\.maker\] Cannot read the timeline "saves": Error: broken history/), settled);
  });

  it("can be about the whole workspace", async () => {
    expect(pane().querySelector('[aria-label="Timeline of the Workspace"]')).toBeNull();
    await opened.run("run", `
      kept.whole = new vscode.EventEmitter();
      kept.count = 1;
      kept.workspace = vscode.workspace.registerWorkspaceTimelineProvider("saves", "Saves", {
        onDidChangeWorkspaceTimeline: kept.whole.event,
        provideWorkspaceTimeline: (options) => ({ items: Array.from({ length: kept.count }, (_, i) => new vscode.TimelineItem("Build " + i, 100)) }),
      });`);
    await vi.waitFor(() => expect(sources.value).toHaveLength(2), settled);
    await executeCommand("timeline.showWorkspace");
    await vi.waitFor(() => expect(names()).toEqual(["Build 0"]), settled);
    expect(contextKeyService().getContextKeyValue("timelineForWorkspace")).toBe(true);
    // Several of the same time stay apart.
    await opened.run("run", "kept.count = 3; kept.whole.fire()");
    await vi.waitFor(() => expect(names()).toEqual(["Build 0", "Build 1", "Build 2"]), settled);
    await opened.run("run", "seen.length = 0; globalThis.got.length = 0");
    pane().querySelector<HTMLElement>('[title="Look"]')!.click();
    (await menuOn("Build 1")).find(({ text }) => text === "Read")!.choose();
    await vi.waitFor(async () => expect(await opened.run("run", "return globalThis.got.map(([id, first, uri, source]) => [id, first?.label, uri, source])")).toEqual([["title", undefined, undefined, undefined], ["show", "Build 1", undefined, "saves"]]), settled);
    // With its last source it goes away.
    await opened.run("run", "kept.workspace.dispose()");
    await vi.waitFor(() => expect([forWorkspace.value, timeline.value?.resource?.fsPath]).toEqual([false, join(folder, "a.txt")]), settled);
    await opened.run("run", "kept.registration.dispose()");
    await vi.waitFor(() => expect(sources.value).toEqual([]), settled);
  });
});
