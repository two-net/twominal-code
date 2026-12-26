// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdf, type PdfParts } from "../../../scripts/perf/pdf.mjs";
import { basename } from "../../base/paths";
import type { FieldValue } from "./formHistory";
import type { PdfFile as PdfFileType } from "./pdfFile";

/** The disk: bytes by path, and the backups by key. */
const disk = new Map<string, { bytes: Uint8Array; mtime: number; readonly?: boolean }>();
const kept = new Map<string, { meta: Record<string, unknown>; content: string }>();
let clock = 1;
const failure = (code: string) => Object.assign(new Error(code), { code });
const put = (path: string, bytes: Uint8Array, readonly = false) => void disk.set(path, { bytes, mtime: ++clock, readonly });

vi.mock("../../platform/ipc", async (original) => {
  const info = (path: string) => {
    const file = disk.get(path);
    if (!file) throw failure("ENOENT");
    return { kind: "file", size: file.bytes.length, mtime: file.mtime, readonly: !!file.readonly, symlink: false };
  };
  return {
    ...(await original<object>()),
    stat: async (path: string) => info(path),
    // PDF.js takes the bytes away.
    readFile: async (path: string) => (info(path), disk.get(path)!.bytes.slice()),
    writeFile: async (path: string, bytes: Uint8Array, { expect }: { expect?: { mtime: number; size: number } } = {}) => {
      const now = disk.get(path);
      if (expect && now && (now.mtime !== expect.mtime || now.bytes.length !== expect.size)) throw failure("ECONFLICT");
      put(path, bytes);
      return info(path);
    },
    backupWrite: async (bytes: Uint8Array) => {
      const text = new TextDecoder().decode(bytes);
      const end = text.indexOf("\n");
      const { key, meta } = JSON.parse(text.slice(0, end));
      kept.set(key, { meta, content: text.slice(end + 1) });
    },
    backupDelete: async (key: string) => void kept.delete(key),
    backupList: async () => [...kept].map(([key, backup]) => ({ key, ...backup })),
  };
});
const warn = vi.fn();
vi.mock("../output/output", () => ({ mainLog: { info: () => undefined, warn, error: warn } }));
const ask = vi.fn(async () => 0);
vi.mock("../ui/ask", () => ({ ask }));

const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });
const { monaco } = await import("../../editor-core/monaco");
const { backups } = await import("../../editor-core/backups");
const { NewerOnDiskError, NotNowError, otherDocuments } = await import("../editor/documents");
const { LockedError, openPdf } = await import("./pdfEngine");
const { pdfFiles, PdfFile } = await import("./pdfFile");
const { editors, inputPath, isDirty, OWN_EDITOR, setEditorChooser } = await import("../editor/editors");
const { startPdf } = await import("./pdfContribution");
const { PdfInput } = await import("./pdfInput");
startPdf();
const { setPdfDataLoader } = await import("./pdfData");
const loaded: string[] = [];
setPdfDataLoader(async (address) => {
  const [file] = address.split("?");
  const bytes = new Uint8Array(await readFile(join(process.cwd(), file!)));
  loaded.push(basename(file!));
  return bytes;
});
backups.start({ log: () => undefined, onFailing: () => undefined });

/** A path as this system spells it, which is how the app asks the disk for it. */
const at = (name: string) => monaco.Uri.file(`/work/${name}`).fsPath;
const noPassword = async () => undefined;
let path = "";
let next = 0;
const open: PdfFileType[] = [];
beforeEach(() => {
  path = at(`form${++next}.pdf`);
  ask.mockClear();
});
afterEach(() => {
  for (const file of open.splice(0)) pdfFiles.release(file);
});

async function opened(parts: PdfParts, { readonly = false, password = noPassword as (again: boolean) => Promise<string | undefined> } = {}) {
  put(path, makePdf(parts), readonly);
  return openAgain(password);
}
async function openAgain(password: (again: boolean) => Promise<string | undefined> = noPassword) {
  const file = await pdfFiles.open(monaco.Uri.file(path), password);
  open.push(file);
  return file;
}

interface Field {
  id: string;
  value: unknown;
  exportValues?: string;
  type: string;
}
type Document = { getFieldObjects(): Promise<unknown>; getPage(n: number): Promise<{ getAnnotations(): Promise<{ id: string; fieldName?: string; fieldValue?: unknown }[]> }> };
const fieldsOf = async (document: Document) => (await document.getFieldObjects()) as Map<string, Field[]>;

