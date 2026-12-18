// Which repositories Source Control opens (WB-9): a workspace folder's own,
// and, as with VS Code's git.autoRepositoryDetection, those in its
// subfolders, so a folder of several clones shows each of them.

import { signal } from "@preact/signals";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  roots: {} as Record<string, string | null>,
  scans: [] as { folder: string; depth: number; ignored: string[] }[],
  inside: {} as Record<string, string[]>,
  onFiles: (_changes: { kind: string; path: string }[]) => {},
}));

vi.mock("../../platform/ipc", () => ({
  errorMessage: String,
  gitFind: async () => ({ path: "/usr/bin/git", version: "2.50.0" }),
  gitInit: async () => undefined,
  // As git does: a repository's root is its own.
  gitRoot: async (_git: string, path: string) => host.roots[path] ?? (Object.values(host.roots).includes(path) ? path : null),
  gitScan: async (_git: string, folder: string, depth: number, ignored: string[]) => {
    host.scans.push({ folder, depth, ignored });
    return host.inside[folder] ?? [];
  },
}));
vi.mock("../config/settingValue", () => ({ settingValue: (key: string, fallback: unknown) => host.settings[key] ?? fallback }));
vi.mock("../config/configuration", () => ({ configuration: { onDidChange: () => ({ dispose() {} }) } }));
vi.mock("../trust/trust", async () => ({ workspaceTrusted: (await import("@preact/signals")).signal(true) }));
vi.mock("../workspace", async () => ({
  workspaceFolders: (await import("@preact/signals")).signal([]),
  onDidFilesChange: (listener: typeof host.onFiles) => {
    host.onFiles = listener;
    return { dispose() {} };
  },
}));
vi.mock("./repository", () => ({
  Repository: class {
    constructor(
      readonly git: string,
      readonly root: string,
    ) {}
    refresh = async () => undefined;
    onDidRefresh = () => ({ dispose() {} });
    decorations = { value: {} };
  },
  logGitLine: () => undefined,
  showGitError: () => undefined,
}));
vi.mock("../../editor-core/monaco", () => ({ monaco: {} }));
vi.mock("../../editor-core/textFiles", () => ({ textFiles: {} }));
vi.mock("../../editor-core/languages", () => ({ languageFor: () => undefined }));
vi.mock("../editor/editors", async () => ({ editors: { activeEntry: (await import("@preact/signals")).signal(undefined) }, inputPath: (input: { path: string }) => input.path }));
vi.mock("../decorations/decorations", () => ({ decorationsChanged: () => undefined, registerDecorationProvider: () => undefined }));
vi.mock("../output/output", () => ({ mainLog: { warn: () => undefined } }));
vi.mock("../quickinput/quickinput", () => ({ quickInput: {} }));
vi.mock("../ui/paths", () => ({ tildify: String }));
vi.mock("./sources", () => ({ activeSource: signal(undefined), sourceFor: () => undefined, sources: signal([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onFocusChanged: async () => () => undefined }) }));

const { openRepositories, scm, startScmService } = await import("./scmService");
const { workspaceFolders } = await import("../workspace");
const { editors } = await import("../editor/editors");

const roots = () => scm.repositories.value.map((r) => r.root);
const folder = (path: string) => ({ path, name: path.split("/").pop()!, index: 0 }) as never;

