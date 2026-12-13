// @vitest-environment happy-dom
// Copying, cutting and dropping files, also from and to other programs.
import { beforeEach, describe, expect, it, vi } from "vitest";

const system = vi.hoisted(() => ({ clipboard: [] as string[], dropped: [] as string[], done: [] as string[] }));
const folders: Record<string, string[]> = { "/w": ["a.txt", "b.txt", "in/"], "/w/in": [], "/else": ["c.txt", "a.txt"] };
vi.mock("../../platform/ipc", async (original) => ({
  ...(await original<object>()),
  listDir: async (path: string) => (folders[path] ?? []).map((name) => ({ name: name.replace("/", ""), kind: name.endsWith("/") ? "directory" : "file", isSymlink: false })),
  clipboardFiles: async () => system.clipboard,
  clipboardSetFiles: async (paths: string[]) => void (system.clipboard = [...paths]),
  droppedFiles: async () => system.dropped,
}));
vi.mock("../files/fileOperations", () => ({
  copyFile: async (from: string, to: string) => void system.done.push(`copy ${from} ${to}`),
  moveFile: async (from: string, to: string) => void system.done.push(`move ${from} ${to}`),
}));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
const { setOS } = await import("../../base/os");
setOS("macos");
const { startServices } = await import("../services");
startServices({});
const { explorer } = await import("./explorer");
const { canPlace, isNamed, pathsOfDrop } = await import("../ui/systemDrop");

const select = (...paths: string[]) => explorer.select(paths.map((path) => explorer.model!.find(path)!));
const pasteInto = async (folder: string) => {
  select(folder);
  await explorer.paste();
  return system.done.splice(0);
};

beforeEach(async () => {
  Object.assign(system, { clipboard: [], dropped: [], done: [] });
  explorer.clipboard.value = undefined;
  explorer.start([{ path: "/w", name: "w" }]);
  await explorer.model!.load(explorer.model!.root);
});

describe("the clipboard of the Explorer", () => {
  it("is the system's", async () => {
    select("/w/a.txt", "/w/b.txt");
    await explorer.setClipboard(false);
    expect(system.clipboard).toEqual(["/w/a.txt", "/w/b.txt"]);
    expect(await pasteInto("/w/in")).toEqual(["copy /w/a.txt /w/in/a.txt", "copy /w/b.txt /w/in/b.txt"]);
    // Copied files can be pasted again.
    expect(await pasteInto("/w/in")).toHaveLength(2);
  });

  it("copies what another program put there", async () => {
    system.clipboard = ["/else/c.txt"];
    expect(await pasteInto("/w/in")).toEqual(["copy /else/c.txt /w/in/c.txt"]);
  });

  it("moves what was cut, once", async () => {
    select("/w/a.txt");
    await explorer.setClipboard(true);
    expect(await pasteInto("/w/in")).toEqual(["move /w/a.txt /w/in/a.txt"]);
    expect(explorer.clipboard.value).toBeUndefined();
  });

  it("does not move files that were copied elsewhere after a cut", async () => {
    select("/w/a.txt");
    await explorer.setClipboard(true);
    system.clipboard = ["/else/a.txt"];
    expect(await pasteInto("/w/in")).toEqual(["copy /else/a.txt /w/in/a.txt"]);
    // The cut is over: the same file again is a copy.
    system.clipboard = ["/w/a.txt"];
    expect(await pasteInto("/w/in")).toEqual(["copy /w/a.txt /w/in/a.txt"]);
  });

  it("pastes nothing after other things were copied, and no folder into itself", async () => {
    select("/w/a.txt");
    await explorer.setClipboard(true);
    system.clipboard = [];
    expect(await pasteInto("/w/in")).toEqual([]);
    system.clipboard = ["/w/in"];
    expect(await pasteInto("/w/in")).toEqual([]);
  });
});

describe("files that are dropped from another program", () => {
  const drag = (...names: string[]) => ({ types: ["Files"], files: names.map((name) => ({ name })) }) as unknown as DataTransfer;

  it("are found by what the system says about the drag", async () => {
    system.dropped = ["/else/c.txt", "/else/prüf.txt", "/else/a:b"];
    expect(await pathsOfDrop(drag("c.txt", "prüf.txt", "a/b"))).toEqual(system.dropped);
    expect(isNamed("/else/c.txt", "C.txt")).toBe(false);
  });

  it("are not those of an earlier drag", async () => {
    system.dropped = ["/secret/plan.txt"];
    expect(await pathsOfDrop(drag("picture.png"))).toEqual([]);
    expect(await pathsOfDrop({ types: ["text/plain"], files: [] } as unknown as DataTransfer)).toEqual([]);
  });

  it("stay where they are on other systems, which do not say it", async () => {
    setOS("linux");
    system.dropped = ["/else/c.txt"];
    expect(canPlace(drag("c.txt"))).toBe(false);
    expect(await pathsOfDrop(drag("c.txt"))).toEqual([]);
    setOS("macos");
  });
});
