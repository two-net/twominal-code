// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const system = vi.hoisted(() => ({ text: "", files: [] as string[] }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  // It fails where there is no text.
  readText: async () => (system.text ? system.text : Promise.reject(new Error("no text"))),
  writeText: async (text: string) => void (system.text = text),
  writeImage: async () => undefined,
}));
vi.mock("../platform/ipc", async (original) => ({ ...(await original<object>()), clipboardFiles: async () => system.files, clipboardSetFiles: async (files: string[]) => void (system.files = files) }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
document.queryCommandSupported = () => true;

const { setOS } = await import("../base/os");
setOS("macos");
const { monaco } = await import("../editor-core/monaco");
const { startServices } = await import("./services");
const { clipboardService, startClipboard } = await import("./clipboard");
startServices({ clipboardService });
startClipboard();
const { executeCommand, registerCommand } = await import("./commands");

/** Whether the page may use the clipboard itself, as it may right after a key. */
let allowed = false;
let field: HTMLInputElement;
beforeEach(() => {
  Object.assign(system, { text: "from elsewhere", files: [] });
  allowed = false;
  document.execCommand = (command: string, _ui?: boolean, value?: string) => {
    if (command === "copy" || command === "cut") return allowed && document.activeElement!.dispatchEvent(new Event(command, { bubbles: true }));
    if (command === "insertText" || command === "delete") field.setRangeText(value ?? "", field.selectionStart!, field.selectionEnd!, "end");
    return true;
  };
  field = document.body.appendChild(document.createElement("input"));
  field.value = "one two";
  field.focus();
  field.setSelectionRange(0, 3);
});
afterEach(() => field.remove());

describe("the commands of the clipboard", () => {
  it("paste what the system has into a field", async () => {
    await executeCommand("editor.action.clipboardPasteAction");
    expect(field.value).toBe("from elsewhere two");
    system.text = "";
    await executeCommand("editor.action.clipboardPasteAction");
    expect(field.value).toBe("from elsewhere two");
  });

  it("copy and cut where the page may not", async () => {
    await executeCommand("editor.action.clipboardCopyAction");
    expect([system.text, field.value]).toEqual(["one", "one two"]);
    field.setSelectionRange(3, 7);
    await executeCommand("editor.action.clipboardCutAction");
    expect([system.text, field.value]).toEqual([" two", "one"]);
  });

  it("leave it to the page where it may", async () => {
    allowed = true;
    await executeCommand("editor.action.clipboardCopyAction");
    expect(system.text).toBe("from elsewhere");
  });

  it("copy nothing of a password, and nothing if nothing is selected", async () => {
    field.setSelectionRange(0, 0);
    await executeCommand("editor.action.clipboardCopyAction");
    field.type = "password";
    field.select();
    await executeCommand("editor.action.clipboardCopyAction");
    expect(system.text).toBe("from elsewhere");
  });

  it("have a terminal paste by itself", async () => {
    const pasted = vi.fn();
    registerCommand({ id: "workbench.action.terminal.paste", title: "Paste", run: pasted });
    const terminal = document.body.appendChild(document.createElement("div"));
    terminal.className = "xterm";
    terminal.append(field);
    field.focus();
    await executeCommand("editor.action.clipboardPasteAction");
    expect(pasted).toHaveBeenCalledOnce();
    expect(field.value).toBe("one two");
    terminal.remove();
  });
});

it("keeps texts of other kinds to itself", async () => {
  await clipboardService.writeText("secret", "selection");
  await clipboardService.writeFindText("needle");
  expect(system.text).toBe("from elsewhere");
  expect([await clipboardService.readText("selection"), await clipboardService.readText("other"), await clipboardService.readFindText()]).toEqual(["secret", "", "needle"]);
});

it("has the files of the system", async () => {
  expect(await clipboardService.hasResources()).toBe(false);
  await clipboardService.writeResources([monaco.Uri.file("/a/ü b.txt")]);
  expect(system.files).toEqual(["/a/ü b.txt"]);
  expect((await clipboardService.readResources()).map(String)).toEqual([monaco.Uri.file("/a/ü b.txt").toString()]);
});
