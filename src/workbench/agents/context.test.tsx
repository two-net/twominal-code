// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ model: undefined as unknown, selection: undefined as unknown, input: undefined as unknown, files: new Map<string, unknown>(), symbols: [] as unknown[], index: [] as string[], terminal: { value: undefined as unknown, peek: () => world.terminal.value } }));
const Range = vi.hoisted(() => class {
  constructor(readonly startLineNumber: number, readonly startColumn: number, readonly endLineNumber: number, readonly endColumn: number) {}
  isEmpty = () => this.startLineNumber === this.endLineNumber && this.startColumn === this.endColumn;
});
type Range = InstanceType<typeof Range>;
vi.mock("../../editor-core/monaco", () => ({
  monaco: { Range, Uri: { file: (path: string) => ({ toString: () => `file://${encodeURI(path)}` }) }, editor: { EndOfLinePreference: { LF: 1 } }, languages: { getLanguages: () => [] } },
}));
vi.mock("../../editor-core/textFiles", () => ({ textFiles: { get: (path: string) => world.files.get(path) } }));
vi.mock("../editor/editors", () => ({
  editors: {
    activeCodeEditor: () => world.model && { getModel: () => world.model, getSelection: () => world.selection },
    get activeInput() {
      return world.input;
    },
    groups: { peek: () => [{ mru: [{ input: { path: "/work/open.ts" } }] }] },
  },
  inputPath: (input: { path?: string }) => input.path,
  inputName: (input: { name: string }) => input.name,
  inputFile: (input: { file?: unknown }) => input.file,
}));
vi.mock("../editor/history", () => ({ recentlyOpened: { peek: () => ["/work/open.ts", "/work/recent.ts"] } }));
vi.mock("../notifications/notifications", () => ({ notifications: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../quickinput/editorQuickAccess", () => ({ workspaceSymbols: async () => world.symbols }));
vi.mock("../terminal/terminalService", () => ({ activeTerminal: world.terminal }));
vi.mock("../workspace", () => ({ relativeLabel: (path: string) => path.replace(/^\/work\/?/, ""), workspaceFolders: { peek: () => [{ path: "/work" }] } }));
vi.mock("../../platform/ipc", () => ({ errorMessage: (error: Error) => error.message, stat: async (path: string) => ({ kind: path.endsWith("src") ? "directory" : "file" }), fileIndexQuery: async () => ({ matches: world.index.map((path) => ({ path })) }) }));
vi.mock("./agentsService", () => ({ openPath: vi.fn() }));
vi.mock("../trust/trust", () => ({ workspaceTrusted: { value: true } }));
vi.mock("./parts", () => ({ MODE_ICONS: { ask: "shield" }, usageText: () => "" }));

import type { AgentSession } from "../../agent-host/session";
import { notifications } from "../notifications/notifications";
import { openPath } from "./agentsService";
import { Composer } from "./Composer";
import { attach, attachmentsOf, droppedAttachments, findMentions, frameAttachment, labelOf, partOf, partsOf, pathAttachments, selectionAttachment, terminalAttachment } from "./context";

const text = "one\ntwo\nthree\nfour\n";
const model = { getValueInRange: (r: Range) => text.split("\n").slice(r.startLineNumber - 1, r.endLineNumber).join("\n"), getValue: () => text, getLineMaxColumn: () => 99 };

beforeEach(() => {
  world.model = world.selection = world.input = world.terminal.value = undefined;
  world.files.clear();
  world.symbols = [];
  world.index = [];
  vi.clearAllMocks();
});

describe("what can be added (AP-3)", () => {
  it("is a file or folder to read, and the text of a file that is not saved", async () => {
    const [folder, file] = await pathAttachments(["/work/src", "/work/a b.ts"]);
    expect([partOf(folder), partOf(file)]).toEqual([
      { type: "link", uri: "file:///work/src/", name: "src/" },
      { type: "link", uri: "file:///work/a%20b.ts", name: "a b.ts" },
    ]);
    world.files.set("/work/a b.ts", { dirty: signal(true), model });
    expect(partOf(file)).toEqual({ type: "resource", uri: "file:///work/a%20b.ts", text });
  });

  it("is a selection, with the lines it has", () => {
    world.model = model;
    world.input = { path: "/work/a.ts" };
    world.selection = new Range(2, 1, 2, 1);
    expect(selectionAttachment()).toBeUndefined();
    // Two whole lines: the cursor is at the start of the next.
    world.selection = new Range(2, 1, 4, 1);
    expect(partOf(selectionAttachment()!)).toMatchObject({ type: "resource", uri: "file:///work/a.ts#L2-L3" });
    world.input = { name: "Untitled-1" };
    expect(selectionAttachment()).toMatchObject({ kind: "text", name: "Untitled-1" });
  });

  it("is what is selected on the pages of a PDF (WB-17)", () => {
    const selected = { text: "a passage", pages: { start: 3, end: 3 } };
    world.input = { kind: "custom", path: "/work/a spec.pdf", name: "a spec.pdf", selection: () => selected };
    expect(labelOf(selectionAttachment()!)).toBe("a spec.pdf, p. 3");
    expect(partOf(selectionAttachment()!)).toEqual({ type: "resource", uri: "file:///work/a%20spec.pdf#page=3", text: "a passage" });
    selected.pages.end = 4;
    expect(labelOf(selectionAttachment()!)).toBe("a spec.pdf, pp. 3–4");
    expect(partOf(selectionAttachment()!)).toMatchObject({ uri: "file:///work/a%20spec.pdf#page=3-4" });
    selected.text = " ";
    expect(selectionAttachment()).toBeUndefined();
  });

  it("is what a video shows, with where that is (WB-18)", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 160, height: 90, close() {} }));
    world.input = { kind: "custom", path: "/work/a demo.mp4", name: "a demo.mp4", frame: async () => ({ time: 12.4996, picture: new Blob(["picture"], { type: "image/png" }) }) };
    const frame = (await frameAttachment())!;
    expect(labelOf(frame)).toBe("a demo.mp4, 0:12.4");
    // An agent with a folder of its own has the file there.
    expect(partsOf(frame, "/tree/a demo.mp4")).toEqual([
      { type: "image", mimeType: "image/png", data: btoa("picture") },
      { type: "link", uri: "file:///tree/a%20demo.mp4#t=12.499", name: "a demo.mp4 at 0:12.4" },
    ]);
    const [file] = await pathAttachments(["/work/a.ts"]);
    expect(partsOf(file!)).toEqual([partOf(file!)]);
    world.input = { kind: "custom", path: "/work/a demo.mp4", name: "a demo.mp4", frame: async () => undefined };
    expect(await frameAttachment()).toBeUndefined();
    world.input = { path: "/work/a.ts" };
    expect(await frameAttachment()).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("is what a terminal shows last, or what is selected in it", () => {
    const rows = ["$ make", "a long li", "ne", "", ""].map((line, i) => ({ isWrapped: i === 2, translateToString: () => line }));
    const xterm = { hasSelection: () => false, getSelection: () => "picked", buffer: { active: { length: rows.length, getLine: (row: number) => rows[row] } } };
    world.terminal.value = { xterm, title: signal("zsh") };
    expect(partOf(terminalAttachment()!)).toEqual({ type: "resource", uri: "terminal:///zsh", text: "$ make\na long line" });
    xterm.hasSelection = () => true;
    expect(terminalAttachment()).toMatchObject({ text: "picked" });
  });

  it("is a text that is dropped, but nothing else", async () => {
    expect(await droppedAttachments([new File(["hello"], "note.txt"), new File([new Uint8Array([1, 0, 2])], "a.bin")])).toEqual([{ kind: "text", from: "file", name: "note.txt", text: "hello" }]);
    expect(vi.mocked(notifications.warn).mock.calls).toEqual([["Cannot add a.bin: it is neither text nor a picture."]]);
  });

  it("is added once", async () => {
    const thread = { id: "once" };
    const items = await pathAttachments(["/work/a.ts", "/work/a.ts"]);
    attach(thread, items);
    attach(thread, items);
    expect(attachmentsOf(thread).value).toHaveLength(1);
  });
});

describe("mentions", () => {
  it("offer what is at hand, then files, folders and symbols", async () => {
    world.model = model;
    world.input = { path: "/work/a.ts" };
    world.selection = new Range(1, 1, 2, 2);
    expect((await findMentions("")).map((m) => m.label)).toEqual(["Selection", "open.ts", "recent.ts"]);
    world.index = ["shapes.md"];
    expect((await findMentions("shape")).map((m) => m.attachment)).toEqual([{ kind: "file", path: "/work/shapes.md" }]);
    world.index = ["src/shapes/circle.ts", "src/shapes.ts"];
    world.files.set("/work/src/shapes.ts", { dirty: signal(false), model });
    world.symbols = [{ name: "shapeOf", uri: { scheme: "file", fsPath: "/work/src/shapes.ts" }, icon: "symbol-function", range: new Range(2, 10, 2, 17), extent: new Range(2, 1, 3, 2) }];
    const found = await findMentions("shape");
    const iconName = (icon: (typeof found)[number]["icon"]) => (typeof icon === "string" ? icon : "kind" in icon ? icon.kind : "");
    expect(found.map((m) => `${iconName(m.icon)} ${m.label}`).sort()).toEqual(["file circle.ts", "file shapes.ts", "folder shapes", "symbol-function shapeOf"]);
    expect(found.find((m) => m.label === "shapeOf")!.attachment).toEqual({ kind: "part", path: "/work/src/shapes.ts", lines: { start: 2, end: 3 }, text: "two\nthree", name: "shapeOf" });
    expect(found.find((m) => m.label === "shapes")!.attachment).toEqual({ kind: "folder", path: "/work/src/shapes" });
  });
});

describe("the box to write in", () => {
  let root: HTMLElement;
  beforeEach(() => document.body.append((root = document.createElement("div"))));
  afterEach(() => {
    act(() => render(null, root));
    root.remove();
  });
  const settled = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
  const area = () => root.querySelector("textarea")!;
  const type = async (value: string, cursor = value.length) => {
    act(() => {
      area().value = value;
      area().setSelectionRange(cursor, cursor);
      area().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settled();
  };
  const press = (key: string) => act(async () => void area().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  const chips = () => [...root.querySelectorAll(".agent-chip-name")].map((chip) => chip.textContent);

  it("adds what is mentioned, and sends it along", async () => {
    const submit = vi.fn(async () => "sent");
    const thread = { id: "box", agentName: "Scripted", submit, steers: signal(false), status: signal("idle"), mode: signal("ask"), commands: signal([]), choices: signal([]), usage: signal({}), decidesItself: signal(false), placeOf: async (path: string) => path.replace("/work/", "/tree/") } as unknown as AgentSession;
    act(() => render(<Composer thread={thread} />, root));
    world.index = ["src/main.ts"];
    // An address is no mention.
    await type("me@ma");
    expect(root.querySelector("[role=listbox]")).toBeNull();
    await type("look at @ma please", 11);
    expect([...root.querySelectorAll(".agent-command-name")].map((e) => e.textContent)).toEqual(["main.ts"]);
    await press("Enter");
    expect([area().value, area().selectionStart]).toEqual(["look at @main.ts  please", 17]);
    expect(chips()).toEqual(["main.ts"]);
    await press("Enter");
    await settled();
    expect(submit).toHaveBeenCalledWith([{ type: "text", text: "look at @main.ts  please" }, { type: "link", uri: "file:///tree/src/main.ts", name: "main.ts" }], { queue: false });
    expect(chips()).toEqual([]);
  });

  it("opens a PDF at the page of what was added (WB-17)", () => {
    const thread = { id: "pages", agentName: "Scripted", steers: signal(false), status: signal("idle"), mode: signal("ask"), commands: signal([]), choices: signal([]), usage: signal({}), decidesItself: signal(false) } as unknown as AgentSession;
    attach(thread, [{ kind: "pages", path: "/work/spec.pdf", pages: { start: 3, end: 4 }, text: "a passage" }]);
    act(() => render(<Composer thread={thread} />, root));
    expect(chips()).toEqual(["spec.pdf, pp. 3–4"]);
    act(() => root.querySelector<HTMLElement>("button.agent-chip-name")!.click());
    expect(openPath).toHaveBeenCalledWith("/work/spec.pdf", undefined, { page: 3 });
  });

  it("shows what was added from a video, sends it with its time, and opens the video there (WB-18)", async () => {
    const submit = vi.fn(async () => undefined);
    const thread = { id: "frames", agentName: "Scripted", submit, steers: signal(false), status: signal("idle"), mode: signal("ask"), commands: signal([]), choices: signal([]), usage: signal({}), decidesItself: signal(false), placeOf: async (path: string) => path.replace("/work/", "/tree/") } as unknown as AgentSession;
    attach(thread, [{ kind: "frame", path: "/work/demo.mp4", time: 12.4, mimeType: "image/png", data: "AAAA" }]);
    act(() => render(<Composer thread={thread} />, root));
    expect(chips()).toEqual(["demo.mp4, 0:12.4"]);
    expect(root.querySelector<HTMLImageElement>(".agent-chip img")!.src).toBe("data:image/png;base64,AAAA");
    act(() => root.querySelector<HTMLElement>("button.agent-chip-name")!.click());
    expect(openPath).toHaveBeenCalledWith("/work/demo.mp4", undefined, expect.objectContaining({ time: 12.4 }));
    await type("what is this");
    await press("Enter");
    await settled();
    expect(submit).toHaveBeenCalledWith([{ type: "text", text: "what is this" }, { type: "image", mimeType: "image/png", data: "AAAA" }, { type: "link", uri: "file:///tree/demo.mp4#t=12.4", name: "demo.mp4 at 0:12.4" }], { queue: false });
  });

  it("keeps all of it if the agent cannot take it, and removes with Backspace", async () => {
    const submit = vi.fn(async () => Promise.reject(new Error("Scripted does not take pictures.")));
    const thread = { id: "refused", agentName: "Scripted", submit, steers: signal(false), status: signal("idle"), mode: signal("ask"), commands: signal([]), choices: signal([]), usage: signal({}), decidesItself: signal(false), placeOf: async (path: string) => path.replace("/work/", "/tree/") } as unknown as AgentSession;
    attach(thread, [{ kind: "image", name: "a.png", mimeType: "image/png", data: "AAAA" }]);
    act(() => render(<Composer thread={thread} />, root));
    await press("Enter");
    await settled();
    expect(notifications.warn).toHaveBeenCalledWith("Scripted does not take pictures.");
    expect(chips()).toEqual(["a.png"]);
    await press("Backspace");
    expect(chips()).toEqual([]);
  });
});
