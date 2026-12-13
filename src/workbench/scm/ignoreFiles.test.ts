// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => new Map<string, string>());
const explorer = vi.hoisted(() => ({ hidden: undefined as unknown as (path: string) => boolean, leaveOut: (hidden: (path: string) => boolean) => void (explorer.hidden = hidden), model: { refreshAll: vi.fn() } }));
const opened = vi.hoisted(() => vi.fn());
vi.mock("../explorer/explorer", () => ({ explorer }));
vi.mock("../editor/editors", () => ({ editors: { openFile: opened } }));
vi.mock("../../editor-core/textFiles", () => ({ textFiles: { get: () => undefined } }));
vi.mock("../../editor-core/workspaceEdit", () => ({ currentText: async (path: string) => files.get(path), replaceFileText: async (path: string, text: string) => void files.set(path, text) }));
vi.mock("../../platform/ipc", async (original) => ({
  ...(await original<object>()),
  stat: async (path: string) => (files.has(path) ? {} : Promise.reject(new Error("missing"))),
  readTextFile: async (path: string) => files.get(path) ?? null,
}));
const repository = (root: string) => ({ root, ignored: signal<string[]>([]), abs: (rel: string) => `${root}/${rel}`, rel: (path: string) => (path === root ? "" : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined) });
const [one, two] = [repository("/one"), repository("/two")];
vi.mock("./scmService", () => ({ scm: { repositories: signal([one, two]) }, repositoryFor: (path: string) => [one, two].find(({ rel }) => rel(path) !== undefined) }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

const { startServices } = await import("../services");
startServices({});
const { monaco } = await import("../../editor-core/monaco");
const { executeCommand } = await import("../commands");
const { configuration } = await import("../config/configuration");
const { notificationList } = await import("../notifications/notifications");
const { startIgnoreFiles } = await import("./ignoreFiles");
const focused = ["/one/draft.txt"];
startIgnoreFiles(() => focused);

beforeEach(() => {
  files.clear();
  opened.mockClear();
  notificationList.value = [];
  one.ignored.value = [];
});

describe("Add to .gitignore", () => {
  it("writes to the file of each repository and opens it", async () => {
    files.set("/one/.gitignore", "dist/");
    const uris = ["/one/a.log", "/one/src/b.log", "/two/c.log"].map((path) => monaco.Uri.file(path));
    // As the Explorer's menu calls it.
    await executeCommand("git.ignore", uris[0], uris);
    expect(Object.fromEntries(files)).toEqual({ "/one/.gitignore": "dist/\na.log\nsrc/b.log\n", "/two/.gitignore": "c.log\n" });
    expect(opened.mock.calls.map(([path]) => path)).toEqual(["/one/.gitignore", "/two/.gitignore"]);
  });

  it("takes the focused file, and changes nothing for one that is ignored or in no repository", async () => {
    await executeCommand("git.ignore");
    expect(files.get("/one/.gitignore")).toBe("draft.txt\n");
    one.ignored.value = ["logs/"];
    await executeCommand("git.ignore", monaco.Uri.file("/one/logs/a.log"));
    await executeCommand("git.ignore", monaco.Uri.file("/else/a.log"));
    await executeCommand("git.ignore", monaco.Uri.file("/one"));
    expect(files.get("/one/.gitignore")).toBe("draft.txt\n");
    // The last two say the same, which is shown once.
    expect(notificationList.value.map(({ message }) => message).sort()).toEqual(["Choose files that are in a Git repository.", "Git ignores 'logs/a.log' already."]);
  });
});

describe("explorer.excludeGitIgnore", () => {
  it("leaves out what Git ignores, and follows it", async () => {
    one.ignored.value = ["dist/", "a.log"];
    expect(explorer.hidden("/one/dist/x.js")).toBe(false);
    expect(explorer.model.refreshAll).not.toHaveBeenCalled();
    files.set("/settings.json", '{ "explorer.excludeGitIgnore": true }');
    await configuration.loadUser("/settings.json");
    expect(explorer.model.refreshAll).toHaveBeenCalledTimes(1);
    expect(["/one/dist", "/one/a.log", "/one/src", "/one", "/else/a.log"].map(explorer.hidden)).toEqual([true, true, false, false, false]);
    // Git says the same after each change to a file.
    one.ignored.value = ["dist/", "a.log"];
    expect(explorer.model.refreshAll).toHaveBeenCalledTimes(1);
    one.ignored.value = ["dist/"];
    expect(explorer.model.refreshAll).toHaveBeenCalledTimes(2);
    expect(explorer.hidden("/one/a.log")).toBe(false);
  });
});
