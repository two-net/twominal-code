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
const { applyWorkspaceEdit, COMPARED_SIZE_LIMIT, editTexts, NotComparableError, openForEdit, presentText, replaceFileText, rereadText, saveCopy, setFileText } = await import("./workspaceEdit");
const { monaco } = await import("./monaco");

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

describe("the one way to change files (ARC-4)", () => {
  const start = new monaco.Range(1, 1, 1, 1);
  const uri = (at: string) => monaco.Uri.file(at);

  it("makes each text one step to undo, however many edits it gets", async () => {
    put(path, "one\ntwo\n");
    const file = await openForEdit(uri(path));
    editTexts([{ model: file.model, edits: [{ range: start, text: "a" }, { range: new monaco.Range(2, 1, 2, 4), text: "2" }] }], "Both");
    expect(file.model.getValue()).toBe("aone\n2\n");
    // Nothing is saved by it: that is for whoever asks.
    expect([file.dirty.value, onDisk(path)]).toEqual([true, "one\ntwo\n"]);
    await file.model.undo();
    expect(file.model.getValue()).toBe("one\ntwo\n");
  });

  it("changes line ends too, and undoing and redoing gives every text that there was", async () => {
    put(path, "one\ntwo\n");
    const { model } = await openForEdit(uri(path));
    editTexts([{ model, edits: [{ range: start, text: "a" }, { range: new monaco.Range(2, 1, 2, 4), text: "2" }], eol: monaco.editor.EndOfLineSequence.CRLF }], "Both");
    const texts = ["aone\r\n2\r\n", "aone\n2\n", "one\ntwo\n"];
    expect(model.getValue()).toBe(texts[0]);
    for (const text of texts.slice(1)) {
      await model.undo();
      expect(model.getValue()).toBe(text);
    }
    for (const text of [...texts].reverse().slice(1)) {
      await model.redo();
      expect(model.getValue()).toBe(text);
    }
  });

  it("leaves out the edits that an editor makes itself", async () => {
    put(path, "one");
    const { model } = await openForEdit(uri(path));
    editTexts([{ model, edits: [{ range: start, text: "a" }], instead: () => (model.pushEditOperations([], [{ range: start, text: "b" }], () => null), true) }], "");
    expect(model.getValue()).toBe("bone");
    editTexts([{ model, edits: [{ range: start, text: "a" }], instead: () => false }], "");
    expect(model.getValue()).toBe("abone");
  });

  it("is the same for an agent and for an extension: one after the other, each is undone by itself", async () => {
    put(path, "one\n");
    await replaceFileText(path, "one\nagent\n");
    const file = await openForEdit(uri(path));
    editTexts([{ model: file.model, edits: [{ range: start, text: "extension\n" }] }], "");
    expect(file.model.getValue()).toBe("extension\none\nagent\n");
    await file.model.undo();
    expect(file.model.getValue()).toBe("one\nagent\n");
    await file.model.undo();
    expect(file.model.getValue()).toBe("one\n");
  });

  it("keeps a file that no editor shows, for as long as its edit may be undone", async () => {
    put(path, "one\n");
    const file = await openForEdit(uri(path));
    textFiles.acquire(file);
    textFiles.release(file);
    expect(file.model.isDisposed()).toBe(false);
  });

  it("says which file cannot be changed, and changes the others", async () => {
    const other = `${path}.other`;
    put(path, "one\n");
    put(other, "two\n");
    (await textFiles.open(path)).readonly.value = true;
    await expect(openForEdit(uri(path))).rejects.toThrow(/^file\d+\.txt is read-only\.$/);
    const { files, failures, undo } = await applyWorkspaceEdit([path, other].map((at) => ({ path: at, edits: [{ range: start, text: "x" }] })));
    expect([files, failures.map((failure) => failure.path), onDisk(path), onDisk(other)]).toEqual([1, [path], "one\n", "xtwo\n"]);
    expect([await undo(), onDisk(other)]).toEqual([1, "two\n"]);
  });

  it("writes a copy with what is not saved, and leaves the file as it is", async () => {
    put(path, "one\n");
    const file = await textFiles.open(path);
    file.model.setValue("unsaved\n");
    await saveCopy(file, `${path}.copy`);
    expect([onDisk(`${path}.copy`), onDisk(path), file.dirty.value]).toEqual(["unsaved\n", "one\n", true]);
  });
});
