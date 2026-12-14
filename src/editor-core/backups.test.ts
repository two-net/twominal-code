// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The disk: bytes by path, and the backups by key. `steps` is what was done to it, in order. */
const disk = new Map<string, { bytes: Uint8Array; mtime: number }>();
const kept = new Map<string, { meta: Record<string, unknown>; content: string }>();
let steps: string[] = [];
let clock = 1;
/** What writing a backup fails with, and who has to be waited for before a file is written. */
let full = false;
let hold: Promise<void> | undefined;
let unreadable = false;

const failure = (code: string) => Object.assign(new Error(code), { code });
const put = (path: string, text: string | Uint8Array) => void disk.set(path, { bytes: typeof text === "string" ? new TextEncoder().encode(text) : text, mtime: ++clock });
const onDisk = (path: string) => (disk.has(path) ? new TextDecoder().decode(disk.get(path)!.bytes) : null);

vi.mock("../platform/ipc", async (original) => {
  const info = (path: string) => {
    const file = disk.get(path);
    if (!file) throw failure("ENOENT");
    if (unreadable) throw failure("EACCES");
    return { kind: "file", size: file.bytes.length, mtime: file.mtime, readonly: false, symlink: false };
  };
  return {
    ...(await original<object>()),
    stat: async (path: string) => info(path),
    readFile: async (path: string) => (info(path), disk.get(path)!.bytes),
    writeFile: async (path: string, bytes: Uint8Array, { expect }: { expect?: { mtime: number; size: number } } = {}) => {
      const now = disk.get(path);
      if (expect && now && (now.mtime !== expect.mtime || now.bytes.length !== expect.size)) throw failure("ECONFLICT");
      steps.push("write");
      await hold;
      put(path, bytes);
      return info(path);
    },
    backupWrite: async (bytes: Uint8Array) => {
      if (full) throw failure("ENOSPC");
      const text = new TextDecoder().decode(bytes);
      const end = text.indexOf("\n");
      const { key, meta } = JSON.parse(text.slice(0, end));
      steps.push("back up");
      kept.set(key, { meta, content: text.slice(end + 1) });
    },
    backupDelete: async (key: string) => {
      steps.push("delete backup");
      kept.delete(key);
    },
    backupList: async () => [...kept].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, backup]) => ({ key, ...backup })),
  };
});

const { setEditorSettings } = await import("./settings");
setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });
const { monaco } = await import("./monaco");
const { backups } = await import("./backups");
const { registerSaveParticipant } = await import("./saveFlow");
const { resources } = await import("./resources");
const { SaveConflictError } = await import("./textFile");
const { textFiles } = await import("./textFiles");

const onFailing = vi.fn();
backups.start({ log: () => undefined, onFailing });

let next = 0;
let path = "";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  path = `/work/file${++next}.txt`;
  put(path, "one\n");
  steps = [];
  onFailing.mockClear();
});
afterEach(async () => {
  for (const file of textFiles.files.peek()) textFiles.drop(file);
  await backups.flush();
  [full, unreadable, hold] = [false, false, undefined];
  kept.clear();
  disk.clear();
  vi.useRealTimers();
});

type File = Awaited<ReturnType<typeof textFiles.open>>;
const type = (file: File, text: string) => file.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text }]);
const backupOf = (file: File) => kept.get(file.resource.toString());
const settle = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The app ends now, without being asked, and starts again. */
async function crash(meanwhile: () => void = () => undefined): Promise<File[]> {
  await backups.flush();
  const before = [...kept];
  for (const file of textFiles.files.peek()) textFiles.drop(file);
  await backups.flush();
  for (const [key, backup] of before) kept.set(key, backup);
  meanwhile();
  return [...(await backups.restore()).values()];
}

