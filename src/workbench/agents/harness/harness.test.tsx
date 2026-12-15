// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// The Harness in the workbench's own editor area, with its real keys: the
// sessions are real, too, but their agents do not run.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => ({ online: true }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async (command: string) => (command === "network_online" ? network.online : []) }));
vi.mock("../../../editor-core/fontProbe", () => ({ isFontAvailable: () => true, rendersDifferently: () => false }));
// DOMPurify does not work in happy-dom.
vi.mock("monaco-editor/base/browser/markdownRenderer", () => ({ renderMarkdown: (_text: unknown, _options: unknown, target: HTMLElement) => ({ element: target, dispose: () => undefined }) }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../../base/os");
const { setProduct } = await import("../../product");
setOS("macos");
setProduct({ paths: { homeDir: "/home", userDir: "/user" }, target: { kind: "folder", path: "/work" } } as never);
const { startServices } = await import("../../services");
const { monacoNotificationBridge, notificationList } = await import("../../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { startGlobalContextKeys } = await import("../../context");
startGlobalContextKeys();
const { configuration } = await import("../../config/configuration");
const { setEditorSettings } = await import("../../../editor-core/settings");
setEditorSettings(configuration);
const { startMonaco } = await import("../../../editor-core/monaco");
const { editors } = await import("../../editor/editors");
const { EditorArea } = await import("../../editor/EditorArea");
const { startEditors } = await import("../../editor/editorContribution");
const { quickInput } = await import("../../quickinput/quickinput");
const { workspaceFolders } = await import("../../workspace");
const { workspaceMemento } = await import("../../session/session");
const { trustedPaths } = await import("../../trust/trust");
const { CommandsRegistry } = await import("monaco-editor/platform/commands/common/commands");
const { AgentSession } = await import("../../../agent-host/session");
const { registerDefaultKeybindings } = await import("../../keybindings/defaults");
const { startKeyboardDispatcher } = await import("../../keybindings/dispatcher");
const { default: defaultKeybindings } = await import("../../keybindings/defaultKeybindings.json");
const { AgentsView } = await import("../AgentsView");
const { startAgents } = await import("../agentsContribution");
const { agentHost, currentThread, HARNESS_PAGE_ID, showThread, surface } = await import("../agentsService");
const { harnessKeys } = await import("./harnessKeys");
const { resumeFromHandoff, reviewLane, saveHandoff } = await import("./laneWork");
const { draftOf } = await import("../Composer");
const { bringBack, closeLane, lastLanes, openAsLane, openHarness } = await import("./harnessService");
import type { Target } from "../../../agent-host/operations";
import type { PendingRequest } from "../../../agent-host/session";
import type { QuickPickItem } from "../../quickinput/quickinput";
type Session = InstanceType<typeof AgentSession>;

startMonaco(() => editors.activeCodeEditor() ?? null);
startEditors();
startAgents();
registerDefaultKeybindings([...(defaultKeybindings as never[]), ...harnessKeys]);
startKeyboardDispatcher();
workspaceFolders.value = [{ path: "/work", name: "work", index: 0 }];
agentHost().catalog.setSettings({ claude: { name: "Claude", command: "claude" }, gpt: { name: "GPT", command: "gpt" } });
const starts = vi.spyOn(AgentSession.prototype, "start").mockImplementation(async function (this: Session) {
  phase(this, "idle");
});
const submits = vi.spyOn(AgentSession.prototype, "submit").mockResolvedValue("sent");
const cancels = vi.spyOn(AgentSession.prototype, "cancel").mockImplementation(() => undefined);

const root = document.createElement("div");
const side = document.createElement("div");
document.body.append(root, side);
act(() => {
  render(h(EditorArea, {}), root);
  render(h(AgentsView, {}), side);
});

const phase = (thread: Session, value: string) => void ((thread as unknown as { phase: { value: string } }).phase.value = value);
const settled = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
const $ = (selector: string, within: ParentNode = root) => [...within.querySelectorAll<HTMLElement>(selector)];
const lanes = () => $(".harness-lane").map((lane) => lane.getAttribute("aria-label"));
const box = () => $(".harness-composer textarea")[0] as HTMLTextAreaElement;
const active = () => agentHost().harness.active.peek()?.name;

/** Presses keys as "cmd+shift+enter". True if something took them. */
function press(keys: string, target: Element = document.activeElement!): boolean {
  const parts = keys.split("+");
  const name = parts.pop()!;
  const key = { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown", enter: "Enter", escape: "Escape", pageup: "PageUp", pagedown: "PageDown" }[name] ?? name;
  const keyCode = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34, ".": 190 }[key] ?? key.toUpperCase().charCodeAt(0);
  const event = new KeyboardEvent("keydown", { key, keyCode, metaKey: parts.includes("cmd"), altKey: parts.includes("alt"), ctrlKey: parts.includes("ctrl"), shiftKey: parts.includes("shift"), bubbles: true, cancelable: true } as KeyboardEventInit);
  let free = true;
  act(() => void (free = target.dispatchEvent(event)));
  return !free;
}

function thread(agent = "claude"): Session {
  const made = agentHost().create(agent, "/work");
  phase(made, "idle");
  return made;
}
/** Opens lanes; the last is the active one. */
async function open(...agents: string[]): Promise<Session[]> {
  const threads = agents.map(thread);
  for (const one of threads) act(() => openAsLane(one));
  await settled();
  return threads;
}
const say = (one: Session, text: string) => one.transcript.add({ type: "user", parts: [{ type: "text", text }] });
let requests = 0;
/** The agent of a thread asks to change a file. The numbers of the requests of two threads can be the same. */
function ask(one: Session, file = "/work/a.txt") {
  const answer = vi.fn((_choice: Parameters<PendingRequest["answer"]>[0]) => void (one.pending.value = []));
  const target: Target = { path: file, real: file, file, outside: false, guarded: false };
  act(() => void (one.pending.value = [{ id: 1 + (requests++ >> 1), operation: { kind: "edit", title: "Write", targets: [target] }, content: [], turnLabel: "Allow edits", canReject: true, more: [], answer }]));
  return answer;
}
/** Answers a picker with the item at this place. */
const choose = (index: number) => async (items: unknown) => (items as never[])[index];
const labels = (items: unknown) => (items as QuickPickItem[]).map((item) => item.label);
const later = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 370))));

