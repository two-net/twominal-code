// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Vim mode in the workbench's own editors: real Monaco, files in memory.
import { h, render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = new Map<string, string>();
let clipboard = "";
const bytes = (text: string) => new TextEncoder().encode(text);
const stat = (path: string) => ({ kind: "file", size: disk.get(path)!.length, mtime: 1, readonly: false, symlink: false });
const missing = { code: "ENOENT", message: "No such file" };

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string, args: Record<string, string> & Uint8Array, options?: { headers: Record<string, string> }) => {
    if (command === "fs_write") {
      const path = decodeURIComponent(options!.headers["x-path"]);
      disk.set(path, new TextDecoder().decode(args));
      return stat(path);
    }
    if (command === "fs_stat" || command === "fs_read") {
      if (!disk.has(args.path)) throw missing;
      return command === "fs_stat" ? stat(args.path) : bytes(disk.get(args.path)!).buffer;
    }
    return command === "recent_list" ? [] : undefined;
  },
}));
// It measures text, which needs a canvas.
vi.mock("../../editor-core/fontProbe", () => ({ isFontAvailable: () => true, rendersDifferently: () => false }));
/** Answers later than the next key comes. */
const later = () => new Promise((resolve) => setTimeout(resolve, 5));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: async () => (await later(), clipboard),
  writeText: async (text: string) => (await later(), void (clipboard = text)),
}));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