describe("the repositories of a workspace", () => {
  beforeEach(() => {
    host.settings = {};
    host.roots = {};
    host.scans = [];
    host.inside = {};
    workspaceFolders.value = [folder("/repos/bafs-iris")];
  });

  it("opens those in the subfolders of a folder that is none itself, one level down", async () => {
    host.inside["/repos/bafs-iris"] = ["/repos/bafs-iris/backend", "/repos/bafs-iris/frontend", "/repos/bafs-iris/jobboard"];
    await openRepositories();
    expect(host.scans).toEqual([{ folder: "/repos/bafs-iris", depth: 1, ignored: ["node_modules"] }]);
    expect(roots()).toEqual(["/repos/bafs-iris/backend", "/repos/bafs-iris/frontend", "/repos/bafs-iris/jobboard"]);
    expect(scm.state.value).toBe("ready");
  });

  it("puts the folder's own repository first, and opens each one once", async () => {
    host.roots["/repos/bafs-iris"] = "/repos/bafs-iris";
    host.inside["/repos/bafs-iris"] = ["/repos/bafs-iris/vendor/lib", "/repos/bafs-iris"];
    await openRepositories();
    expect(roots()).toEqual(["/repos/bafs-iris", "/repos/bafs-iris/vendor/lib"]);
  });

  it("follows git.repositoryScanMaxDepth and git.repositoryScanIgnoredFolders", async () => {
    host.settings["git.repositoryScanMaxDepth"] = -1;
    host.settings["git.repositoryScanIgnoredFolders"] = ["vendor", 3];
    await openRepositories();
    expect(host.scans).toEqual([{ folder: "/repos/bafs-iris", depth: -1, ignored: ["vendor"] }]);
  });

  it("does not scan when git.autoRepositoryDetection leaves subfolders out", async () => {
    host.inside["/repos/bafs-iris"] = ["/repos/bafs-iris/backend"];
    for (const value of [false, "openEditors"]) {
      host.settings["git.autoRepositoryDetection"] = value;
      await openRepositories();
      expect(host.scans).toEqual([]);
      expect(roots()).toEqual([]);
      expect(scm.state.value).toBe("noRepo");
    }
    host.settings["git.autoRepositoryDetection"] = "subFolders";
    await openRepositories();
    expect(roots()).toEqual(["/repos/bafs-iris/backend"]);
  });
});

describe("repositories that come later, as in VS Code", () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeAll(async () => {
    host.settings = {};
    host.roots = {};
    host.inside = { "/repos/bafs-iris": ["/repos/bafs-iris/backend"] };
    workspaceFolders.value = [folder("/repos/bafs-iris")];
    startScmService();
    await wait(0);
  });

  it("opens one cloned into the folder once its .git settles", async () => {
    expect(roots()).toEqual(["/repos/bafs-iris/backend"]);
    host.roots["/repos/bafs-iris/admin"] = "/repos/bafs-iris/admin";
    host.onFiles([{ kind: "added", path: "/repos/bafs-iris/admin/.git/HEAD" }]);
    host.onFiles([{ kind: "added", path: "/repos/bafs-iris/admin/.git/config" }]);
    // Changes inside a repository that is open, and .gitignore files, are not new ones.
    host.onFiles([{ kind: "changed", path: "/repos/bafs-iris/backend/.git/index" }, { kind: "changed", path: "/repos/bafs-iris/.gitignore" }]);
    expect(roots()).toEqual(["/repos/bafs-iris/backend"]);
    await wait(600);
    expect(roots()).toEqual(["/repos/bafs-iris/backend", "/repos/bafs-iris/admin"]);
  });

  it("opens the one around a file opened deeper down than the scan goes, and keeps it", async () => {
    host.roots["/repos/bafs-iris/group/deep/src"] = "/repos/bafs-iris/group/deep";
    (editors.activeEntry as { value: unknown }).value = { input: { path: "/repos/bafs-iris/group/deep/src/a.ts" } };
    await wait(0);
    expect(roots()).toContain("/repos/bafs-iris/group/deep");
    // A file outside the workspace does not open its repository.
    host.roots["/elsewhere"] = "/elsewhere";
    (editors.activeEntry as { value: unknown }).value = { input: { path: "/elsewhere/b.ts" } };
    await wait(0);
    expect(roots()).not.toContain("/elsewhere");
    await openRepositories();
    expect(roots()).toEqual(["/repos/bafs-iris/backend", "/repos/bafs-iris/admin", "/repos/bafs-iris/group/deep"]);
  });
});
