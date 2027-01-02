// @vitest-environment happy-dom
// Git's commands for files that they are given by their addresses, as menus,
// keys and extensions do: they act on those, whatever is in the editor.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  ran: [] as [command: string, root: string, paths: string[]][],
  asked: [] as string[],
  changed: { "/one": ["a.txt", "b.txt", "c.png"], "/two": ["d.txt"] } as Record<string, string[]>,
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string, args: { root: string; paths: string[] }) => {
    switch (command) {
      case "fs_read":
      case "git_show":
        return new TextEncoder().encode("text\n").buffer;
      case "fs_stat":
        return { kind: "file", size: 5, mtime: 1, readonly: false, symlink: false };
      case "git_status":
        return { head: { branch: "main", commit: "1", upstream: null, ahead: 0, behind: 0 }, files: host.changed[args.root]!.map((path) => ({ xy: ".M", path })), ignored: [] };
      case "git_stage":
        return void host.ran.push([command, args.root, args.paths]);
      case "git_remotes":
      case "recent_list":
        return [];
    }
  },
}));
vi.mock("@tauri-apps/plugin-dialog", async (original) => ({ ...(await original<object>()), message: async (text: string) => (host.asked.push(text), "Cancel") }));
// The bars in the gutter are compared in a worker.
vi.mock("./quickDiff", async (original) => ({ ...(await original<object>()), startQuickDiff: () => undefined }));
vi.mock("../../editor-core/fontProbe", () => ({ isFontAvailable: () => true, rendersDifferently: () => false }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, transformCallback: () => 0, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
const { setProduct } = await import("../product");
setOS("macos");
setProduct({ name: "Twominal Code", paths: { homeDir: "/home", userDir: "/user" }, target: null } as never);
const { startServices } = await import("../services");
const { monacoNotificationBridge, notificationList } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { configuration } = await import("../config/configuration");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings(configuration);
const { monaco, startMonaco } = await import("../../editor-core/monaco");
const { executeCommand } = await import("../commands");
const { editors, inputName } = await import("../editor/editors");
const { gitUri } = await import("./gitUris");
const { Repository } = await import("./repository");
const { scm } = await import("./scmService");
const { startScm } = await import("./scmContribution");
startMonaco(() => editors.activeCodeEditor() ?? null);

const at = (path: string) => monaco.Uri.file(path);
const active = () => inputName(editors.activeEntry.value!.input);

describe("a Git command that is given files (WB-9)", () => {
  beforeAll(async () => {
    startScm();
    await new Promise((done) => setTimeout(done, 30));
    const repositories = ["/one", "/two"].map((root) => new Repository("git", root));
    for (const repository of repositories) await repository.refresh();
    scm.repositories.value = repositories;
  });
  beforeEach(async () => {
    host.ran.length = host.asked.length = 0;
    notificationList.value = [];
    await editors.openFile("/one/a.txt");
  });

  it("opens the changes of that file, not of the one in the editor", async () => {
    await executeCommand("git.openChange", at("/one/b.txt"));
    expect(active()).toBe("b.txt (Working Tree)");
    await executeCommand("git.openChange", at("/one/c.png"));
    expect(active()).toBe("c.png (Working Tree)");
    // In another repository than the editor's, and as Git has it.
    await executeCommand("git.openChange", at("/two/d.txt"));
    expect(active()).toBe("d.txt (Working Tree)");
    await executeCommand("git.openChange", gitUri("/one/b.txt", "HEAD"));
    expect(active()).toBe("b.txt (Working Tree)");
  });

  it("stages each of them once, as the Explorer's menu gives the first one twice", async () => {
    await executeCommand("git.stage", at("/one/b.txt"), [at("/one/b.txt"), at("/one/c.png")]);
    expect(host.ran).toEqual([["git_stage", "/one", ["b.txt", "c.png"]]]);
  });

  it("asks about that file before it discards anything", async () => {
    await executeCommand("git.clean", at("/one/b.txt"));
    expect(host.asked).toEqual(["Are you sure you want to discard changes in 'b.txt'?"]);
  });

  it("takes no other file if that one has no changes", async () => {
    await executeCommand("git.openChange", at("/one/same.txt"));
    expect(active()).toBe("a.txt");
    expect(notificationList.value.map(({ message }) => message)).toEqual(["The file has no changes."]);
    for (const command of ["git.stage", "git.clean"]) await executeCommand(command, at("/one/same.txt"));
    expect([host.ran, host.asked]).toEqual([[], []]);
  });

  it("takes the file in the editor if it is given none", async () => {
    await executeCommand("git.stage");
    expect(host.ran).toEqual([["git_stage", "/one", ["a.txt"]]]);
  });
});
