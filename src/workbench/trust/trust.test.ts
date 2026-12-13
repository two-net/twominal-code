import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ errorMessage: String, trustList: vi.fn(), trustChange: vi.fn(), onTrustChanged: vi.fn(async () => () => undefined), readTextFile: vi.fn(), writeTextFile: vi.fn() }));
const dialog = vi.hoisted(() => ({ message: vi.fn() }));
const memento = vi.hoisted(() => new Map<string, unknown>());
const notices = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("../../platform/ipc", () => ipc);
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("../session/session", () => ({ workspaceMemento: { get: (key: string) => memento.get(key), set: (key: string, value: unknown) => memento.set(key, value) } }));
vi.mock("../output/output", () => ({ mainLog: { error: vi.fn() } }));
vi.mock("../notifications/notifications", () => ({ notifications: notices }));
vi.mock("../product", () => ({ product: { name: "Twominal Code", paths: { homeDir: "/home/me" } } }));
vi.mock("../ui/paths", () => ({ tildify: (path: string) => path }));
vi.mock("../workspace", async () => {
  const { signal } = await import("@preact/signals");
  return { workspaceFolders: signal([]), workspaceFile: vi.fn(() => undefined), isUntitledWorkspace: vi.fn(() => false) };
});

import { configuration } from "../config/configuration";
import * as workspace from "../workspace";
import { askForTrust, forgetPaths, isFolderTrusted, parentToTrust, requestTrust, startTrust, trustedBy, trustedPaths, trustWorkspace, workspaceTrusted } from "./trust";

let disk: string[] = [];
ipc.trustList.mockImplementation(async () => [...disk]);
ipc.trustChange.mockImplementation(async (add: string[], remove: string[]) => void (disk = [...disk.filter((path) => !remove.includes(path)), ...add]));

const openFolders = (...paths: string[]) => ((workspace.workspaceFolders as { value: unknown }).value = paths.map((path, index) => ({ path, name: path, index })));
async function settings(text: string) {
  ipc.readTextFile.mockResolvedValue(text);
  await configuration.loadUser("/user/settings.json");
}

beforeEach(async () => {
  disk = [];
  memento.clear();
  dialog.message.mockReset();
  notices.warn.mockClear();
  vi.mocked(workspace.workspaceFile).mockReturnValue(undefined);
  vi.mocked(workspace.isUntitledWorkspace).mockReturnValue(false);
  openFolders("/home/me/src/app");
  await settings("{}");
  await startTrust();
});

