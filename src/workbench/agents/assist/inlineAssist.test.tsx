// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reply } from "../../../agent-host/assist";
import type { Part } from "../../../agent-host/assistText";

/** A conversation whose answers the test gives. */
function fakeSession(agentId: string) {
  let answer: ((reply: Reply | undefined) => void) | undefined;
  return {
    agentId,
    agentName: agentId === "a" ? "Agent A" : "Agent B",
    status: signal("idle"),
    problem: signal<unknown>(undefined),
    activity: signal(""),
    decidesItself: signal(false),
    changed: signal<string[]>([]),
    start: vi.fn(async () => undefined),
    ask: vi.fn((_part: Part, _request: string) => new Promise<Reply | undefined>((resolve) => (answer = resolve))),
    cancel: vi.fn(() => answer?.(undefined)),
    close: vi.fn(),
    answer: async (reply: Reply | undefined) => {
      answer!(reply);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}
type Fake = ReturnType<typeof fakeSession>;
const world = vi.hoisted(() => ({ sessions: [] as unknown[], update: vi.fn(async () => undefined), setting: "", editor: undefined as unknown, info: vi.fn(), openPage: vi.fn(), symbols: [] as unknown[] }));
const ready = signal([
  { id: "a", name: "Agent A" },
  { id: "b", name: "Agent B" },
]);
vi.mock("../agentsService", () => ({
  agentHost: () => ({
    catalog: { ready },
    threads: signal([]),
    assist: (id: string) => {
      const session = fakeSession(id);
      world.sessions.push(session);
      return session;
    },
  }),
  shownThread: signal(undefined),
  openAgentsPage: world.openPage,
  signInToAgent: vi.fn(async () => undefined),
}));
vi.mock("../parts", () => ({ ExactText: ({ text }: { text: string }) => text, OfflineNote: () => null, OfflineReason: () => null }));
vi.mock("../review/inlineDiff", () => ({ InlineDiff: class {} }));
vi.mock("../../config/configuration", () => ({ configuration: { update: world.update } }));
vi.mock("../../config/settingValue", () => ({ settingValue: () => world.setting }));
vi.mock("../../editor/editors", () => ({ editors: { activeCodeEditor: () => world.editor, groups: { value: [], peek: () => [] } } }));
vi.mock("../../editor/activeEditor", () => ({ activeEditorTick: { value: 0 }, trackActiveEditor: () => undefined }));
vi.mock("../../notifications/notifications", () => ({ notifications: { info: world.info, error: vi.fn() } }));
vi.mock("../../keybindings/defaults", () => ({ keybindingLabel: () => undefined }));
vi.mock("../../context", () => ({ createContextKey: () => ({ set: () => undefined }) }));
vi.mock("../../quickinput/editorQuickAccess", () => ({ documentSymbols: async () => world.symbols }));
vi.mock("../../workspace", () => ({ workspaceFolders: { peek: () => [{ path: "/work" }] } }));
vi.mock("../../../platform/ipc", () => ({ errorMessage: String }));
vi.mock("../../../editor-core/textFiles", () => ({ textFiles: { files: { peek: () => [] } } }));
vi.mock("../../../editor-core/monaco", async () => ({ monaco: await import("monaco-editor/editor/editor.api") }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

const { monaco } = await import("../../../editor-core/monaco");
const { assists, linesOfSelection, startInlineAssist, symbolAround } = await import("./inlineAssist");
const { AssistBox, stateOf } = await import("./AssistBox");

const TEXT = "one\ntwo\nthree\nfour\n";
let model: import("monaco-editor").editor.ITextModel;
let selection: InstanceType<typeof monaco.Selection>;
let root: HTMLElement;
/** As much of an editor as is needed; edits go to the model. */
function fakeEditor() {
  return {
    getModel: () => model,
    getOption: () => false,
    getSelection: () => selection,
    pushUndoStop: () => model.pushStackElement(),
    executeEdits: (_source: string, edits: import("monaco-editor").editor.IIdentifiedSingleEditOperation[]) => model.pushEditOperations([], edits, () => null),
    getPosition: () => ({ lineNumber: 2, column: 1 }),
    setPosition: vi.fn(),
    revealPositionInCenterIfOutsideViewport: vi.fn(),
    focus: vi.fn(),
  };
}
let editor: ReturnType<typeof fakeEditor>;
const session = () => world.sessions.at(-1) as Fake;
const open = async () => {
  await startInlineAssist();
  return assists.value.get(model)!;
};
const ask = (assist: Awaited<ReturnType<typeof open>>, text: string) => {
  assist.text.value = text;
  return assist.send();
};

beforeEach(() => {
  vi.useFakeTimers();
  world.sessions = [];
  world.setting = "";
  world.symbols = [];
  world.info.mockClear();
  world.update.mockClear();
  model = monaco.editor.createModel(TEXT, "plaintext", monaco.Uri.file("/work/a.txt"));
  selection = new monaco.Selection(2, 1, 2, 4);
  editor = fakeEditor();
  world.editor = editor;
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
  model.dispose();
  expect(assists.value.size).toBe(0);
  vi.useRealTimers();
});

describe("which lines it is about", () => {
  it("are those with something selected in them", () => {
    expect(linesOfSelection(new monaco.Range(2, 3, 4, 2))).toEqual({ start: 2, end: 4 });
    expect(linesOfSelection(new monaco.Range(2, 1, 4, 1))).toEqual({ start: 2, end: 3 });
    expect(linesOfSelection(new monaco.Range(2, 1, 2, 1))).toEqual({ start: 2, end: 2 });
  });

  it("are the function that the cursor is in", async () => {
    const symbol = (start: number, end: number) => ({ range: new monaco.Range(start, 1, end, 1) });
    const symbols = [symbol(1, 900), symbol(10, 30), symbol(12, 20), symbol(14, 14)];
    expect(symbolAround(symbols, 14)).toEqual({ start: 12, end: 20 });
    expect(symbolAround(symbols, 500)).toBeUndefined();
    world.symbols = [symbol(1, 3)];
    selection = new monaco.Selection(2, 2, 2, 2);
    expect((await open()).lines.value).toEqual({ start: 1, end: 3 });
    // An empty line is one to write in.
    assists.value.get(model)!.close();
    selection = new monaco.Selection(5, 1, 5, 1);
    world.symbols = [symbol(1, 5)];
    expect((await open()).lines.value).toEqual({ start: 5, end: 5 });
  });
});

describe("inline assist (AP-8)", () => {
  it("changes the file only when the user accepts, as one step to undo", async () => {
    const assist = await open();
    expect(session().start).toHaveBeenCalled();
    const asking = ask(assist, "in German");
    expect([assist.busy.value, assist.text.value]).toEqual([true, ""]);
    expect(session().ask.mock.calls[0]).toMatchObject([{ text: TEXT, start: 2, end: 2, language: "plaintext" }, "in German"]);
    await session().answer({ text: "ONE\nzwei\nthree\nfour\n", said: "" });
    await asking;
    expect(model.getValue()).toBe(TEXT);
    expect(assist.hunks.value).toMatchObject([{ originalStart: 0, originalLength: 2, added: ["ONE", "zwei"] }]);
    expect(stateOf(assist)).toBe("1 change, also outside the marked lines");
    assist.accept(editor as never);
    expect(model.getValue()).toBe("ONE\nzwei\nthree\nfour\n");
    expect([assists.value.size, session().close.mock.calls.length, editor.focus.mock.calls.length]).toEqual([0, 1, 1]);
    await model.undo();
    expect(model.getValue()).toBe(TEXT);
  });

  it("keeps the line ends of the file", async () => {
    model.setValue("one\r\ntwo\r\n");
    const assist = await open();
    const asking = ask(assist, "more");
    expect(session().ask.mock.calls[0][0].text).toBe("one\ntwo\n");
    await session().answer({ text: "one\n2\n2\n", said: "" });
    await asking;
    assist.accept(editor as never);
    expect(model.getValue()).toBe("one\r\n2\r\n2\r\n");
  });

  it("keeps what the user typed meanwhile", async () => {
    const assist = await open();
    const asking = ask(assist, "louder");
    model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "zero\n" }, { range: new monaco.Range(4, 1, 4, 5), text: "mine" }]);
    expect(assist.lines.value).toEqual({ start: 3, end: 3 });
    await session().answer({ text: "one\nTWO\nthree\nFOUR\n", said: "" });
    await asking;
    expect(stateOf(assist)).toBe("1 change; 1 left out, where you changed the text");
    assist.accept(editor as never);
    expect(model.getValue()).toBe("zero\none\nTWO\nthree\nmine\n");
  });

  it("gives the words back when it is stopped or fails", async () => {
    const assist = await open();
    const asking = ask(assist, "first");
    assist.stop();
    await asking;
    expect([assist.busy.value, assist.text.value, session().cancel.mock.calls.length]).toEqual([false, "first", 1]);
    const again = ask(assist, "second");
    await session().answer(undefined);
    await again;
    expect([assist.busy.value, assist.text.value, assist.proposal.value]).toEqual([false, "second", undefined]);
    assist.close();
  });

  it("begins again with another agent, and keeps the choice", async () => {
    const assist = await open();
    const asking = ask(assist, "first");
    const before = session();
    assist.useAgent("b");
    await asking;
    expect(before.close).toHaveBeenCalled();
    expect([session().agentId, assist.text.value, assist.proposal.value]).toEqual(["b", "first", undefined]);
    expect(world.update).toHaveBeenCalledWith("twominal.inlineAssist.agent", "b");
    assist.close();
    world.setting = "b";
    const next = await open();
    expect(session().agentId).toBe("b");
    next.focus.value = false;
    // There is one box in a file.
    await startInlineAssist();
    expect([assists.value.get(model), next.focus.value, world.sessions.length]).toEqual([next, true, 3]);
    next.close();
  });

  it("is over when the file is closed", async () => {
    await open();
    model.dispose();
    expect(session().close).toHaveBeenCalled();
    expect(assists.value.size).toBe(0);
    model = monaco.editor.createModel("");
  });

  it("needs an agent", async () => {
    const all = ready.value;
    ready.value = [];
    await startInlineAssist();
    expect([assists.value.size, world.openPage.mock.calls.length]).toEqual([0, 1]);
    ready.value = all;
  });
});

describe("the box", () => {
  const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label);

  it("asks with Enter, says what the agent says, and accepts", async () => {
    const assist = await open();
    act(() => render(<AssistBox assist={assist} editor={editor as never} />, root));
    const input = root.querySelector("textarea")!;
    expect(input.getAttribute("aria-label")).toBe("What to change in line 2");
    expect(button("Accept")).toBeUndefined();
    const press = (key: string, more: KeyboardEventInit = {}) => act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
    act(() => {
      input.value = "in German";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press("Enter", { isComposing: true });
    press("Enter", { shiftKey: true });
    expect(session().ask).not.toHaveBeenCalled();
    press("Enter");
    act(() => void (session().activity.value = "Reading b.txt"));
    expect(root.querySelector(".inline-assist-state")!.textContent).toBe("Reading b.txt…");
    expect(button("Stop")).toBeDefined();
    await act(() => session().answer({ text: "one\nzwei\nthree\nfour\n", said: "There." }));
    expect(root.querySelector(".inline-assist-state")!.textContent).toBe("1 change");
    expect(root.textContent).toContain("There.");
    press("ArrowUp");
    expect(input.value).toBe("in German");
    act(() => button("Accept")!.click());
    expect(model.getValue()).toBe("one\nzwei\nthree\nfour\n");
  });

  it("says when the agent changed files itself, or cannot be used", async () => {
    const assist = await open();
    act(() => render(<AssistBox assist={assist} editor={editor as never} />, root));
    act(() => {
      session().changed.value = ["/work/b.txt"];
      session().status.value = "error";
      session().problem.value = { kind: "signIn", message: "Agent A is not signed in." };
    });
    const alerts = [...root.querySelectorAll("[role=alert]")].map((alert) => alert.textContent);
    expect(alerts).toEqual([expect.stringContaining("is not signed in"), "Agent A changed files itself, without asking: b.txt"]);
    session().start.mockClear();
    act(() => button("Try Again")!.click());
    expect(session().start).toHaveBeenCalled();
    act(() => button("Close")!.click());
    expect(model.getValue()).toBe(TEXT);
  });
});