Object.assign(window, { __TAURI_INTERNALS__: { metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
const { setProduct } = await import("../product");
setOS("macos");
setProduct({ paths: { homeDir: "/home", userDir: "/user" }, target: null } as never);
const { commandService, startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { configuration } = await import("../config/configuration");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings(configuration);
const { monaco, startMonaco } = await import("../../editor-core/monaco");
const { editors, inputFile } = await import("../editor/editors");
const { EditorArea } = await import("../editor/EditorArea");
const { startEditors } = await import("../editor/editorContribution");
const { statusbarItems } = await import("../statusbar/statusbar");
const { startEditorHistory } = await import("../editor/history");
const { startVim, vimReady } = await import("./vimContribution");
const { controllerOf } = await import("./controller");
const { registerCommand } = await import("../commands");

const root = document.createElement("div");
document.body.append(root);
startMonaco(() => editors.activeCodeEditor() ?? null);
startEditors();
startEditorHistory();
startVim();
render(h(EditorArea, {}), root);

async function settings(values: object): Promise<void> {
  disk.set("/user/settings.json", JSON.stringify({ "editor.minimap.enabled": false, "editor.stickyScroll.enabled": false, "editor.overviewRulerLanes": 0, "twominal.vim.enabled": true, ...values }));
  await configuration.loadUser("/user/settings.json");
  await settled();
}

/** Until effects, file access and the clipboard are done. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 30));
  await vimReady();
}

const editor = () => editors.activeCodeEditor()!;
const controller = () => controllerOf(editor())!;
const text = () => editor().getModel()!.getValue();
const cursor = () => [editor().getPosition()!.lineNumber, editor().getPosition()!.column];
const status = (id: string) => statusbarItems.peek().find((i) => i.id === id)?.text;

async function open(path: string, content?: string): Promise<void> {
  if (content !== undefined) disk.set(path, content);
  await editors.openFile(path, { preview: false });
  await settled();
  editor().focus();
}

type Context = { createKey(key: string, value: boolean): unknown };
const contextOf = (e: object) => (e as { contextKeyService: Context }).contextKeyService;

const NAMES: Record<string, string> = { CR: "Enter", Esc: "Escape", BS: "Backspace", Space: " ", Tab: "Tab", Left: "ArrowLeft" };

/** Presses keys as the keyboard does: an event first, and the text if nobody took it. */
function press(keys: string, target: () => HTMLElement = () => document.activeElement as HTMLElement): void {
  for (const key of keys.match(/<[\w-]+>|[\s\S]/g) ?? []) {
    const [, ctrl, name] = /^<(C-)?(\w+)>$/.exec(key) ?? [undefined, undefined, key];
    const value = NAMES[name!] ?? name!;
    const element = target();
    const event = new KeyboardEvent("keydown", { key: value, ctrlKey: !!ctrl, bubbles: true, cancelable: true });
    if (!element.dispatchEvent(event) || ctrl) continue;
    if (element instanceof HTMLInputElement) {
      if (value.length === 1) element.value += value;
      element.dispatchEvent(new KeyboardEvent("keyup", { key: value, bubbles: true }));
    } else if (value === "Enter") editor().trigger("keyboard", "type", { text: "\n" });
    else if (value === "Backspace") editor().trigger("keyboard", "deleteLeft", {});
    // As Monaco's text area does.
    else if (value.length === 1) void commandService().executeCommand("type", { text: value });
  }
}

beforeEach(async () => {
  await settings({});
  clipboard = "";
});
afterEach(async () => {
  for (const group of editors.groups.peek()) await editors.close(group, group.editors.peek(), async () => true);
  while (editors.groups.peek().length > 1) editors.removeGroup(editors.groups.peek().at(-1)!);
  await settled();
});

describe("modes", () => {
  it("edits, and shows the mode in the status bar, the cursor and a context key (VIM-2, VIM-7)", async () => {
    await open("/a.txt", "one two\nthree");
    expect(status("status.vim.mode")).toBe("NORMAL");
    expect(editor().getRawOptions().cursorStyle).toBe("block");
    press("2d");
    expect([status("status.vim.mode"), status("status.vim.keys")]).toEqual(["OPERATOR PENDING", "2d"]);
    press("<Esc>cw");
    expect([status("status.vim.mode"), status("status.vim.keys"), editor().getRawOptions().cursorStyle]).toEqual(["INSERT", undefined, "line"]);
    press("new<Esc>");
    expect(text()).toBe("new two\nthree");
    press("V");
    expect(status("status.vim.mode")).toBe("VISUAL LINE");
    press("<Esc>R");
    expect([status("status.vim.mode"), editor().getRawOptions().cursorStyle]).toEqual(["REPLACE", "underline"]);
    press("<Esc>qa");
    expect(status("status.vim.mode")).toBe("NORMAL · recording @a");
    press("q");
  });

  it("is off when it is turned off, with the file open, and on again (VIM-1)", async () => {
    await open("/a.txt", "one");
    press("x");
    expect(text()).toBe("ne");
    await settings({ "twominal.vim.enabled": false });
    expect([status("status.vim.mode"), editor().getRawOptions().cursorStyle, controllerOf(editor())]).toEqual([undefined, "line", undefined]);
    press("x");
    expect(text()).toBe("xne");
    await settings({});
    press("x");
    expect(text()).toBe("xe");
    // The command writes the setting. On is the default (A3), so only off needs an entry.
    const written = () => JSON.parse(disk.get("/user/settings.json")!) as Record<string, unknown>;
    await commandService().executeCommand("twominal.vim.toggle");
    await settled();
    expect([controllerOf(editor()), written()["twominal.vim.enabled"]]).toEqual([undefined, false]);
    await commandService().executeCommand("twominal.vim.toggle");
    await settled();
    expect(["twominal.vim.enabled" in written(), controller().mode]).toEqual([false, "normal"]);
  });

  it("goes back to Normal mode with another tab, and repeats the last change there", async () => {
    await open("/a.txt", "one");
    await open("/b.txt", "two");
    press("ix");
    await open("/a.txt");
    expect(controller().mode).toBe("normal");
    press(".");
    expect(text()).toBe("xone");
    await open("/b.txt");
    expect([controller().mode, text()]).toEqual(["normal", "xtwo"]);
  });

  it("does not select what a search result opens", async () => {
    disk.set("/a.txt", "one two");
    await editors.openFile("/a.txt", { selection: { startLineNumber: 1, startColumn: 5, endLineNumber: 1, endColumn: 8 } } as never);
    await settled();
    expect([controller().mode, cursor()]).toEqual(["normal", [1, 5]]);
  });

  it("is Normal after the find widget, with the cursor at what it found", async () => {
    await open("/a.txt", "one two");
    const widget = document.createElement("input");
    root.append(widget);
    contextOf(editor()).createKey("findWidgetVisible", true);
    widget.focus();
    editor().setSelection(new monaco.Selection(1, 5, 1, 8));
    editor().focus();
    await settled();
    expect([controller().mode, cursor()]).toEqual(["normal", [1, 5]]);
    contextOf(editor()).createKey("findWidgetVisible", false);
    widget.remove();
  });

  it("goes back from jumps, however short, and to the file before", async () => {
    await open("/a.txt", "one");
    await open("/b.txt", "1\n2\n3\n4");
    press("jG");
    expect(cursor()).toEqual([4, 1]);
    press("<C-o>");
    await settled();
    expect(cursor()).toEqual([2, 1]);
    press("<C-i>");
    await settled();
    expect(cursor()).toEqual([4, 1]);
    press("<C-o>");
    await settled();
    press("<C-o>");
    await settled();
    expect(text()).toBe("one");
  });

  it("keeps the cursor on a character after something else moved it", async () => {
    await open("/a.txt", "one\n");
    editor().setPosition({ lineNumber: 1, column: 4 });
    await settled();
    expect(cursor()).toEqual([1, 3]);
  });
});

describe("text that does not come as keys", () => {
  const run = (id: string, args: object = {}) => void commandService().executeCommand(id, args);

  it("is keys in Normal mode, once it is composed", async () => {
    await open("/a.txt", "one é two é");
    press("f");
    run("compositionStart");
    run("compositionType", { text: "´", replacePrevCharCnt: 0, replaceNextCharCnt: 0, positionDelta: 0 });
    run("replacePreviousChar", { text: "é", replaceCharCnt: 1 });
    run("compositionEnd");
    expect([text(), cursor()]).toEqual(["one é two é", [1, 5]]);
  });

  it("is text in Insert mode", async () => {
    await open("/a.txt", "");
    press("i");
    run("compositionStart");
    run("compositionType", { text: "´", replacePrevCharCnt: 0, replaceNextCharCnt: 0, positionDelta: 0 });
    run("replacePreviousChar", { text: "é", replaceCharCnt: 1 });
    run("compositionEnd");
    press("<Esc>");
    expect(text()).toBe("é");
  });

  it("is pasted in every mode, which stays", async () => {
    await open("/a.txt", "one two");
    run("paste", { text: "12" });
    expect([text(), controller().mode]).toEqual(["12one two", "normal"]);
    press("wve");
    run("paste", { text: "x" });
    expect([text(), controller().mode]).toEqual(["12one x", "normal"]);
  });
});

describe("what extensions offer", () => {
  it("has keys as in Vim, in Normal and Visual mode (VIM-8)", async () => {
    await open("/a.txt", "one two\none");
    const ran: string[] = [];
    const { executeCommand } = commandService();
    const listening = vi.spyOn(commandService(), "executeCommand").mockImplementation((id, ...args) => (/^editor\.action\./.test(id) && ran.push(id), executeCommand.call(commandService(), id, ...args)));
    const pressed = async (keys: string) => {
      ran.length = 0;
      press(keys);
      await settled();
      return ran.slice();
    };
    try {
      for (const [keys, command] of [
        ["gd", "editor.action.revealDefinition"],
        ["gD", "editor.action.revealDeclaration"],
        ["K", "editor.action.showHover"],
        ["gra", "editor.action.quickFix"],
        ["grn", "editor.action.rename"],
        ["grr", "editor.action.goToReferences"],
        ["gri", "editor.action.goToImplementation"],
      ]) expect(await pressed(keys!), keys).toEqual([command]);
      expect([text(), controller().mode]).toEqual(["one two\none", "normal"]);
      expect(await pressed("vgra")).toEqual(["editor.action.quickFix"]);
    } finally {
      listening.mockRestore();
      press("<Esc>");
    }
  });

  it("completes in Insert mode, with what a language's provider knows (VIM-8)", async () => {
    await open("/a.txt", "");
    const provided = monaco.languages.registerCompletionItemProvider("*", {
      provideCompletionItems: (model, at) => {
        const { startColumn, endColumn } = model.getWordUntilPosition(at);
        const range = new monaco.Range(at.lineNumber, startColumn, at.lineNumber, endColumn);
        return { suggestions: ["another", "answer"].map((label) => ({ label, insertText: label, kind: monaco.languages.CompletionItemKind.Text, range })) };
      },
    });
    const shown = () => (contextOf(editor()) as unknown as { getContextKeyValue(key: string): unknown }).getContextKeyValue("suggestWidgetVisible");
    try {
      press("ian<C-n>");
      await vi.waitFor(() => expect(shown()).toBe(true), { timeout: 5000 });
      press("<C-n>");
      await settled();
      press("<C-y>");
      await settled();
      expect([text(), controller().mode]).toEqual(["answer", "insert"]);
    } finally {
      provided.dispose();
      press("<Esc>");
    }
  });

  it("is what a language's provider says: gd goes there, and Vim goes on from it (VIM-8)", async () => {
    await open("/a.txt", "use it\n\nthe place");
    const uri = editor().getModel()!.uri;
    const provided = monaco.languages.registerDefinitionProvider("*", { provideDefinition: () => ({ uri, range: new monaco.Range(3, 5, 3, 10) }) });
    try {
      press("gd");
      await vi.waitFor(() => expect(cursor()).toEqual([3, 5]));
      press("cwend<Esc>");
      expect([text(), controller().mode]).toEqual(["use it\n\nthe end", "normal"]);
    } finally {
      provided.dispose();
    }
  });
});

describe("the clipboard", () => {
  it("is the registers + and *, and keys typed while it answers wait (VIM-5)", async () => {
    await open("/a.txt", "one\ntwo");
    press('"+yyj"+pIx<Esc>');
    await settled();
    expect([clipboard, text()]).toEqual(["one\n", "one\ntwo\nxone"]);
    clipboard = "new";
    press('gg0"*P');
    await settled();
    expect(text()).toBe("newone\ntwo\nxone");
    press('A<C-r>+!<Esc>');
    await settled();
    expect(text()).toBe("newonenew!\ntwo\nxone");
  });

  it("is used without a name only if the setting says so", async () => {
    await open("/a.txt", "one two");
    clipboard = "before";
    press("yiwP");
    await settled();
    expect([clipboard, text()]).toEqual(["before", "oneone two"]);
    await settings({ "twominal.vim.useSystemClipboard": true });
    press("wyiw0P");
    await settled();
    expect([clipboard, text()]).toEqual(["two", "twooneone two"]);
    clipboard = "xy";
    press("P");
    await settled();
    expect(text()).toContain("xy");
  });
});

describe("mappings", () => {
  it("run commands and keys, in each mode (VIM-9)", async () => {
    const run = vi.fn();
    registerCommand({ id: "test.run", title: "Run", run });
    await settings({
      "twominal.vim.leader": "<Space>",
      "twominal.vim.keymap": {
        normal: { "<leader>r": { command: "test.run", args: 7 }, "<leader>d": "ddp", Q: ":s/o/0/g<CR>" },
        visual: { "<leader>r": [{ command: "test.run" }, { command: "test.run", args: 2 }] },
        insert: { jk: "<Esc>" },
      },
    });
    await open("/a.txt", "one oo\ntwo");
    press("<Space>r");
    await settled();
    expect(run.mock.calls.at(-1)).toEqual([7]);
    press("Q");
    expect(text()).toBe("0ne 00\ntwo");
    press("gg<Space>d");
    expect(text()).toBe("two\n0ne 00");
    press("v<Space>r<Esc>");
    await settled();
    expect(run).toHaveBeenCalledTimes(3);
    press("ggIa jb jk");
    expect([text(), controller().mode]).toEqual(["a jb two\n0ne 00", "normal"]);
    press("x");
    expect(text()).toBe("a jbtwo\n0ne 00");
  });

  it("leaves keys to the workbench", async () => {
    await settings({ "twominal.vim.handleKeys": { "<C-d>": false } });
    await open("/a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9");
    press("<C-d>");
    expect(cursor()).toEqual([1, 1]);
    press("<C-f>");
    expect(cursor()).not.toEqual([1, 1]);
  });
});

describe("the command line", () => {
  const dialog = () => root.querySelector<HTMLElement>(".vim-dialog");

  /** Types a command, and waits for what it does. */
  async function ex(command: string): Promise<void> {
    press(`:${command}<CR>`);
    await settled();
  }

  it("opens over the editor, keeps its history and gives the keyboard back", async () => {
    await open("/a.txt", "one one\none");
    await ex("%s/one/two/g");
    expect(text()).toBe("two two\ntwo");
    press(":");
    const input = dialog()!.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    press("<C-p>");
    expect(input.value).toBe("%s/one/two/g");
    press("<C-w>");
    expect(input.value).toBe("%s/one/two/");
    press("<Esc>");
    expect(dialog()).toBeNull();
    press("x");
    expect(text()).toBe("two two\nwo");
  });

  it("asks about each match of :s///c, and ends in Normal mode", async () => {
    await open("/a.txt", "a b a b a");
    press(":s/a/x/gc<CR>");
    expect([status("status.vim.mode"), dialog()?.textContent]).toEqual(["NORMAL", expect.stringContaining("y/n/a/q/l")]);
    press("yny");
    expect(text()).toBe("x b a b x");
    expect([dialog()?.textContent, controller().mode, status("status.vim.mode"), status("status.vim.keys")]).toEqual(["Found 3 matches for pattern: /a/im", "normal", "NORMAL", undefined]);
    // One that finds nothing leaves nothing behind.
    press(":s/z/x/c<CR>v");
    expect(controller().mode).toBe("visual");
    press("<Esc>");
  });

  it("saves, and closes only what is saved (VIM-6)", async () => {
    await open("/a.txt", "one");
    await open("/b.txt", "two");
    press("x");
    await ex("q");
    expect(dialog()?.textContent).toContain("E37");
    await ex("wq");
    expect(disk.get("/b.txt")).toBe("wo");
    expect(inputFile(editors.activeInput!)?.path).toBe("/a.txt");
    press("x");
    await ex("q!");
    expect([editors.activeInput, disk.get("/a.txt")]).toEqual([undefined, "one"]);
  });

  it("writes to other files, and over them only with !", async () => {
    await open("/work/a.txt", "one");
    disk.set("/work/b.txt", "old");
    await ex("w b.txt");
    expect([disk.get("/work/b.txt"), dialog()?.textContent]).toEqual(["old", "E13: File exists (add ! to override)"]);
    await ex("w! b.txt");
    expect(disk.get("/work/b.txt")).toBe("one");
    await ex("w ~/c.txt");
    expect([disk.get("/home/c.txt"), inputFile(editors.activeInput!)?.path]).toEqual(["one", "/work/a.txt"]);
  });

  it("opens, goes back to what is saved, and moves between tabs (VIM-6)", async () => {
    await open("/work/a.txt", "one");
    disk.set("/work/b.txt", "two");
    await ex("e b.txt");
    expect(text()).toBe("two");
    press("x");
    await ex("e");
    expect(text()).toBe("wo");
    await ex("e!");
    expect(text()).toBe("two");
    await ex("bp");
    expect(text()).toBe("one");
    await ex("bn");
    expect(text()).toBe("two");
    await ex("bd");
    expect(text()).toBe("one");
  });

  it("splits and closes groups (VIM-6)", async () => {
    // A new group has the keyboard once it is drawn, which takes as long as it takes.
    const focused = () => vi.waitFor(() => expect(editor().hasTextFocus()).toBe(true), { timeout: 5000 });
    await open("/work/a.txt", "one");
    disk.set("/work/b.txt", "two");
    await ex("vs b.txt");
    await focused();
    expect([editors.groups.peek().length, text(), controller().mode]).toEqual([2, "two", "normal"]);
    press("x");
    await ex("sp");
    await focused();
    expect([editors.groups.peek().length, text()]).toEqual([3, "wo"]);
    press("x");
    expect(text()).toBe("o");
    await ex("qa");
    expect(editors.groups.peek().flatMap((g) => g.editors.peek()).length).toBe(3);
    await ex("qa!");
    expect(editors.groups.peek().flatMap((g) => g.editors.peek()).length).toBe(0);
  });

  it("saves and closes with ZZ, and waits with the keys after it", async () => {
    await open("/a.txt", "one");
    await open("/b.txt", "two");
    press("xZZx");
    await settled();
    expect([disk.get("/b.txt"), text()]).toEqual(["wo", "ne"]);
  });
});

describe("the language", () => {
  it("formats with =, and the keys after it wait", async () => {
    const provider = monaco.languages.registerDocumentRangeFormattingEditProvider("plaintext", {
      async provideDocumentRangeFormattingEdits(_model, range) {
        await later();
        return [{ range: new monaco.Range(range.startLineNumber, 1, range.startLineNumber, 1), text: "  " }];
      },
    });
    await open("/a.txt", "one\ntwo");
    press("==x");
    await settled();
    expect(text()).toBe("  ne\ntwo");
    provider.dispose();
  });
});
