// @vitest-environment happy-dom
// Changed pictures in the real editor area: Source Control, the Graph and
// the Timeline show both versions side by side, as texts they would be binary.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  disk: {} as Record<string, string>,
  /** By revision and path, as Git names them. */
  git: {} as Record<string, string>,
  files: [] as object[],
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string, args: { path: string; rev: string }) => {
    // As in every picture, there is a zero in it: it is no text.
    const bytes = (text: string | undefined) => {
      if (text === undefined) throw { code: "ENOENT", message: `${args.path} is not there` };
      return new TextEncoder().encode(text && `\0${text}`).buffer;
    };
    switch (command) {
      case "fs_read":
        return bytes(host.disk[args.path]);
      case "fs_stat":
        return { kind: "file", size: bytes(host.disk[args.path]).byteLength, mtime: 1, readonly: false, symlink: false };
      case "git_show":
        return bytes(host.git[`${args.rev}:${args.path}`]);
      case "git_status":
        return { head: { branch: "main", commit: "1", upstream: null, ahead: 0, behind: 0 }, files: host.files, ignored: [] };
      case "git_remotes":
      case "recent_list":
        return [];
    }
  },
}));
vi.mock("../../editor-core/fontProbe", () => ({ isFontAvailable: () => true, rendersDifferently: () => false }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, transformCallback: () => 0, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
const { setProduct } = await import("../product");
setOS("macos");
setProduct({ paths: { homeDir: "/home", userDir: "/user" }, target: null } as never);
const { startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { configuration } = await import("../config/configuration");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings(configuration);
const { monaco, startMonaco } = await import("../../editor-core/monaco");
const { textFiles } = await import("../../editor-core/textFiles");
const { editors, inputName, inputPath } = await import("../editor/editors");
const { EditorArea } = await import("../editor/EditorArea");
const { openDiff } = await import("../editor/openCommands");
const { startGitTexts } = await import("./gitTexts");
const { gitUri, NOTHING } = await import("./gitUris");
const { Repository } = await import("./repository");
const { openChange, openFile, scm, startScmService } = await import("./scmService");
startMonaco(() => editors.activeCodeEditor() ?? null);

const ROOT = "/w";
const FILE = "/w/art/a.png";
const repository = new Repository("git", ROOT);
const area = document.body.appendChild(document.createElement("div"));
const made = new Map<string, Blob>();
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
/** What each side shows: the bytes of its picture, or what it says instead. */
const sides = () => Promise.all([...area.querySelectorAll(".image-diff-side")].map(async (side) => (side.querySelector("img") ? (await made.get(side.querySelector("img")!.src)!.text()).slice(1) : side.textContent)));
const active = () => editors.activeEntry.value!.input;
const open = async (group: "index" | "workingTree") => {
  await act(async () => void (await openChange(repository, repository.groups.peek()[group][0]!)));
  await settle();
};
const changed = async (xy: string, more: object = {}) => {
  host.files = [{ xy, path: "art/a.png", ...more }];
  await act(() => repository.refresh());
  await settle();
};

describe("a changed picture in Source Control (WB-9)", () => {
  beforeAll(async () => {
    let count = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => (made.set(`blob:${++count}`, blob as Blob), `blob:${count}`));
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void made.delete(url));
    startGitTexts();
    startScmService();
    await settle();
    scm.repositories.value = [repository];
    render(h(EditorArea, {}), area);
  });
  beforeEach(async () => {
    host.disk = { [FILE]: "on disk" };
    host.git = { "HEAD:art/a.png": "committed", ":art/a.png": "committed" };
    await act(async () => void (await editors.close(editors.activeGroup.peek(), editors.activeGroup.peek().editors.peek(), async () => true)));
  });

  it("is shown next to what it was", async () => {
    await changed(".M");
    await open("workingTree");
    expect(await sides()).toEqual(["committed", "on disk"]);
    expect([inputName(active()), inputPath(active())]).toEqual(["a.png (Working Tree)", FILE]);
    expect([...made.values()].map(({ type }) => type)).toEqual(["image/png", "image/png"]);
    expect([...area.querySelectorAll("img")].map((img) => img.alt)).toEqual(["a.png (Working Tree), before", "a.png (Working Tree), after"]);
  });

  it("follows the file and the index, and keeps a picture that is the same", async () => {
    await changed(".M");
    await open("workingTree");
    const before = area.querySelector("img")!.src;
    host.disk[FILE] = "drawn again";
    await act(() => textFiles.diskChanged([{ kind: "changed", path: FILE }]));
    await settle();
    expect(await sides()).toEqual(["committed", "drawn again"]);
    await changed(".M");
    expect(area.querySelector("img")!.src).toBe(before);
    host.git[":art/a.png"] = "staged";
    await changed("MM");
    expect(await sides()).toEqual(["staged", "drawn again"]);
    // What is not shown any more is let go of.
    expect(made.size).toBe(2);
  });

  it("compares the index with the last commit if it is staged, also under a new name", async () => {
    host.git = { "HEAD:art/old.png": "committed", ":art/a.png": "staged" };
    await changed("R.", { origPath: "art/old.png" });
    await open("index");
    expect(await sides()).toEqual(["committed", "staged"]);
    expect([inputName(active()), inputPath(active())]).toEqual(["old.png → a.png (Index)", FILE]);
  });

  it("says so if it was deleted", async () => {
    host.disk = {};
    await changed(".D");
    await open("workingTree");
    expect(await sides()).toEqual(["committed", "There is no picture any more."]);
  });

  it("says so if a version cannot be shown", async () => {
    await changed(".M");
    await open("workingTree");
    await act(() => void area.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(await sides()).toEqual(["This cannot be shown as a picture.", "on disk"]);
  });

  it("does not stand for the file, which opens in a tab of its own", async () => {
    await changed(".M");
    await open("workingTree");
    await act(() => openFile(repository, repository.groups.peek().workingTree[0]!));
    await settle();
    expect(active()).toMatchObject({ kind: "image", path: FILE });
    expect(area.querySelectorAll("img")).toHaveLength(1);
  });

  it("is shown for a commit, too, as the Graph and the Timeline open it", async () => {
    host.git["abc:art/a.png"] = "then";
    await act(() => openDiff(gitUri(FILE, NOTHING), gitUri(FILE, "abc"), "a.png (abc)"));
    await settle();
    expect(await sides()).toEqual(["There was no picture before.", "then"]);
    await act(() => openDiff(gitUri(FILE, "abc"), monaco.Uri.file(FILE)));
    await settle();
    expect(await sides()).toEqual(["then", "on disk"]);
    expect(inputName(active())).toBe("a.png ↔ a.png");
  });
});