/** Notes values as the fields on the page do. Radio buttons and those in several places have one for each. */
async function fill(file: PdfFileType, values: Record<string, FieldValue | FieldValue[]>, typing?: string): Promise<void> {
  const { document } = file.reading.peek();
  const fields = await fieldsOf(document);
  for (const [name, value] of Object.entries(values)) {
    const widgets = fields.get(name)!.filter(({ type }) => type);
    for (const { id, exportValues } of widgets) document.annotationStorage.setValue(id, { value: widgets.length > 1 && typeof exportValues === "string" ? exportValues === value : value });
  }
  file.filledIn(typing);
}

/** What the file on the disk has in its fields now, as another program reads it. */
async function saved(file = path, password = ""): Promise<Record<string, unknown>> {
  const { document, close } = await openPdf(disk.get(file)!.bytes.slice(), async () => password);
  const annotations = await (await (document as unknown as Document).getPage(1)).getAnnotations();
  const found = Object.fromEntries(annotations.filter(({ fieldName }) => fieldName).map(({ fieldName, fieldValue }) => [fieldName, fieldValue]));
  await close();
  return found;
}

describe("filling in a PDF's form (WB-17)", () => {
  it("saves texts, ticks and choices so that other programs read them", async () => {
    const file = await opened({ form: true });
    expect(file.reading.peek().canFill).toBe(true);
    expect(await saved()).toMatchObject({ name: "Old name", agree: "Off", colour: "Red", size: ["S"] });
    await fill(file, { name: "Ünsal 你好", twice: "both", notes: "one\ntwo", agree: true, colour: "Blue", size: "L", tags: ["a", "c"] });
    expect(file.dirty.value).toBe(true);
    await file.save();
    expect(file.dirty.value).toBe(false);
    expect(await saved()).toMatchObject({ name: "Ünsal 你好", twice: "both", notes: "one\ntwo", agree: "Yes", colour: "Blue", size: ["L"], tags: ["a", "c"] });
  });

  it("starts each save from what was read, so that the file does not grow", async () => {
    const file = await opened({ form: true });
    await fill(file, { name: "Ann" }, "name");
    await file.save();
    const { length } = disk.get(path)!.bytes;
    await fill(file, { name: "Bob" }, "name");
    await file.save();
    expect(disk.get(path)!.bytes.length).toBe(length);
    expect(await saved()).toMatchObject({ name: "Bob" });
  });

  it("undoes to the very file that was read", async () => {
    const file = await opened({ form: true });
    const before = disk.get(path)!.bytes;
    await fill(file, { name: "Ann", agree: true });
    await file.save();
    file.undo();
    expect(file.dirty.value).toBe(true);
    expect(file.canUndo.value).toBe(false);
    await file.save();
    expect(Buffer.from(disk.get(path)!.bytes).equals(Buffer.from(before))).toBe(true);
    file.redo();
    await file.save();
    expect(await saved()).toMatchObject({ name: "Ann", agree: "Yes" });
  });

  it("does not write over what another program wrote", async () => {
    const file = await opened({ form: true });
    await fill(file, { name: "Mine" });
    put(path, makePdf({ form: true, pages: [["Other"]] }));
    await file.diskChanged();
    // With changes of its own it stays.
    expect(file.dirty.value).toBe(true);
    await expect(file.save()).rejects.toThrow(NewerOnDiskError);
    await file.save({ overwrite: true });
    expect(await saved()).toMatchObject({ name: "Mine" });
  });

  it("comes back from a backup with what was filled in", async () => {
    const file = await opened({ form: true });
    await fill(file, { name: "Ann", colour: "Blue" });
    await otherDocuments.ensure(file);
    expect(kept.get(file.key)!.content.length).toBeLessThan(500);
    const backup = await file.backup();
    expect(backup.editor).toEqual({ type: "pdfEditor", data: { resource: file.resource.toString() } });

    // As after a crash.
    const again = await PdfFile.load(file.resource, noPassword, () => backup.content);
    expect(again.dirty.value).toBe(true);
    expect(again.canUndo.value).toBe(false);
    await again.save();
    expect(await saved()).toMatchObject({ name: "Ann", colour: "Blue", size: ["S"] });
    again.dispose();
  });

  it("drops what was filled in with Revert", async () => {
    const file = await opened({ form: true });
    await fill(file, { name: "Ann" });
    const before = file.reading.peek();
    await file.revert();
    expect(file.dirty.value).toBe(false);
    expect(file.reading.peek()).not.toBe(before);
    expect(file.reading.peek().document.annotationStorage.size).toBe(0);
  });

  it("asks before a signature may go, and never for an automatic save", async () => {
    const file = await opened({ form: true, signed: true });
    expect(file.reading.peek().has.signature).toBe(true);
    await fill(file, { name: "Ann" });
    await expect(file.save({ reason: "delay" })).rejects.toThrow(NotNowError);
    expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(1);
    await expect(file.save()).rejects.toThrow(NotNowError);
    expect(file.dirty.value).toBe(true);
    await file.save();
    await fill(file, { name: "Bob" });
    await file.save({ reason: "delay" });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await saved()).toMatchObject({ name: "Bob" });
  });

  it("knows which forms nobody may fill in, and which ones calculate", async () => {
    expect((await opened({ form: true, calculated: true })).reading.peek()).toMatchObject({ canFill: true, has: { calculations: true, signature: false } });
    path = at(`form${++next}.pdf`);
    expect((await opened({ form: true, noFilling: true })).reading.peek()).toMatchObject({ canFill: false, has: { form: true } });
    path = at(`form${++next}.pdf`);
    expect((await opened({ form: true }, { readonly: true })).reading.peek().canFill).toBe(false);
    path = at(`form${++next}.pdf`);
    expect((await opened({})).reading.peek()).toMatchObject({ canFill: false, has: { form: false } });
  });
});