describe("keeping what is typed", () => {
  it("has a backup a second after the last change", async () => {
    const file = await textFiles.open(path);
    type(file, "x");
    await settle(900);
    type(file, "y");
    await settle(900);
    expect(kept.size).toBe(0);
    await settle(100);
    expect(backupOf(file)).toMatchObject({ content: "yxone\n", meta: { path, encoding: "utf8", eol: "\n", version: { size: 4 } } });
  });

  it("has one after five seconds also while somebody goes on typing", async () => {
    const file = await textFiles.open(path);
    for (let i = 0; i < 25; i++) {
      type(file, "x");
      await settle(200);
    }
    expect(backupOf(file)!.content.length).toBeGreaterThanOrEqual(25);
    expect(steps).toEqual(["back up"]);
  });

  it("deletes it when there is nothing unsaved any more, also one that is just being written", async () => {
    const file = await textFiles.open(path);
    type(file, "x");
    const writing = backups.flush();
    await file.revert();
    await writing;
    await backups.flush();
    expect(kept.size).toBe(0);
    type(file, "y");
    await settle(1000);
    expect(kept.size).toBe(1);
    textFiles.drop(file);
    await backups.flush();
    expect(kept.size).toBe(0);
  });

  it("says once that it fails, and tries again", async () => {
    full = true;
    const [file, other] = [await textFiles.open(path), textFiles.newUntitled()];
    type(file, "x");
    type(other, "z");
    await settle(1000);
    expect(onFailing).toHaveBeenCalledOnce();
    expect(backups.files.failing).toBe(true);
    await settle(20_000);
    expect(onFailing).toHaveBeenCalledOnce();
    full = false;
    await settle(5000);
    expect([backupOf(file)?.content, backupOf(other)?.content]).toEqual(["xone\n", "z"]);
    expect(backups.files.failing).toBe(false);
    // From here on it is news again.
    full = true;
    type(file, "y");
    await settle(1000);
    expect(onFailing).toHaveBeenCalledTimes(2);
  });
});

describe("saving", () => {
  it("has the text in a backup until it is in the file", async () => {
    const file = await textFiles.open(path);
    type(file, "x");
    await file.save();
    await backups.flush();
    expect(steps).toEqual(["back up", "write", "delete backup"]);
    expect([onDisk(path), kept.size]).toEqual(["xone\n", 0]);
  });

  it("makes no second backup of the same text", async () => {
    const file = await textFiles.open(path);
    type(file, "x");
    await settle(1000);
    await file.save();
    await backups.flush();
    expect(steps).toEqual(["back up", "write", "delete backup"]);
  });

  it("has one of what extensions make of a file without changes", async () => {
    const file = await textFiles.open(path);
    const participant = registerSaveParticipant(async () => ({ edits: [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: "new " }] }));
    await file.save({ always: true });
    participant.dispose();
    await backups.flush();
    expect(steps).toEqual(["back up", "write", "delete backup"]);
    expect(onDisk(path)).toBe("new one\n");
  });

  it("goes on without a backup if there can be none", async () => {
    full = true;
    const file = await textFiles.open(path);
    type(file, "x");
    await file.save();
    expect([onDisk(path), file.dirty.peek()]).toEqual(["xone\n", false]);
    expect(backups.files.failing).toBe(false);
  });

  it("keeps what is typed while it writes, as a change of the new file", async () => {
    const file = await textFiles.open(path);
    type(file, "x");
    let go!: () => void;
    hold = new Promise((done) => (go = done));
    const saving = file.save();
    await vi.waitFor(() => expect(steps).toEqual(["back up", "write"]));
    type(file, "y");
    // Its backup is due before the file is written.
    await settle(1000);
    expect(backupOf(file)!.content).toBe("yxone\n");
    go();
    await saving;
    await settle(1000);
    expect(backupOf(file)).toMatchObject({ content: "yxone\n", meta: { version: { size: 5 } } });
    const [back] = await crash();
    await back!.save();
    expect(onDisk(path)).toBe("yxone\n");
  });
});

