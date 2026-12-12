// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The disk: bytes by path. */
const disk = new Map<string, { bytes: Uint8Array; mtime: number }>();
const trash: string[] = [];
let clock = 1;
const missing = () => Object.assign(new Error("no such file"), { code: "ENOENT" });
const put = (path: string, text: string | Uint8Array) => void disk.set(path, { bytes: typeof text === "string" ? new TextEncoder().encode(text) : text, mtime: ++clock });
const onDisk = (path: string) => (disk.has(path) ? new TextDecoder().decode(disk.get(path)!.bytes) : null);

vi.mock("../platform/ipc", async (original) => {
  const info = (path: string) => {
    const file = disk.get(path);
    if (!file) throw missing();
    return { kind: "file", size: file.bytes.length, mtime: file.mtime, readonly: false, symlink: false };
  };
  return {
    ...(await original<object>()),
    stat: async (path: string) => info(path),
    readFile: async (path: string) => (info(path), disk.get(path)!.bytes),
    writeFile: async (path: string, bytes: Uint8Array) => (put(path, bytes), info(path)),
    writeTextFile: async (path: string, text: string) => put(path, text),
    deletePath: async (path: string, useTrash: boolean) => {
      if (!disk.delete(path)) throw missing();
      if (useTrash) trash.push(path);
    },
  };
});

const { setEditorSettings } = await import("./settings");
setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });
const { textFiles } = await import("./textFiles");
const { COMPARED_SIZE_LIMIT, NotComparableError, presentText, rereadText, setFileText } = await import("./workspaceEdit");

let next = 0;
let path = "";
beforeEach(() => {
  path = `/work/file${++next}.txt`;
});

describe("reading what is on disk", () => {
  it("gives the text and its line ends, or null for no file", async () => {
    expect(await rereadText(path)).toBeNull();
    put(path, "one\r\ntwo\r\n");
    expect(await rereadText(path)).toEqual({ text: "one\ntwo\n", crlf: true });
    put(path, "");
    expect(await rereadText(path)).toEqual({ text: "", crlf: false });
  });

  it("refuses what cannot be compared", async () => {
    put(path, new Uint8Array([1, 0, 2, 0, 0, 0, 3]));
    await expect(rereadText(path)).rejects.toThrow(NotComparableError);
    put(path, "x".repeat(COMPARED_SIZE_LIMIT + 1));
    await expect(rereadText(path)).rejects.toThrow(NotComparableError);
  });

  it("brings an open editor up to date, but not over unsaved changes", async () => {
    put(path, "one\n");
    const file = await textFiles.open(path);
    put(path, "two\n");
    expect((await rereadText(path))?.text).toBe("two\n");
    expect(file.model.getValue()).toBe("two\n");
    file.model.setValue("unsaved\n");
    put(path, "three\n");
    expect((await rereadText(path))?.text).toBe("three\n");
    expect(file.model.getValue()).toBe("unsaved\n");
  });
});

describe("giving a file a text", () => {
  it("changes an open file as one edit that can be undone", async () => {
    put(path, "one\ntwo\n");
    const file = await textFiles.open(path);
    await setFileText(path, "one\n2\n");
    expect([onDisk(path), file.model.getValue(), file.dirty.value]).toEqual(["one\n2\n", "one\n2\n", false]);
    await file.model.undo();
    expect(file.model.getValue()).toBe("one\ntwo\n");
  });

  it("leaves unsaved changes unsaved", async () => {
    put(path, "one\ntwo\n");
    const file = await textFiles.open(path);
    file.model.setValue("one\ntwo\nmine\n");
    await setFileText(path, "1\ntwo\nmine\n");
    expect([onDisk(path), file.model.getValue(), file.dirty.value]).toEqual(["one\ntwo\n", "1\ntwo\nmine\n", true]);
    expect(await presentText(path)).toBe("1\ntwo\nmine\n");
  });

  it("keeps the line ends of a file, also of one it has to make", async () => {
    put(path, "one\r\ntwo\r\n");
    await setFileText(path, "one\n2\n");
    expect(onDisk(path)).toBe("one\r\n2\r\n");
    const made = `${path}.made`;
    await setFileText(made, "a\nb\n", { crlf: true });
    expect(onDisk(made)).toBe("a\r\nb\r\n");
  });

  it("puts a file in the trash, and back with its editor", async () => {
    put(path, "one\n");
    const file = await textFiles.open(path);
    await setFileText(path, null);
    expect([onDisk(path), file.orphaned.value, await presentText(path)]).toEqual([null, true, null]);
    expect(trash).toContain(path);
    await setFileText(path, null);
    await setFileText(path, "one\n");
    expect([onDisk(path), file.orphaned.value]).toEqual(["one\n", false]);
  });
});