describe("the file of a PDF (WB-17)", () => {
  it("asks for a password until it is right, and saves with it", async () => {
    const asked: boolean[] = [];
    const answers = ["wrong", "open"];
    const file = await opened({ form: true, password: "open" }, { password: async (again) => (asked.push(again), answers.shift()) });
    expect(asked).toEqual([false, true]);
    await fill(file, { name: "Ann" });
    await file.save();
    expect(await saved(path, "open")).toMatchObject({ name: "Ann" });
    // It is read again without another question.
    await file.revert();
    expect(asked).toHaveLength(2);
  });

  it("does not open without the password", async () => {
    await expect(opened({ password: "open" })).rejects.toThrow(LockedError);
  });

  it("is shown again when another program has written it, and stays while it is not whole", async () => {
    const file = await opened({ pages: [["One"]] });
    const first = file.reading.peek();
    put(path, makePdf({ pages: [["One"], ["Two"]] }).slice(0, 40));
    await file.diskChanged();
    expect(file.reading.peek()).toBe(first);
    put(path, makePdf({ pages: [["One"], ["Two"]] }));
    await file.diskChanged();
    expect(file.reading.peek().document.numPages).toBe(2);
    disk.delete(path);
    await file.diskChanged();
    expect(file.orphaned.value).toBe(true);
    expect(file.reading.peek().document.numPages).toBe(2);
  });

  it("is one for all its tabs, and goes with the last of them", async () => {
    const file = await opened({});
    expect(await openAgain()).toBe(file);
    pdfFiles.release(open.pop()!);
    expect(otherDocuments.all.peek()).toContain(file);
    pdfFiles.release(open.pop()!);
    expect(otherDocuments.all.peek()).not.toContain(file);
  });

  it("takes along what is not saved to another place", async () => {
    const file = await opened({ form: true });
    await fill(file, { name: "Ann" });
    const to = monaco.Uri.file(at("moved.pdf"));
    disk.set(to.fsPath, disk.get(path)!);
    disk.delete(path);
    const moved = await pdfFiles.moved(file, to, noPassword);
    open.push(moved);
    expect(moved.dirty.value).toBe(true);
    await moved.save();
    expect(await saved(to.fsPath)).toMatchObject({ name: "Ann" });
  });

  it("does not open what is no PDF", async () => {
    put(path, new TextEncoder().encode("Not a PDF"));
    await expect(pdfFiles.open(monaco.Uri.file(path), noPassword)).rejects.toThrow("it is damaged, or it is no PDF.");
  });

  it("has the fonts for symbols with it, and how East Asian characters are numbered", async () => {
    loaded.length = 0;
    const file = await opened({ exotic: true });
    const page = await file.reading.peek().document.getPage(1);
    await page.getOperatorList();
    expect(loaded).toEqual(expect.arrayContaining(["FoxitSymbol.pfb", "FoxitDingbats.pfb", "UniGB-UCS2-H.bcmap"]));
    const { items } = (await page.getTextContent()) as { items: { str?: string }[] };
    expect(items.map(({ str }) => str)).toEqual(expect.arrayContaining(["你好", "αβγ"]));
  });
});

