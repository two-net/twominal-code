// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({ lanes: { peek: () => [] }, laneOf: vi.fn((): unknown => undefined), changedBy: vi.fn((): unknown => undefined) }));
const service = vi.hoisted(() => ({ openLink: vi.fn(), openPath: vi.fn(), agentHost: vi.fn((): unknown => ({ harness })), surface: { value: "" }, shownThread: { value: undefined as unknown }, showThread: vi.fn(), renameThread: vi.fn(), switchThread: vi.fn() }));
const worktree = vi.hoisted(() => ({ deleteThread: vi.fn(), PlaceChoice: () => null, WorktreeBadge: () => null }));
const menu = vi.hoisted(() => ({ showContextMenu: vi.fn() }));
const markdown = vi.hoisted(() => ({ renderMarkdown: vi.fn((_text: unknown, _options: unknown, target: HTMLElement) => ({ element: target, dispose: vi.fn() })) }));
// DOMPurify, which Monaco's renderer uses, does not work in happy-dom. What it
// removes was checked in the app, with the scripted agent.
const spoken = vi.hoisted(() => ({ announce: vi.fn() }));
vi.mock("../accessibility/announce", () => spoken);
vi.mock("monaco-editor/base/browser/markdownRenderer", () => markdown);
vi.mock("./agentsService", () => service);
vi.mock("./worktree", () => worktree);
vi.mock("./harness/harnessService", () => ({ openHarness: vi.fn(), openAsLane: vi.fn(), closeLane: vi.fn(), addLane: vi.fn() }));
vi.mock("../ui/contextMenu", () => menu);
vi.mock("../../editor-core/monaco", () => ({ monaco: { languages: { getLanguages: () => [] }, editor: {} } }));
vi.mock("../../editor-core/languages", () => ({ findLanguage: () => undefined, onDidChangeLanguages: () => undefined }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
const network = vi.hoisted(() => ({ online: true }));
vi.mock("../../platform/ipc", () => ({ errorMessage: String, networkOnline: async () => network.online }));

import type { Operation, Target } from "../../agent-host/operations";
import type { AgentSession, PendingRequest } from "../../agent-host/session";
import { PromptQueue } from "../../agent-host/promptQueue";
import { Transcript } from "../../agent-host/transcript";
import { AgentsView } from "./AgentsView";
import { Composer, focusComposer } from "./Composer";
import { usageText, Markdown } from "./parts";
import { PermissionCard } from "./PermissionCard";
import { QueueView } from "./QueueView";
import { threadOf } from "./threadRows";
import { TranscriptView } from "./TranscriptView";

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  vi.clearAllMocks();
});
afterEach(() => {
  render(null, root);
  root.remove();
});

const draw = (what: preact.ComponentChild) => act(() => render(what, root));
const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label);

function fakeThread(change: Partial<Record<keyof AgentSession, unknown>> = {}): AgentSession {
  return {
    id: `t${Math.random()}`,
    agentName: "Scripted",
    transcript: new Transcript(),
    status: signal("idle"),
    mode: signal("ask"),
    rights: signal("ask"),
    commands: signal([]),
    choices: signal([]),
    options: signal([]),
    usage: signal({}),
    decidesItself: signal(false),
    terminal: () => undefined,
    shortPath: (path: string) => path.replace("/work/", ""),
    home: "/work",
    worktree: signal(undefined),
    placeOf: async (path: string) => path,
    isGone: () => false,
    submit: vi.fn(async () => "sent"),
    queue: new PromptQueue(() => undefined),
    resumeQueue: vi.fn(),
    steers: signal(false),
    cancel: vi.fn(),
    setMode: vi.fn(),
    ...change,
  } as unknown as AgentSession;
}

describe("the list of threads", () => {
  it("is worked with the keyboard", () => {
    const threads = ["One", "Two", "Three"].map((title, i) => fakeThread({ title: signal(title), updated: signal(Date.now()), status: signal(["idle", "permission", "stopped"][i]) }));
    service.agentHost.mockReturnValue({ threads: signal(threads), catalog: { ready: signal([]) }, harness });
    draw(<AgentsView />);
    const rows = [...root.querySelectorAll<HTMLElement>(".agent-thread-row")];
    const press = (key: string, more: KeyboardEventInit = {}) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
    // What a row's colour and icon say is in its name too.
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["One, Scripted, Waiting for you, now", "Two, Scripted, Needs your permission, now", "Three, Scripted, Not running, now"]);
    rows[0].focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(rows[1]);
    press("Enter");
    // What commands such as "Rename Thread..." act on.
    expect(threadOf(undefined)).toBe(threads[1]);
    press("End");
    expect(threadOf(undefined)).toBe(threads[2]);
    // What the command for it does.
    document.activeElement!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(service.showThread).toHaveBeenCalledWith(threads[1]);
    expect(menu.showContextMenu).toHaveBeenCalledOnce();
  });
});