describe("after a crash", () => {
  it("has the changes back, which can be undone", async () => {
    const [file, untitled] = [await textFiles.open(path), textFiles.newUntitled("draft", "markdown")];
    type(file, "x");
    const back = await crash();
    expect(back.map((one) => [one.name.peek(), one.model.getValue(), one.dirty.peek()])).toEqual([
      [file.name.peek(), "xone\n", true],
      [untitled.name.peek(), "draft", true],
    ]);
    expect(back[1]!.language.peek()).toBe("markdown");
    back[0]!.model.undo();
    expect([back[0]!.model.getValue(), back[0]!.dirty.peek()]).toEqual(["one\n", false]);
  });

  it("does not write over what somebody else has changed since", async () => {
    type(await textFiles.open(path), "x");
    const [back] = await crash(() => put(path, "two\n"));
    expect(back!.model.getValue()).toBe("xone\n");
    await expect(back!.save()).rejects.toThrow(SaveConflictError);
    expect(onDisk(path)).toBe("two\n");
    await back!.save({ overwrite: true });
    expect(onDisk(path)).toBe("xone\n");
  });

  it("does not bring back what is in the file already", async () => {
    type(await textFiles.open(path), "x");
    // It ended after the file was written, and before the backup was deleted.
    expect(await crash(() => put(path, "xone\n"))).toEqual([]);
    expect([kept.size, textFiles.files.peek().length]).toEqual([0, 0]);
  });

  it("has the text of a file that was only half written", async () => {
    type(await textFiles.open(path), "x");
    for (const half of ["", "xo", new Uint8Array(500)]) {
      const [back] = await crash(() => put(path, half));
      expect(back!.model.getValue()).toBe("xone\n");
    }
  });

  it("has the text of a file that cannot be read, and saves it when it can", async () => {
    type(await textFiles.open(path), "x");
    const [back] = await crash(() => (unreadable = true));
    expect([back!.path, back!.model.getValue(), back!.dirty.peek()]).toEqual([path, "xone\n", true]);
    unreadable = false;
    await back!.save();
    expect([onDisk(path), back!.dirty.peek()]).toEqual(["xone\n", false]);
  });

  it("says that a file is gone, and notices if it comes back as another one", async () => {
    type(await textFiles.open(path), "x");
    const [back] = await crash(() => disk.delete(path));
    expect([back!.model.getValue(), back!.orphaned.peek()]).toEqual(["xone\n", true]);
    put(path, "two\n");
    await back!.diskChanged("added");
    await expect(back!.save()).rejects.toThrow(SaveConflictError);
    disk.delete(path);
    await back!.diskChanged("deleted");
    await back!.save();
    expect(onDisk(path)).toBe("xone\n");
  });

  it("does not write over a file that is new there", async () => {
    const path = "/work/new.txt";
    type(await textFiles.open(path, { allowMissing: true }), "x");
    const [back] = await crash(() => put(path, "two\n"));
    await expect(back!.save()).rejects.toThrow(SaveConflictError);
  });

  it("keeps the encoding and the ends of lines", async () => {
    const file = await textFiles.open(path);
    type(file, "x");
    file.setEncodingForSave("utf16le");
    file.model.pushEOL(monaco.editor.EndOfLineSequence.CRLF);
    const untitled = textFiles.newUntitled("a\r\nb");
    untitled.model.setEOL(monaco.editor.EndOfLineSequence.CRLF);
    const back = await crash();
    expect(back.map((one) => [one.model.getValue(), one.encoding.peek(), one.model.getEOL()])).toEqual([
      ["xone\r\n", "utf16le", "\r\n"],
      ["a\r\nb", "utf8", "\r\n"],
    ]);
    // Also if it is the only change.
    expect(back[0]!.kept.bom).toBe(true);
  });

  it("has files of an extension back before that runs", async () => {
    const uri = monaco.Uri.parse("notes:/one.txt");
    const store = { text: "one\n", mtime: 1 };
    const provider = () => ({
      read: async () => ({ bytes: new TextEncoder().encode(store.text), version: { mtime: store.mtime, size: 4 }, readonly: false }),
      stat: async () => ({ mtime: store.mtime, size: 4 }),
      write: async (bytes: Uint8Array) => ((store.text = new TextDecoder().decode(bytes)), { mtime: ++store.mtime, size: bytes.length }),
    });
    const registered = resources.register("notes", provider);
    type(await textFiles.openResource(uri), "x");
    const [back] = await crash(() => registered.dispose());
    expect([back!.resource.toString(), back!.model.getValue(), back!.dirty.peek()]).toEqual([uri.toString(), "xone\n", true]);
    await expect(back!.save()).rejects.toThrow("no extension provides");
    expect(back!.dirty.peek()).toBe(true);
    resources.findProvider = async () => void resources.register("notes", provider);
    await back!.save();
    expect([store.text, back!.dirty.peek()]).toEqual(["xone\n", false]);
  });

  it("reads the backups of earlier versions of the app", async () => {
    kept.set(monaco.Uri.file(path).toString(), { meta: { path, language: "plaintext" }, content: "xone\n" });
    kept.set("untitled:Untitled-1", { meta: { untitled: "Untitled-1" }, content: "draft" });
    const back = [...(await backups.restore()).values()];
    expect(back.map((one) => [one.model.getValue(), one.dirty.peek()])).toEqual([["xone\n", true], ["draft", true]]);
    await back[0]!.save();
    expect(onDisk(path)).toBe("xone\n");
  });
});