describe("the tab of a PDF (WB-17)", () => {
  type Input = InstanceType<typeof PdfInput>;
  const show = async (parts: PdfParts = { form: true }): Promise<Input> => {
    put(path, makePdf(parts));
    const { input } = await editors.openFile(path, { preview: false });
    expect(input).toBeInstanceOf(PdfInput);
    await (input as Input).open();
    return input as Input;
  };
  const tabs = () => editors.groups.peek().flatMap((group) => group.editors.peek().map(({ input }) => input));
  /** As after the next start of the app. */
  const startAgain = async () => {
    const layout = structuredClone(editors.serialize());
    for (const group of editors.groups.peek()) for (const entry of [...group.editors.peek()]) group.detach(entry), (entry.input as Input).dispose();
    await editors.restore(layout, new Map());
  };
  afterEach(() => {
    setEditorChooser(() => undefined);
    for (const group of editors.groups.peek()) for (const entry of [...group.editors.peek()]) group.detach(entry), entry.input.kind === "custom" && entry.input.dispose?.();
  });

  it("is what .pdf files open in, unless an extension has an editor for them", async () => {
    const input = await show();
    expect([inputPath(input), input.title, input.problem.value]).toEqual([path, basename(path), undefined]);
    const theirs = { kind: "custom" as const, id: "theirs", type: "theirs", title: "Theirs", icon: "file", editorType: "pub.pdf", resource: monaco.Uri.file(at("other.pdf")), render: () => null };
    setEditorChooser(() => theirs);
    put(at("other.pdf"), makePdf({}));
    expect(await editors.inputFor(at("other.pdf"))).toBe(theirs);
    expect(await editors.inputFor(at("other.pdf"), { type: OWN_EDITOR })).toBeInstanceOf(PdfInput);
  });

  it("says that a file is damaged, and tries again", async () => {
    put(path, new TextEncoder().encode("Not a PDF"));
    const input = (await editors.openFile(path)).input as Input;
    await input.open();
    expect(input.problem.value).toBe("it is damaged, or it is no PDF.");
    put(path, makePdf({}));
    await input.open();
    expect([input.problem.value, input.file.value?.reading.value.document.numPages]).toEqual([undefined, 1]);
  });

  it("is on the same page after the next start, with what was filled in", async () => {
    const input = await show();
    input.showPage(3);
    input.pane.value = { shown: true, part: "pages", width: 222 };
    await fill(input.file.peek()!, { name: "Ann" });
    expect(isDirty(input)).toBe(true);
    const { key } = input.file.peek()!;
    const { content, ...document } = (await input.file.peek()!.backup())!;
    await startAgain();
    let [again] = tabs() as Input[];
    expect(again!.save().data).toMatchObject({ look: { place: { page: 3 }, pane: { shown: true, part: "pages", width: 222 } } });
    // Without a backup it opens only when it is looked at.
    expect(again!.file.value).toBeUndefined();
    backups.others.set(key, { document, content } as never);
    await startAgain();
    [again] = tabs() as Input[];
    expect(isDirty(again!)).toBe(true);
    await again!.file.peek()!.save();
    expect(await saved()).toMatchObject({ name: "Ann" });
  });

  it("does not hold up the start with a question for a password", async () => {
    const input = new PdfInput(monaco.Uri.file(path));
    put(path, makePdf({ form: true, password: "open" }));
    const opening = input.open();
    await vi.waitFor(() => expect(input.asking.value).toBeDefined());
    input.asking.value!.answer("open");
    await opening;
    await fill(input.file.peek()!, { name: "Ann" });
    const { content, ...document } = (await input.file.peek()!.backup())!;
    await editors.openInput(input, { preview: false });
    backups.others.set(input.id, { document, content } as never);
    await startAgain();
    const [again] = tabs() as Input[];
    expect(again?.asking.value).toMatchObject({ again: false });
    again!.asking.value!.answer("open");
    await vi.waitFor(() => expect(isDirty(again!)).toBe(true));
  });

  it("goes along when its file is renamed", async () => {
    const input = await show();
    await fill(input.file.peek()!, { name: "Ann" });
    const to = at("renamed.pdf");
    disk.set(to, disk.get(path)!);
    disk.delete(path);
    await editors.follow((one) => (one === input ? monaco.Uri.file(to) : undefined), false);
    const [moved] = tabs() as Input[];
    expect([inputPath(moved!), isDirty(moved!)]).toEqual([to, true]);
  });

  it("lets a file go with its last tab, also if that is closed while it opens", async () => {
    const input = await show();
    const other = input.copy();
    input.dispose();
    expect(otherDocuments.all.peek()).toContain(other.file.peek());
    other.dispose();
    expect(otherDocuments.all.peek()).toEqual([]);
    const late = new PdfInput(monaco.Uri.file(path));
    const opening = late.open();
    late.dispose();
    await opening;
    expect(otherDocuments.all.peek()).toEqual([]);
  });
});