beforeEach(async () => {
  vi.clearAllMocks();
  notificationList.value = [];
  workspaceMemento.set("agents.harness.lanes", undefined);
  act(() => openHarness());
  await settled();
});
afterEach(async () => {
  for (const one of agentHost().threads.peek()) await act(() => agentHost().delete(one));
  for (const group of editors.groups.peek()) await act(async () => void (await editors.close(group, group.editors.peek(), async () => true)));
  while (editors.groups.peek().length > 1) act(() => editors.removeGroup(editors.groups.peek().at(-1)!));
  await settled();
});

describe("the Harness", () => {
  it("starts empty, with the agents there are, and starts none by itself (HAR-2)", async () => {
    expect($(".harness-empty button").map((button) => button.textContent!.trim())).toEqual(["Claude", "GPT"]);
    expect(document.activeElement).toBe($(".harness-empty button")[0]);
    expect(starts).not.toHaveBeenCalled();
    await act(async () => (document.activeElement as HTMLElement).click());
    await settled();
    expect(lanes()).toEqual(["Claude-1, Waiting for you"].map((label) => label.replace("Claude-1", active()!)));
    expect(starts).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(box());
  });

  it("shows lanes of different agents side by side, each with its state and what was said (HAR-1)", async () => {
    const [one, two, three] = await open("claude", "gpt", "claude");
    const name = (thread: Session) => agentHost().harness.laneOf(thread)!.name;
    act(() => {
      say(one, "Look at the parser");
      say(two, "Look at the tests");
      phase(one, "busy");
      phase(three, "error");
    });
    await settled();
    expect(lanes()).toEqual([`${name(one)}, Working`, `${name(two)}, Waiting for you`, `${name(three)}, Stopped by a problem`]);
    expect($(".harness-lane").map((lane) => $(".agent-user", lane).map((entry) => entry.textContent))).toEqual([[expect.stringContaining("Look at the parser")], [expect.stringContaining("Look at the tests")], []]);
    // Live: what changes is seen where it belongs, and only there.
    act(() => {
      phase(one, "idle");
      phase(two, "permission");
    });
    expect($(".harness-lane .agent-status").map((icon) => /agent-status-(\w+)/.exec(icon.className)![1])).toEqual(["idle", "permission", "error"]);
  });

  it("says once that there is no network, empty or with lanes, and still writes to them (REL-3)", async () => {
    const note = () => $(".agent-offline").map((one) => one.textContent);
    const look = async () => (dispatchEvent(new Event("focus")), await settled());
    expect(note()).toEqual([]);
    network.online = false;
    try {
      await look();
      expect(note()).toEqual([expect.stringContaining("You are offline.")]);
      await open("claude", "gpt");
      expect(note().length).toBe(1);
      box().value = "for a model on this computer";
      act(() => void box().dispatchEvent(new InputEvent("input", { bubbles: true })));
      press("enter", box());
      await settled();
      expect(submits).toHaveBeenCalledOnce();
    } finally {
      network.online = true;
    }
    await look();
    expect(note()).toEqual([]);
  });

  it("has one box, which writes to the active lane and keeps what was typed for each (HAR-3)", async () => {
    const [one, two] = await open("claude", "gpt");
    expect($("textarea")).toEqual([box()]);
    const type = (text: string) => {
      box().value = text;
      act(() => void box().dispatchEvent(new InputEvent("input", { bubbles: true })));
    };
    type("for two");
    act(() => void $(".harness-lane")[0].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect([box().value, $(".harness-to")[0].textContent]).toEqual(["", `To ${agentHost().harness.laneOf(one)!.name}`]);
    expect($(".harness-lane").map((lane) => lane.getAttribute("aria-current"))).toEqual(["true", "false"]);
    type("for one");
    press("enter", box());
    await settled();
    expect(submits.mock.contexts).toEqual([one]);
    expect(submits.mock.calls[0][0]).toEqual([{ type: "text", text: "for one" }]);
    act(() => agentHost().harness.activate(two));
    expect(box().value).toBe("for two");
  });

  it("is there once, also when the editor is split (HAR-3)", async () => {
    await open("claude");
    act(() => void editors.splitGroup(editors.activeGroup.peek(), "right"));
    act(() => openHarness());
    await settled();
    expect(editors.groups.peek().flatMap((group) => group.editors.peek()).map((entry) => entry.input.id)).toEqual([HARNESS_PAGE_ID]);
    expect($(".harness").length).toBe(1);
  });

  it("shows a thread in both places, as one and the same (HAR-7)", async () => {
    const [one] = await open("claude");
    expect(currentThread.peek()).toBe(one);
    act(() => showThread(one, false));
    await settled();
    expect($("textarea", side).length).toBe(1);
    act(() => void say(one, "Hello there"));
    expect([root, side].map((place) => $(".agent-user", place).map((entry) => entry.textContent!.includes("Hello there")))).toEqual([[true], [true]]);
    // Two boxes, one draft.
    const inView = $("textarea", side)[0] as HTMLTextAreaElement;
    inView.value = "draft";
    act(() => void inView.dispatchEvent(new InputEvent("input", { bubbles: true })));
    expect(box().value).toBe("draft");
  });

  it("says whom a lane waits for, and ends the wait (HAR-4, HAR-8)", async () => {
    const [one, two] = await open("claude", "gpt");
    const name = agentHost().harness.laneOf(two)!.name;
    const lane = () => $(".harness-lane")[0];
    const ask = () => act(() => void agentHost().messages.send(one, name, "Look at a.txt"));
    ask();
    expect(submits.mock.contexts).toEqual([two]);
    expect(lane().getAttribute("aria-label")).toContain(", Waiting for another lane");
    expect($(".agent-wait", lane())[0].textContent).toBe(`Waiting for ${name} · 0:00Stop Waiting`);
    act(() => agentHost().harness.activate(one));
    box().focus();
    expect(press("ctrl+escape")).toBe(true);
    expect([$(".agent-wait").length, one.status.peek(), $(".agent-note", lane())[0].textContent]).toEqual([0, "idle", `You ended the wait for ${name}.`]);
    expect(cancels).not.toHaveBeenCalled();
    // The same with the mouse. The focus does not get lost with the button.
    ask();
    const stop = $(".agent-wait button")[0];
    stop.focus();
    act(() => stop.click());
    await settled();
    expect([$(".agent-wait").length, document.activeElement]).toEqual([0, box()]);
  });

  it("shows who a message is from, if not from the user (HAR-8)", async () => {
    const [one] = await open("claude");
    const from = { thread: "t", lane: "GPT-1" };
    act(() => {
      one.transcript.add({ type: "user", parts: [{ type: "text", text: "Look" }], from: { ...from, mode: "ask" } });
      one.transcript.add({ type: "user", parts: [{ type: "text", text: "It is fine" }], from: { ...from, kind: "answer" } });
      one.transcript.add({ type: "user", parts: [{ type: "text", text: "It ended" }], from: { ...from, kind: "failure" } });
      say(one, "Thanks");
    });
    expect($(".agent-user .agent-label").map((label) => label.textContent)).toEqual(["From GPT-1 · at most “Ask”", "Answer from GPT-1", "GPT-1 could not answer"]);
    expect($(".agent-user").map((entry) => entry.closest("[role=article]")!.getAttribute("aria-label"))).toEqual(["From GPT-1", "Answer from GPT-1", "GPT-1 could not answer", "You"]);
  });

  it("lets another lane review what one changed, and what it finds comes back (HAR-9)", async () => {
    const [one, two, three] = await open("claude", "gpt", "gpt");
    const changes = { root: "/work", diff: "--- a/a.txt\n+++ b/a.txt\n", files: 2, left: [] };
    const open_ = vi.spyOn(agentHost(), "openChanges").mockResolvedValue(changes);
    const review = vi.spyOn(agentHost(), "review").mockImplementation(() => undefined);
    const pick = vi.spyOn(quickInput, "pick").mockImplementation(choose(1));
    const name = (thread: Session) => agentHost().harness.laneOf(thread)!.name;
    phase(one, "busy");
    await act(() => reviewLane(one));
    expect([open_.mock.calls.length, notificationList.peek().at(-1)?.message]).toEqual([0, `${name(one)} is not done yet. What it changed can be reviewed when it is.`]);
    phase(one, "idle");
    await act(() => reviewLane(one));
    expect(labels(pick.mock.calls[0][0])).toEqual([name(two), name(three), "Claude", "GPT"]);
    expect((pick.mock.calls[0][1] as { placeholder: string }).placeholder).toBe(`Who reviews the 2 files that ${name(one)} changed?`);
    expect(review).toHaveBeenLastCalledWith(one, three, changes);
    expect(active()).toBe(name(one));
    // A new lane works in the same folder. The one that asks stays the active one.
    pick.mockImplementation(choose(3));
    await act(() => reviewLane(one));
    const fourth = agentHost().harness.lanes.peek()[3].thread;
    expect([fourth.agentName, fourth.home, active()]).toEqual(["GPT", "/work", name(one)]);
    expect(review).toHaveBeenLastCalledWith(one, fourth, changes);
    open_.mockRejectedValue(new Error("There is nothing."));
    await act(() => reviewLane(one));
    expect([review.mock.calls.length, notificationList.peek().at(-1)?.message]).toEqual([2, "There is nothing."]);
  });

  it("puts a handoff into the box of any lane, for the user to send (HAR-10)", async () => {
    const [one, two] = await open("claude", "gpt");
    const handoff = { id: "h", path: "/h.md", title: "Fix it", by: "Claude-9 (Claude)", created: Date.now(), text: "# State\nHalf done" };
    const { handoffs } = agentHost();
    vi.spyOn(handoffs, "list").mockResolvedValue([handoff]);
    const pick = vi.spyOn(quickInput, "pick").mockImplementation(choose(0));
    draftOf(two).value = "Only the tests.";
    await act(() => resumeFromHandoff());
    expect(pick.mock.calls[0][0]).toMatchObject([{ label: "Fix it", description: "Claude-9 (Claude) · now", detail: "Half done" }]);
    expect(labels(pick.mock.calls[1][0])).toEqual([agentHost().harness.laneOf(two)!.name, agentHost().harness.laneOf(one)!.name, "Claude", "GPT"]);
    await settled();
    // What was typed stays.
    expect([box().value, $(".harness-composer .agent-attachment").length || $(".harness-composer").some((el) => el.textContent!.includes("Handoff: Fix it"))]).toEqual(["Only the tests.", true]);
    expect(submits).not.toHaveBeenCalled();
    press("enter", box());
    await settled();
    expect(submits.mock.contexts).toEqual([two]);
    expect(submits.mock.calls[0][0]).toMatchObject([{ text: "Only the tests." }, { type: "resource", text: expect.stringMatching(/^This is a handoff from another session.*by Claude-9.*# State\nHalf done\n$/s) }]);
    // Or a new lane, which starts.
    pick.mockImplementationOnce(choose(0)).mockImplementationOnce(choose(3));
    await act(() => resumeFromHandoff());
    await settled();
    expect([agentHost().harness.active.peek()!.thread.agentName, agentHost().harness.lanes.peek().length, box().value]).toEqual(["GPT", 3, "Go on from this handoff."]);
    expect(starts).toHaveBeenCalledOnce();
  });

  it("saves a handoff of a thread in which something was said (HAR-10)", async () => {
    const [one] = await open("claude");
    const save = vi.spyOn(agentHost().handoffs, "save").mockResolvedValue({ id: "h", path: "/h.md", title: "Fix it", by: "", text: "" });
    await act(() => saveHandoff(one));
    expect(save).not.toHaveBeenCalled();
    act(() => void say(one, "Hello"));
    await act(() => saveHandoff(one));
    expect(save).toHaveBeenCalledWith(one);
    const toast = notificationList.peek().at(-1)!;
    expect([toast.message, toast.actions.map((action) => action.label)]).toEqual(["Handoff saved: “Fix it”", ["Resume…", "Open"]]);
    save.mockRejectedValue(new Error("It wrote nothing."));
    await act(() => saveHandoff(one));
    expect(notificationList.peek().at(-1)!.message).toBe("No handoff was saved. It wrote nothing.");
  });

  it("shows what a tool gets, if nothing else says what it does (HAR-8)", async () => {
    const [one] = await open("claude");
    const input = { lane: "GPT-1", message: "Look at this:\nand that" };
    act(() => void (one.pending.value = [{ id: 900, operation: { kind: "other", title: "send_message", targets: [], input }, content: [], turnLabel: "Allow This Tool for This Turn", canReject: true, more: [], answer: () => undefined }]));
    const card = $(".agent-permission-body")[0];
    expect($(".agent-label", card).map((label) => label.textContent)).toEqual(["lane", "message"]);
    expect($("pre", card).map((value) => value.textContent)).toEqual(["GPT-1", input.message]);
  });

  it("closes a lane without its thread, and deletes one in which nothing was said", async () => {
    const [one, two] = await open("claude", "gpt");
    act(() => void say(one, "Hello"));
    act(() => closeLane(one));
    act(() => closeLane(two));
    await settled();
    expect(agentHost().threads.peek()).toEqual([one]);
    expect($(".harness-empty").length).toBe(1);
  });

  it("brings back the lanes of last time, when asked (HAR-2)", async () => {
    const [one, two] = await open("claude", "gpt");
    const names = agentHost().harness.lanes.peek().map((lane) => lane.name);
    for (const made of [one, two]) act(() => void say(made, "Hello"));
    act(() => closeLane(two));
    act(() => closeLane(one));
    expect(lastLanes().map((lane) => lane.name)).toEqual([names[0]]);
    starts.mockClear();
    await settled();
    expect($(".harness-empty button")[0].textContent).toBe(`Bring Back ${names[0]}`);
    expect(document.activeElement).toBe($(".harness-empty button")[0]);
    act(bringBack);
    expect(agentHost().harness.lanes.peek().map((lane) => lane.name)).toEqual([names[0]]);
    expect(starts).not.toHaveBeenCalled();
  });

  it("warns once of lanes in the same files, and marks them (HAR-11)", async () => {
    const [one] = await open("claude", "gpt");
    expect($(".harness-note").length).toBe(1);
    expect($(".harness-lane-shares").length).toBe(2);
    act(() => $('.harness-note button[aria-label^="Do Not Say"]')[0].click());
    expect([$(".harness-note").length, $(".harness-lane-shares").length]).toEqual([0, 2]);
    act(() => openAsLane(thread()));
    expect($(".harness-note").length).toBe(1);
    act(() => void (one.worktree.value = { path: "/trees/one" } as never));
    expect($(".harness-lane-shares").length).toBe(2);
    expect($(".harness-lane")[0].querySelector(".harness-lane-shares")).toBeNull();
  });

  it("says that another lane changed the file that one wants to change (HAR-11)", async () => {
    const [one, two] = await open("claude", "gpt");
    const turn = say(two, "Go");
    two.transcript.changes.record(turn, [{ path: "/work/a.txt", before: "", after: "x" }]);
    ask(one, "/work/b.txt");
    expect($(".agent-permission .agent-note-warning")).toEqual([]);
    act(() => void (one.pending.value = []));
    ask(one);
    expect($(".agent-permission .agent-note-warning")[0].textContent).toContain(`${agentHost().harness.laneOf(two)!.name} changed this file`);
  });
});

describe("the keys of the Harness (HAR-5)", () => {
  it("go from lane to lane", async () => {
    await open("claude", "gpt", "claude");
    const names = agentHost().harness.lanes.peek().map((lane) => lane.name);
    const at = () => names.indexOf(active()!);
    expect(at()).toBe(2);
    press("cmd+alt+right");
    expect(at()).toBe(0);
    press("cmd+alt+left");
    expect(at()).toBe(2);
    press("ctrl+2");
    expect(at()).toBe(1);
    press("ctrl+9");
    expect(at()).toBe(1);
    await settled();
    expect(document.activeElement).toBe(box());
  });

  it("go to the next lane that needs the user: one that asks first, then one with a problem, then one that is done", async () => {
    const [one, two, three, four] = await open("claude", "gpt", "claude", "gpt");
    phase(three, "busy");
    phase(one, "error");
    ask(two);
    const thread = () => agentHost().harness.active.peek()!.thread;
    expect(thread()).toBe(four);
    press("cmd+alt+down");
    expect(thread()).toBe(two);
    press("cmd+alt+down");
    expect(thread()).toBe(one);
    act(() => void (two.pending.value = []));
    phase(two, "busy");
    press("cmd+alt+down");
    expect(thread()).toBe(four);
  });

  it("add and close lanes", async () => {
    await open("claude", "gpt");
    const pick = vi.spyOn(quickInput, "pick").mockResolvedValue(undefined);
    press("cmd+n");
    await settled();
    expect((pick.mock.calls[0][0] as { label: string }[]).map((item) => item.label)).toEqual(["Claude", "GPT", "Manage Agents…"]);
    pick.mockRestore();
    act(() => box().focus());
    press("cmd+alt+w");
    expect(agentHost().harness.lanes.peek().length).toBe(1);
  });

  it("answer only the request of the active lane, and not one that has just come", async () => {
    const [one, two] = await open("claude", "gpt");
    const answers = [ask(one), ask(two)];
    press("cmd+enter");
    expect(answers.map((answer) => answer.mock.calls.length)).toEqual([0, 0]);
    await later();
    press("cmd+enter");
    expect(answers.map((answer) => answer.mock.calls)).toEqual([[], [[{ type: "once" }]]]);
    const second = ask(two);
    await later();
    press("cmd+shift+enter");
    expect(second).toHaveBeenCalledWith({ type: "turn" });
    const third = ask(two);
    await later();
    press("cmd+alt+enter");
    expect(third).toHaveBeenCalledWith({ type: "reject" });
    expect(answers[0]).not.toHaveBeenCalled();
    // Once the active lane asks nothing, the key goes to the one that does, and answers nothing.
    press("cmd+enter");
    await settled();
    expect(answers[0]).not.toHaveBeenCalled();
    expect(agentHost().harness.active.peek()!.thread).toBe(one);
    expect(document.activeElement!.closest("[data-permission]")).not.toBeNull();
    // The focus goes back to the box when the card goes.
    await later();
    press("cmd+enter");
    await settled();
    expect(answers[0]).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(box());
    // Also after a click, which gives the focus to the lane in WebKit.
    const fourth = ask(one);
    await later();
    act(() => $(".harness-lane")[0].focus());
    press("cmd+enter");
    await settled();
    expect(fourth).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(box());
  });

  it("stop the turn, and choose the mode and the options", async () => {
    const [one, two] = await open("claude", "gpt");
    phase(one, "busy");
    press("ctrl+escape");
    expect(cancels.mock.contexts).toEqual([two]);
    two.options.value = [{ id: "model", name: "Model", category: "model", type: "select", value: "a", values: [{ value: "a", name: "A" }, { value: "b", name: "B" }] }] as never;
    const set = vi.spyOn(two, "setOption").mockResolvedValue(undefined);
    const pick = vi.spyOn(quickInput, "pick").mockImplementation(async (items) => (items as readonly unknown[]).at(-1) as never);
    // The last one offered: Bypass is there only if the folder is trusted, and ends with the trust (SEC-2).
    press("cmd+.");
    await settled();
    expect([one.mode.peek(), two.mode.peek()]).toEqual(["ask", "acceptEdits"]);
    two.setMode("bypass");
    expect(two.mode.peek()).toBe("acceptEdits");
    trustedPaths.value = ["/"];
    press("cmd+.");
    await settled();
    expect([one.mode.peek(), two.mode.peek()]).toEqual(["ask", "bypass"]);
    trustedPaths.value = [];
    expect(two.mode.peek()).toBe("ask");
    press("cmd+alt+.");
    await settled();
    expect(set.mock.calls.map(([option, value]) => [option.id, value])).toEqual([["model", "b"]]);
    pick.mockRestore();
  });

  it("go to the transcript from the start of the box, scroll it meanwhile, and come back", async () => {
    await open("claude");
    act(() => box().focus());
    box().value = "some words";
    act(() => void box().dispatchEvent(new InputEvent("input", { bubbles: true })));
    box().setSelectionRange(4, 4);
    expect(press("cmd+up")).toBe(false);
    box().setSelectionRange(0, 0);
    expect(press("pagedown")).toBe(true);
    expect(document.activeElement).toBe(box());
    expect(press("cmd+up")).toBe(true);
    expect(document.activeElement).toBe($(".agent-transcript")[0]);
    await settled();
    press("cmd+down");
    expect(document.activeElement).toBe(box());
  });

  it("mean what they always do elsewhere", async () => {
    const [one, two] = await open("claude", "gpt");
    act(() => showThread(one));
    await settled();
    const inView = $("textarea", side)[0];
    act(() => inView.focus());
    expect([surface.peek(), currentThread.peek()]).toEqual(["view", one]);
    press("cmd+alt+left");
    press("ctrl+1");
    press("cmd+alt+w");
    expect(agentHost().harness.active.peek()!.thread).toBe(two);
    expect(agentHost().harness.lanes.peek().length).toBe(2);
    // This one works everywhere.
    press("ctrl+shift+cmd+i", inView);
    await settled();
    expect(document.activeElement).toBe(box());
    expect(currentThread.peek()).toBe(two);
  });

  it("are all for commands that there are", () => {
    for (const { command } of harnessKeys) expect(CommandsRegistry.getCommand(command), command).toBeDefined();
  });
});