describe("what is trusted (EXT-10)", () => {
  it("goes by folders, with all that is inside them", () => {
    const trusted = ["/a/b", "/c"];
    expect(trustedBy("/a/b", trusted)).toBe("/a/b");
    expect(trustedBy("/a/b/c/d", trusted)).toBe("/a/b");
    for (const other of ["/a", "/a/bc", "/d", "/c/../d", "/a/b/../x"]) expect(trustedBy(other, trusted), other).toBeUndefined();
  });

  it("needs every folder, and the workspace file", async () => {
    expect(workspaceTrusted.value).toBe(false);
    await trustWorkspace();
    expect(workspaceTrusted.value).toBe(true);
    vi.mocked(workspace.workspaceFile).mockReturnValue("/elsewhere/team.code-workspace");
    openFolders("/home/me/src/app", "/home/me/src/lib");
    expect(workspaceTrusted.value).toBe(false);
    await trustWorkspace();
    expect(disk).toContain("/elsewhere/team.code-workspace");
    expect(workspaceTrusted.value).toBe(true);
    await forgetPaths(["/elsewhere/team.code-workspace"]);
    expect(workspaceTrusted.value).toBe(false);
    // Our own file, of a workspace that was never saved.
    vi.mocked(workspace.isUntitledWorkspace).mockReturnValue(true);
    openFolders("/home/me/src/lib", "/home/me/src/app");
    expect(workspaceTrusted.value).toBe(true);
  });

  it("goes for folders outside the window as well, and for the repository around a trusted one", async () => {
    expect(isFolderTrusted("/home/me/src")).toBe(false);
    await trustWorkspace();
    expect(["/home/me/src/app/x", "/home/me/src", "/home/me/src/lib", "/tmp/x"].map(isFolderTrusted)).toEqual([true, true, false, false]);
    await settings('{ "security.workspace.trust.enabled": false }');
    expect(isFolderTrusted("/tmp/x")).toBe(true);
  });

  it("heeds the settings", async () => {
    await settings('{ "security.workspace.trust.enabled": false }');
    expect(workspaceTrusted.value).toBe(true);
    await settings('{ "security.workspace.trust.emptyWindow": false }');
    expect(workspaceTrusted.value).toBe(false);
    openFolders();
    expect(workspaceTrusted.value).toBe(false);
    await settings("{}");
    expect(workspaceTrusted.value).toBe(true);
  });

  it("is not for the workspace's own settings to say", async () => {
    ipc.readTextFile.mockResolvedValue('{ "security": { "workspace": { "trust": { "enabled": false } } }, "security.workspace.trust.enabled": false }');
    await configuration.loadWorkspace("/home/me/src/app/.vscode/settings.json");
    expect(workspaceTrusted.value).toBe(false);
    await configuration.loadWorkspace(undefined);
  });

  it("trusts nothing if the list cannot be read", async () => {
    trustedPaths.value = ["/home/me/src/app"];
    ipc.trustList.mockRejectedValueOnce(new Error("damaged"));
    await startTrust();
    expect(workspaceTrusted.value).toBe(false);
  });
});

describe("asking", () => {
  it("offers the folder around, but not the home folder or the disk", () => {
    expect(parentToTrust()).toBe("/home/me/src");
    for (const path of ["/home/me/app", "/app", "/home/me"]) {
      openFolders(path);
      expect(parentToTrust(), path).toBeUndefined();
    }
    openFolders("/x/y/a", "/x/y/b");
    expect(parentToTrust()).toBeUndefined();
  });

  it("asks once about a folder, unless the user wants it otherwise", async () => {
    dialog.message.mockResolvedValue("Restricted Mode");
    await askForTrust();
    await askForTrust();
    expect(dialog.message).toHaveBeenCalledTimes(1);
    expect(workspaceTrusted.value).toBe(false);
    await settings('{ "security.workspace.trust.startupPrompt": "always" }');
    dialog.message.mockResolvedValue("Trust All in “src”");
    await askForTrust();
    expect(disk).toEqual(["/home/me/src"]);
    expect(workspaceTrusted.value).toBe(true);
    await askForTrust();
    expect(dialog.message).toHaveBeenCalledTimes(2);
    disk = [];
    await startTrust();
    await settings('{ "security.workspace.trust.startupPrompt": "never" }');
    await askForTrust();
    expect(dialog.message).toHaveBeenCalledTimes(2);
  });

  it("asks before something of the workspace runs", async () => {
    dialog.message.mockResolvedValueOnce("Cancel");
    expect(await requestTrust("A task runs.")).toBe(false);
    expect(disk).toEqual([]);
    dialog.message.mockResolvedValueOnce("Trust and Continue");
    expect(await requestTrust("A task runs.")).toBe(true);
    expect(dialog.message.mock.lastCall![0]).toContain("A task runs.");
    expect(disk).toEqual(["/home/me/src/app"]);
    expect(await requestTrust("A task runs.")).toBe(true);
    expect(dialog.message).toHaveBeenCalledTimes(2);
  });

  it("does not say that it is trusted if that could not be kept", async () => {
    ipc.trustChange.mockRejectedValueOnce(new Error("disk full"));
    dialog.message.mockResolvedValueOnce("Trust and Continue");
    expect(await requestTrust("A task runs.")).toBe(false);
    expect(notices.error).toHaveBeenCalled();
  });
});