describe("a thread", () => {
  const shown = (change: Parameters<typeof fakeThread>[0] = {}) => {
    const thread = fakeThread({ title: signal("Fix it"), pending: signal([]), problem: signal(undefined), loaded: signal(true), ...change });
    service.agentHost.mockReturnValue({ threads: signal([thread]), catalog: { ready: signal([]) }, harness });
    service.shownThread.value = thread;
    draw(<AgentsView />);
    return thread;
  };
  afterEach(() => void (service.shownThread.value = undefined));

  it("shows what its agent may do now, which is less in a turn for another lane", () => {
    const rights = signal("bypass");
    shown({ mode: signal("bypass"), rights });
    expect(root.querySelector(".agent-mode-badge")?.textContent).toContain("Bypass");
    act(() => void (rights.value = "ask"));
    expect(root.querySelector(".agent-mode-badge")).toBeNull();
  });

  it("says that there is no network, and still sends (REL-3)", async () => {
    const problem = signal<unknown>(undefined);
    const thread = shown({ problem });
    const note = () => root.querySelector(".agent-offline")?.textContent;
    const after = (change: () => unknown) =>
      act(async () => {
        change();
        await new Promise((done) => setTimeout(done, 0));
      });
    const look = () => after(() => dispatchEvent(new Event("focus")));
    await look();
    expect(note()).toBeUndefined();
    network.online = false;
    try {
      await look();
      expect(note()).toContain("You are offline. Agents cannot reach their models");
      expect(note()).toContain("go on working");
      await after(() => (problem.value = { kind: "failed", message: "Connection error." }));
      expect(root.querySelector(".agent-problem")?.textContent).toContain("You are offline, which may be the reason.");
      // A network would not help here.
      await after(() => (problem.value = { kind: "cannotResume", message: "Scripted no longer has this session." }));
      expect(root.querySelector(".agent-problem")?.textContent).not.toContain("offline");
      const box = root.querySelector("textarea")!;
      act(() => {
        box.value = "to a model on this computer";
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => void box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
      expect(thread.submit).toHaveBeenCalledOnce();
    } finally {
      network.online = true;
    }
    await look();
    expect(note()).toBeUndefined();
  });

  it("leads to the others from its title", () => {
    shown();
    button("Fix it, switch to another thread")!.click();
    expect(service.switchThread).toHaveBeenCalledOnce();
    button("More Actions for This Thread")!.click();
    expect(menu.showContextMenu).toHaveBeenCalledOnce();
  });

  it("shows the plan while the agent works, unless the user closed it (AP-9)", () => {
    const status = signal("busy");
    const thread = shown({ status });
    const plan = (...done: ("pending" | "in_progress" | "completed")[]) => act(() => thread.transcript.setPlan(done.map((state, i) => ({ content: `Step ${i + 1}`, priority: "medium", status: state }))));
    plan("in_progress", "pending");
    const entries = () => [...root.querySelectorAll(".agent-plan li")].map((li) => `${li.querySelector(".codicon")!.getAttribute("aria-label")}: ${li.textContent}`);
    expect(entries()).toEqual(["In progress: Step 1", "To do: Step 2"]);
    plan("completed", "in_progress");
    expect(entries()).toEqual(["Done: Step 1", "In progress: Step 2"]);
    act(() => void (status.value = "idle"));
    expect(entries()).toEqual([]);
    expect(root.querySelector(".agent-plan")?.textContent).toBe("Plan, 1 of 2 done: Step 2");
    act(() => void (status.value = "busy"));
    act(() => root.querySelector<HTMLElement>(".agent-plan button")!.click());
    expect(entries()).toEqual([]);
    plan("completed", "completed");
    expect(entries()).toEqual([]);
  });

  it("shows what a command says while it runs", () => {
    const output = signal("one");
    const thread = shown({ status: signal("busy"), terminal: () => ({ output, exit: signal(undefined) }) });
    const tool = (status: "in_progress" | "completed") => act(() => thread.transcript.tool({ id: "c", kind: "execute", title: "make", status, content: [{ type: "terminal", terminalId: "t" }] }));
    tool("in_progress");
    act(() => void (output.value = "one\ntwo"));
    expect(root.querySelector(".agent-output")?.textContent).toBe("one\ntwo");
    tool("completed");
    expect(root.querySelector(".agent-output")).toBeNull();
  });
});

describe("a permission card", () => {
  const target = (real: string, more: Partial<Target> = {}): Target => ({ path: real, real, file: real, outside: false, guarded: false, ...more });
  const request = (operation: Operation, more: Partial<PendingRequest> = {}): PendingRequest => ({ id: 1, operation, content: [], turnLabel: "Allow Edits for This Turn", canReject: true, more: [], answer: vi.fn(), ...more });

  it("shows the operation, its target and a diff, and answers (ACP-12)", () => {
    const edit = request({ kind: "edit", title: "Edit a.ts", targets: [target("/work/a.ts")] }, { content: [{ type: "diff", path: "/work/a.ts", oldText: "one\n", newText: "two\n" }] });
    draw(<PermissionCard request={edit} thread={fakeThread()} waiting={2} />);
    expect(root.querySelector("h3")?.textContent).toBe("Scripted wants to change a fileand 1 more");
    expect(root.querySelector(".agent-diff-title")?.textContent).toBe("a.ts+1−1");
    // Signs, not only colours.
    expect([...root.querySelectorAll(".agent-diff-line")].map((l) => l.textContent)).toEqual(["−one", "+two"]);
    expect([...root.querySelectorAll(".agent-diff-sign")].map((sign) => sign.getAttribute("aria-label"))).toEqual(["Removed", "Added"]);
    expect(spoken.announce).toHaveBeenLastCalledWith("Scripted wants to change a file: Edit a.ts, a.ts", { urgent: true });
    expect(root.textContent).not.toContain("outside");
    button("Allow Once")!.click();
    button("Allow Edits for This Turn")!.click();
    button("Reject")!.click();
    expect(vi.mocked(edit.answer).mock.calls.map(([choice]) => choice.type)).toEqual(["once", "turn", "reject"]);
  });

  it("says where a command runs only if that is not the project's folder", () => {
    const run = (cwd: string) => request({ kind: "execute", title: "make", command: "make", targets: [target(cwd)] }, { content: [{ type: "terminal", terminalId: "1" }] });
    draw(<PermissionCard request={run("/work")} thread={fakeThread({ folder: "/work" })} waiting={1} />);
    expect(root.querySelector(".agent-permission-body")?.textContent).toBe("make");
    draw(<PermissionCard request={run("/work/sub")} thread={fakeThread({ folder: "/work" })} waiting={1} />);
    expect(root.querySelector(".agent-targets")?.textContent).toBe("sub");
  });

  it("warns of what is outside and shows where it really is, with nothing hidden", () => {
    const command = request({ kind: "execute", title: "ls", command: "cat link/‮secret", targets: [target("/etc/secret", { path: "link/secret", outside: true })] });
    draw(<PermissionCard request={command} thread={fakeThread()} waiting={1} />);
    expect(root.querySelector(".agent-command")?.textContent).toBe("cat link/U+202Esecret");
    expect(spoken.announce).toHaveBeenLastCalledWith("Scripted wants to run a command: cat link/U+202Esecret. This reaches outside the workspace", { urgent: true });
    expect(root.textContent).toContain("This reaches outside the workspace.");
    expect(root.querySelector(".agent-targets")?.textContent).toBe("/etc/secret");
  });

  it("does not take the second click of a double click for the next card", () => {
    const next = request({ kind: "edit", title: "Edit", targets: [] });
    draw(<PermissionCard request={next} thread={fakeThread()} waiting={1} />);
    const click = () => button("Allow Once")!.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    click();
    expect(next.answer).not.toHaveBeenCalled();
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 1000);
    click();
    expect(next.answer).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("puts a question of the agent's own with the agent's answers", () => {
    const question = request({ kind: "switch_mode", title: "Ready to code?", targets: [] }, { turnLabel: undefined, canReject: false, more: [{ id: "a", name: "Yes, and ask", kind: "allow_once" }, { id: "n", name: "Keep planning", kind: "reject_once" }] });
    draw(<PermissionCard request={question} thread={fakeThread()} waiting={1} />);
    expect([...root.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Yes, and ask", "Keep planning"]);
    button("Yes, and ask")!.click();
    expect(question.answer).toHaveBeenCalledWith({ type: "option", id: "a" });
  });
});

describe("what an agent writes", () => {
  type Options = import("monaco-editor/base/browser/markdownRenderer").MarkdownRenderOptions;
  const thread = fakeThread();
  const last = () => {
    const [text, options] = markdown.renderMarkdown.mock.lastCall as unknown as [object, Options];
    return { text, options };
  };

  it("is not trusted: no HTML, no pictures from elsewhere, and links go through this app", () => {
    draw(<Markdown text="hi" streaming={false} thread={thread} />);
    const { text, options } = last();
    // Neither `isTrusted` nor `supportHtml`.
    expect(text).toEqual({ value: "hi" });
    expect(options.sanitizerConfig?.replaceWithPlaintext).toBe(true);
    expect(options.sanitizerConfig?.remoteImageIsAllowed?.("https://example.com/p.png")).toBe(false);
    options.actionHandler!("https://example.com/x");
    expect(service.openLink).toHaveBeenCalledWith("https://example.com/x", thread);
  });

  it("keeps code as it is", () => {
    draw(<Markdown text="x" streaming={false} thread={thread} />);
    const block = last().options.codeBlockRendererSync!("html", "<img src=x onerror=alert(1)>");
    expect(block.querySelector("pre")?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(block.querySelector("img")).toBeNull();
  });

  it("is drawn at most every 80 ms while it streams in, and once more at the end", () => {
    vi.useFakeTimers();
    draw(<Markdown text="a" streaming thread={thread} />);
    const before = markdown.renderMarkdown.mock.calls.length;
    for (const text of ["ab", "abc", "abcd"]) draw(<Markdown text={text} streaming thread={thread} />);
    expect(markdown.renderMarkdown.mock.calls.length).toBe(before);
    vi.advanceTimersByTime(100);
    expect(markdown.renderMarkdown.mock.calls.length).toBe(before + 1);
    draw(<Markdown text="abcd" streaming={false} thread={thread} />);
    expect(last()).toMatchObject({ text: { value: "abcd" }, options: { fillInIncompleteTokens: false } });
    vi.useRealTimers();
  });
});

describe("a long transcript", () => {
  it("draws the newest entries, and earlier ones when asked", () => {
    const thread = fakeThread();
    for (let i = 0; i < 10_000; i++) thread.transcript.notice("info", `entry ${i}`);
    draw(<TranscriptView thread={thread} />);
    const texts = () => [...root.querySelectorAll(".agent-entry")].map((e) => e.textContent);
    expect([texts().length, texts()[0], texts().at(-1)]).toEqual([60, "entry 9940", "entry 9999"]);
    act(() => root.querySelector<HTMLElement>(".agent-earlier")!.click());
    expect([texts().length, texts()[0]]).toEqual([120, "entry 9880"]);
    // What the user went back to read stays where it is.
    act(() => thread.transcript.notice("info", "new"));
    expect([texts().length, texts()[0], texts().at(-1)]).toEqual([121, "entry 9880", "new"]);
  });

  describe("that is scrolled (PERF-5)", () => {
    const HEIGHT = 50;
    const VIEW = 500;
    const drawn = () => [...root.querySelectorAll<HTMLElement>(".agent-entry")];
    const view = () => root.querySelector<HTMLElement>(".agent-transcript")!;
    const number = (e: Element | undefined) => Number(e?.textContent?.replace(/\D/g, ""));
    /** The first entry in view, and how far it is cut off. */
    const inView = () => [number(drawn()[Math.floor(view().scrollTop / HEIGHT)]), view().scrollTop % HEIGHT];
    const frame = () => act(() => void vi.advanceTimersByTime(20));
    const settled = () => Array.from({ length: 30 }, frame);
    const scrollTo = (top: number) => {
      view().scrollTop = top;
      act(() => void view().dispatchEvent(new Event("scroll")));
    };

    beforeEach(() => {
      vi.useFakeTimers();
      // Nothing has a size here, so each entry gets one.
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.matches(".agent-transcript") ? VIEW : 0;
      });
      vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => drawn().length * HEIGHT);
      const tops = new WeakMap<Element, number>();
      vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
        return Math.max(0, Math.min(tops.get(this) ?? 0, this.scrollHeight - this.clientHeight));
      });
      vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top: number) {
        tops.set(this, top);
      });
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const top = this.matches(".agent-entry") ? drawn().indexOf(this as HTMLElement) * HEIGHT - view().scrollTop : 0;
        return new DOMRect(0, top, 100, this.matches(".agent-entry") ? HEIGHT : VIEW);
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    const long = (count: number) => {
      const thread = fakeThread();
      for (let i = 0; i < count; i++) thread.transcript.notice("info", `entry ${i}`);
      draw(<TranscriptView thread={thread} />);
      settled();
      return thread;
    };

    it("draws a part of it, and moves nothing that is read", () => {
      const thread = long(1000);
      expect(drawn()).toHaveLength(60);
      expect(view().scrollTop + VIEW).toBe(60 * HEIGHT);
      // Up to the beginning, with the wheel.
      let most = 0;
      let last = 1000 * HEIGHT;
      for (let i = 0; i < 5000 && (inView()[0] > 0 || view().scrollTop > 0); i++) {
        act(() => void view().dispatchEvent(new WheelEvent("wheel")));
        scrollTo(view().scrollTop - 90);
        const [entry, cut] = inView();
        const at = entry * HEIGHT + cut;
        // Never more than the wheel moved it.
        expect(last - at).toBeLessThanOrEqual(i === 0 ? last : 90);
        expect(at).toBeLessThan(last);
        last = at;
        frame();
        expect(inView()).toEqual([entry, cut]);
        most = Math.max(most, drawn().length);
      }
      expect(inView()).toEqual([0, 0]);
      expect(most).toBeLessThanOrEqual(220);
      expect(root.querySelector(".agent-earlier")).toBeNull();

      // What comes meanwhile does not move it, and is not drawn in the end.
      scrollTo(5 * HEIGHT + 7);
      for (let i = 1000; i < 1600; i++) act(() => thread.transcript.notice("info", `entry ${i}`));
      settled();
      expect(inView()).toEqual([5, 7]);
      expect(drawn().length).toBeLessThanOrEqual(220);

      // Down to the end, which then stays in view.
      for (let i = 0; i < 5000 && number(drawn().at(-1)) < 1599; i++) {
        scrollTo(view().scrollTop + 400);
        frame();
        expect(drawn().length).toBeLessThanOrEqual(220);
      }
      scrollTo(Infinity);
      act(() => thread.transcript.notice("info", "entry 1600"));
      settled();
      expect([number(drawn().at(-1)), drawn().length, view().scrollTop + VIEW]).toEqual([1600, 60, 60 * HEIGHT]);
    });

    it("has something to show after a quick flick", () => {
      long(1000);
      let short = 0;
      // A whole view with each frame.
      for (let i = 0; i < 12; i++) {
        act(() => void view().dispatchEvent(new WheelEvent("wheel")));
        const before = view().scrollTop;
        scrollTo(before - VIEW);
        if (before < VIEW) short++;
        frame();
      }
      expect(short).toBe(0);
    });

    it("goes to its beginning and its end with the keys", () => {
      const thread = long(3000);
      const key = (name: string) => {
        act(() => void view().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
        settled();
      };
      key("Home");
      expect(inView()).toEqual([0, 0]);
      act(() => thread.transcript.notice("info", "entry 3000"));
      settled();
      expect(inView()).toEqual([0, 0]);
      key("End");
      expect([number(drawn().at(-1)), view().scrollTop + VIEW]).toEqual([3000, drawn().length * HEIGHT]);
      // Who sends a message sees it.
      key("Home");
      act(() => void thread.transcript.add({ type: "user", parts: [{ type: "text", text: "3001" }] }));
      settled();
      expect([number(drawn().at(-1)), view().scrollTop + VIEW]).toEqual([3001, drawn().length * HEIGHT]);
    });

    it("keeps what was opened, what is selected, and the focus", () => {
      const thread = fakeThread();
      thread.transcript.add({ type: "thought", parts: [{ type: "text", text: "hm" }] });
      for (let i = 1; i < 2000; i++) thread.transcript.notice("info", `entry ${i}`);
      draw(<TranscriptView thread={thread} />);
      settled();
      const key = (name: string) => {
        act(() => void view().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
        settled();
      };
      key("Home");
      const button = () => root.querySelector<HTMLElement>(".agent-thought button");
      act(() => button()!.click());
      button()!.focus();
      key("End");
      expect(button()).toBeNull();
      expect(document.activeElement).toBe(view());
      key("Home");
      expect(button()!.getAttribute("aria-expanded")).toBe("true");
      // A selection keeps all that is drawn.
      getSelection()!.selectAllChildren(drawn()[3]!);
      const selected = drawn()[3];
      for (let i = 0; i < 100; i++) {
        scrollTo(view().scrollTop + 400);
        frame();
      }
      expect(drawn().length).toBeGreaterThan(220);
      expect(selected!.isConnected).toBe(true);
      getSelection()!.removeAllRanges();
    });
  });

  it("draws only what is new while the agent works", () => {
    const thread = fakeThread({ status: signal("busy") });
    const say = (text: string) => void thread.transcript.add({ type: "agent", parts: [{ type: "text", text }] });
    for (let i = 0; i < 50; i++) say(`answer ${i}`);
    draw(<TranscriptView thread={thread} />);
    const before = markdown.renderMarkdown.mock.calls.length;
    act(() => say("one more"));
    // The new one, and the one that was the last until now.
    expect(markdown.renderMarkdown.mock.calls.length - before).toBeLessThanOrEqual(2);
  });

  it("shortens a path in the title of a tool call", () => {
    const thread = fakeThread();
    thread.transcript.tool({ id: "1", title: "Write `/work/src/a.ts`", kind: "edit" });
    draw(<TranscriptView thread={thread} />);
    expect(root.querySelector(".agent-tool-title")?.innerHTML).toBe("Write <code>src/a.ts</code>");
  });

  it("shows the output of a command, also of one that only read", () => {
    const thread = fakeThread();
    thread.transcript.tool({ id: "1", title: "List files", kind: "read", status: "failed" });
    thread.transcript.keepTerminal({ id: "1", output: "no such file", truncated: false, exit: { code: null, signal: null } });
    draw(<TranscriptView thread={thread} />);
    act(() => root.querySelector<HTMLElement>(".agent-disclosure")!.click());
    expect(root.querySelector(".agent-tool-details")?.textContent).toBe("no such file");
  });

  it("leaves out of view what a tool call says already, but not a failure", () => {
    const thread = fakeThread();
    thread.transcript.tool({ id: "1", title: "Edit a.ts", kind: "edit", status: "completed", locations: [{ path: "/work/a.ts" }] });
    thread.transcript.add({ type: "access", access: "write", target: "/work/a.ts" });
    thread.transcript.add({ type: "access", access: "write", target: "/work/a.ts", error: "disk full" });
    thread.transcript.add({ type: "access", access: "read", target: "/work/b.ts" });
    draw(<TranscriptView thread={thread} />);
    expect([...root.querySelectorAll(".agent-record")].map((e) => e.textContent)).toEqual(["Could not write a.ts: disk full", "Read b.ts"]);
  });

  it("shows the app's own tools that the agent did not tell of, and files that were not there (SEC-6)", () => {
    const thread = fakeThread();
    thread.transcript.tool({ id: "1", title: "mcp__twominal-lanes__send_message", kind: "other", status: "completed", rawInput: { lane: "A", message: "hi" } });
    thread.transcript.add({ type: "access", access: "tool", target: "send_message", input: { lane: "A", message: "hi" } });
    thread.transcript.add({ type: "access", access: "tool", target: "send_message", input: { lane: "B", message: "hi" } });
    thread.transcript.add({ type: "access", access: "tool", target: "list_lanes" });
    thread.transcript.add({ type: "access", access: "tool", target: "count", error: "no" });
    thread.transcript.add({ type: "access", access: "read", target: "/work/none.ts", absent: true });
    draw(<TranscriptView thread={thread} />);
    expect([...root.querySelectorAll(".agent-record")].map((e) => e.textContent)).toEqual(['Used send_message {"lane":"B","message":"hi"}', "Used list_lanes", "Could not use count: no", "Looked for none.ts, which is not there"]);
  });
});

describe("the composer", () => {
  it("does not get smaller while it is measured, as the transcript above would move", () => {
    const heights: string[] = [];
    const offset = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    const scroll = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      heights.push(`${this.style.height} in ${this.parentElement!.style.minHeight}`);
      return 34;
    });
    draw(<Composer thread={fakeThread()} />);
    offset.mockRestore();
    scroll.mockRestore();
    expect(heights).toEqual(["auto in 50px"]);
    const input = root.querySelector("textarea")!;
    expect([input.style.height, input.parentElement!.style.minHeight]).toEqual(["36px", ""]);
  });

  const type = (text: string) =>
    act(() => {
      const area = root.querySelector("textarea")!;
      area.value = text;
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (key: string, more: KeyboardEventInit = {}) => act(async () => void root.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));

  it("sends with Enter, but not while a character is composed or with Shift", async () => {
    const thread = fakeThread();
    draw(<Composer thread={thread} />);
    type("hello");
    await press("Enter", { isComposing: true });
    await press("Enter", { shiftKey: true });
    expect(thread.submit).not.toHaveBeenCalled();
    await press("Enter");
    expect(thread.submit).toHaveBeenCalledWith([{ type: "text", text: "hello" }], { queue: false });
    expect(root.querySelector("textarea")!.value).toBe("");
  });

  it("gives back what could not be sent, and stops a turn", async () => {
    const thread = fakeThread({ submit: vi.fn(async () => false) });
    draw(<Composer thread={thread} />);
    type("hello");
    await press("Enter");
    await vi.waitFor(() => expect(root.querySelector("textarea")!.value).toBe("hello"));
    act(() => void ((thread.status as ReturnType<typeof signal<string>>).value = "busy"));
    button("Stop")!.click();
    expect(thread.cancel).toHaveBeenCalled();
  });

  it("takes a message also while the agent works, and says what comes of it (HAR-6)", async () => {
    const thread = fakeThread({ status: signal("busy"), steers: signal(false) });
    draw(<Composer thread={thread} />);
    const labels = () => [...root.querySelectorAll(".agent-send")].map((b) => b.getAttribute("aria-label"));
    expect(labels()).toEqual(["Stop", "Add to the Queue"]);
    act(() => void ((thread.steers as ReturnType<typeof signal<boolean>>).value = true));
    expect(labels()).toEqual(["Stop", "Say It in the Running Turn"]);
    type("and tests");
    await press("Enter");
    type("later");
    await press("Enter", { altKey: true });
    expect(vi.mocked(thread.submit).mock.calls).toEqual([
      [[{ type: "text", text: "and tests" }], { queue: false }],
      [[{ type: "text", text: "later" }], { queue: true }],
    ]);
  });

  it("keeps a draft for each thread, the same in two boxes, and is asked by name for the focus", () => {
    const [a, b] = [fakeThread(), fakeThread()];
    draw([<Composer key="1" thread={a} />, <Composer key="2" thread={a} place="harness" />]);
    const areas = () => [...root.querySelectorAll("textarea")];
    type("hello");
    expect(areas().map((area) => area.value)).toEqual(["hello", "hello"]);
    act(() => focusComposer("harness"));
    expect(document.activeElement).toBe(areas()[1]);
    act(() => focusComposer("view"));
    expect(document.activeElement).toBe(areas()[0]);
    // The box stays, and only what it writes to changes.
    const [, box] = areas();
    draw([<Composer key="1" thread={a} />, <Composer key="2" thread={b} place="harness" />]);
    expect([areas()[1] === box, ...areas().map((area) => area.value)]).toEqual([true, "hello", ""]);
    draw([<Composer key="1" thread={b} />, <Composer key="2" thread={a} place="harness" />]);
    expect(areas().map((area) => area.value)).toEqual(["", "hello"]);
  });

  it("completes the agent's commands (AP-10)", async () => {
    const thread = fakeThread({ commands: signal([{ name: "compact", description: "Shorten" }, { name: "context", description: "Show" }, { name: "init", description: "Begin" }]) });
    draw(<Composer thread={thread} />);
    type("/co");
    expect([...root.querySelectorAll(".agent-command-name")].map((e) => e.textContent)).toEqual(["/compact", "/context"]);
    await press("ArrowDown");
    await press("Enter");
    expect(root.querySelector("textarea")!.value).toBe("/context ");
    expect(thread.submit).not.toHaveBeenCalled();
  });

  it("shows the agent's options only, and marks a mode that is not Ask (ACP-11, ACP-13, ACP-16)", () => {
    const thread = fakeThread({
      mode: signal("bypass"),
      usage: signal({ used: 53_000, size: 200_000, cost: { amount: 0.045, currency: "USD" } }),
      choices: signal([
        { id: "effort", name: "Effort", category: "thought_level", type: "select", value: "low", values: [{ value: "low", name: "Low", group: "Usual" }] },
        { id: "model", name: "Model", category: "model", type: "select", value: "b", values: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
      ]),
    });
    draw(<Composer thread={thread} />);
    const selects = [...root.querySelectorAll("select")];
    expect(selects.map((s) => `${s.getAttribute("aria-label")}=${s.value}`)).toEqual(["Permission mode=bypass", "Model=b", "Effort=low"]);
    expect(root.querySelector(".agent-mode-bypass .codicon-warning")).not.toBeNull();
    expect(root.querySelector(".agent-usage")?.textContent).toBe("53k of 200k tokens (27%) · $0.045");
    expect(usageText({ used: 900 })).toBe("900 tokens");
    expect(root.querySelector(".agent-note")).toBeNull();
  });

  it("says when the agent may act without asking, and which setting decides", () => {
    draw(<Composer thread={fakeThread({ decidesItself: signal(true), askSetting: "toolPermission" })} />);
    expect(root.querySelector(".agent-note")?.textContent).toBe("Scripted decides itself what it asks for, so it may act in the workspace without a question here. Its own setting toolPermission says when it asks.");
  });
});

describe("the queue (HAR-6)", () => {
  const shown = (paused = false) => {
    const thread = fakeThread({ agentName: "Scripted", status: signal("busy") });
    for (const words of ["one", "two", "three"]) thread.queue.add({ parts: [{ type: "text", text: words }], steer: false });
    if (paused) thread.queue.pause();
    const back = vi.fn();
    draw(<QueueView thread={thread} back={back} />);
    return { thread, back };
  };
  const rows = () => [...root.querySelectorAll<HTMLElement>(".agent-queue-row")];
  const texts = () => rows().map((row) => row.querySelector(".agent-queue-text")!.textContent);
  const press = async (key: string, more: KeyboardEventInit = {}) => {
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })));
    await new Promise((done) => requestAnimationFrame(done));
  };

  it("is changed with the keyboard alone", async () => {
    const { back } = shown();
    rows()[0].focus();
    await press("ArrowDown");
    await press("ArrowUp", { altKey: true });
    expect(texts()).toEqual(["two", "one", "three"]);
    expect(document.activeElement).toBe(rows()[0]);
    await press("Enter");
    const area = root.querySelector("textarea")!;
    expect([document.activeElement === area, area.value]).toEqual([true, "two"]);
    area.value = "changed";
    await press("Enter");
    expect(texts()).toEqual(["changed", "one", "three"]);
    expect(document.activeElement).toBe(rows()[0]);
    await press("F2");
    root.querySelector("textarea")!.value = "not this";
    await press("Escape");
    expect(texts()).toEqual(["changed", "one", "three"]);
    await press("Delete");
    await press("Delete");
    expect(document.activeElement).toBe(rows()[0]);
    expect(back).not.toHaveBeenCalled();
    await press("Delete");
    expect([root.textContent, back.mock.calls.length]).toEqual(["", 1]);
  });

  it("lets go what is being changed when it goes out of view", async () => {
    const { thread } = shown();
    rows()[0].focus();
    await press("Enter");
    expect(thread.queue.items.value[0].state).toBe("held");
    draw(null);
    expect(thread.queue.items.value[0].state).toBe("waiting");
  });

  it("says that it is paused, and goes on when told to", () => {
    const { thread } = shown(true);
    expect(root.querySelector("[role=status]")?.textContent).toBe("3 waiting. The last turn did not end by itself.");
    button("Send Now")!.click();
    expect(thread.resumeQueue).toHaveBeenCalledOnce();
  });

  it("is reached from an empty box with the arrow key", async () => {
    const thread = fakeThread();
    thread.queue.add({ parts: [{ type: "text", text: "one" }], steer: false });
    draw(
      <div class="agent-thread">
        <QueueView thread={thread} back={() => undefined} />
        <Composer thread={thread} />
      </div>,
    );
    root.querySelector("textarea")!.focus();
    await press("ArrowUp");
    expect(document.activeElement).toBe(rows()[0]);
  });
});
