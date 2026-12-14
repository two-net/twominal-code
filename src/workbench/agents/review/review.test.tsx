// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, string | null>());
const editor = vi.hoisted(() => ({ openFile: vi.fn(async () => undefined), openInput: vi.fn() }));
const notes = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const host = vi.hoisted(() => ({ agentHost: vi.fn(), currentThread: undefined as unknown, openPath: vi.fn(), groupForFiles: () => undefined }));
vi.mock("../agentsService", async () => {
  const { signal: make } = await import("@preact/signals");
  host.currentThread = make(undefined);
  return host;
});
vi.mock("../../editor/editors", () => ({ editors: editor }));
vi.mock("../../notifications/notifications", () => ({ notifications: notes }));
vi.mock("../../workspace", () => ({ onDidFilesChange: () => ({ dispose: () => undefined }) }));
vi.mock("../../../platform/ipc", () => ({ errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)) }));
vi.mock("../../../editor-core/textFiles", async () => ({ textFiles: { files: (await import("@preact/signals")).signal([]) } }));
vi.mock("../../../editor-core/workspaceEdit", () => ({
  presentText: async (path: string) => disk.get(path) ?? null,
  setFileText: async (path: string, text: string | null) => void disk.set(path, text),
}));
vi.mock("../parts", () => ({ ExactText: ({ text }: { text: string }) => text, DiffSign: ({ type }: { type: string }) => ({ added: "+", removed: "−" })[type] ?? " " }));

import { Review } from "../../../agent-host/review";
import type { AgentSession } from "../../../agent-host/session";
import { Transcript } from "../../../agent-host/transcript";
import { ReviewPage } from "./ReviewPage";
import { openReview, pageFocus, reviewFor, setReviewPage } from "./reviewService";
import { ChangesBar, TurnChangesView } from "./ThreadChanges";

setReviewPage(() => ({}) as never);

let root: HTMLElement;
let threads: AgentSession[];
beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  vi.clearAllMocks();
  disk.clear();
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
});

const lines = (...at: [number, string][]) => Array.from({ length: 20 }, (_, i) => at.find(([line]) => line === i + 1)?.[1] ?? `line ${i + 1}`).join("\n") + "\n";

/** A thread whose agent changed these files in one turn. */
function changed(files: Record<string, [string | null, string | null]>): AgentSession {
  const transcript = new Transcript();
  transcript.changes.record(
    "turn",
    Object.entries(files).map(([path, [before, after]]) => ({ path, before, after })),
  );
  for (const [path, [, after]] of Object.entries(files)) disk.set(path, after);
  const known = { note: () => undefined } as never;
  const thread = { id: `t${Math.random()}`, agentName: "Scripted", title: signal("Fix it"), transcript, review: new Review(transcript.changes, known, async () => undefined), shortPath: (path: string) => path.replace("/work/", ""), worktree: signal(undefined), isGone: () => false } as unknown as AgentSession;
  threads = [thread];
  host.agentHost.mockReturnValue({ threads: signal(threads) });
  (host.currentThread as ReturnType<typeof signal<unknown>>).value = thread;
  return thread;
}

const draw = async (what: preact.ComponentChild) => {
  act(() => render(what, root));
  await settled();
};
const settled = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const rows = () => [...root.querySelectorAll<HTMLElement>(".agent-review-row")];
const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent === label)!;
const press = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

describe("the review page (AP-4)", () => {
  const two = () => changed({ "/work/src/a.ts": [lines(), lines([3, "x"], [15, "y"])], "/work/new.ts": [null, "one\ntwo\n"] });

  it("lists every file with its changes", async () => {
    const thread = two();
    act(() => openReview(thread));
    await draw(<ReviewPage />);
    expect(root.querySelector("h1")?.textContent).toBe("2 files changed +4 −2");
    expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual([
      "src/a.ts, 2 lines added, 2 lines removed",
      "Change 1 of 2, line 3: 1 line added, 1 line removed",
      "Change 2 of 2, line 15: 1 line added, 1 line removed",
      "new.ts, New file, 2 lines added, 0 lines removed",
      "Change 1 of 1, line 1: 2 lines added, 0 lines removed",
    ]);
    expect([...rows()[1].querySelectorAll(".agent-diff-line")].map((line) => line.textContent)).toEqual([" line 1", " line 2", "−line 3", "+x", " line 4", " line 5"]);
  });

  it("is worked with the keyboard, which stays in the list", async () => {
    const thread = two();
    act(() => openReview(thread));
    await draw(<ReviewPage />);
    act(() => rows()[0].focus());
    press("ArrowDown");
    expect(pageFocus.value).toMatchObject({ path: "/work/src/a.ts", hunk: { modifiedStart: 2 } });
    // What ⌘N does on it.
    const { path, hunk } = pageFocus.value!;
    await act(() => thread.review.reject(path, hunk).then(() => undefined));
    await settled();
    expect(disk.get(path)).toBe(lines([15, "y"]));
    expect(document.activeElement).toBe(rows()[1]);
    expect(pageFocus.value?.hunk?.modifiedStart).toBe(14);
    press("ArrowLeft");
    expect(document.activeElement).toBe(rows()[0]);
    press("ArrowLeft");
    expect(rows()[0].getAttribute("aria-expanded")).toBe("false");
    press("Enter");
    await settled();
    expect(editor.openFile).toHaveBeenCalledWith(path, expect.objectContaining({ selection: expect.objectContaining({ startLineNumber: 15 }) }));
  });

  it("accepts and rejects files, and takes back a rejection", async () => {
    const thread = two();
    act(() => openReview(thread));
    await draw(<ReviewPage />);
    act(() => button("Accept src/a.ts").click());
    await settled();
    expect(thread.transcript.changes.files.value.map((file) => file.path)).toEqual(["/work/new.ts"]);
    act(() => button("Reject new.ts").click());
    await settled();
    expect(disk.get("/work/new.ts")).toBeNull();
    expect(root.textContent).toContain("There are no changes to review.");
    const [message, { actions }] = notes.info.mock.calls[0];
    expect([message, actions[0].label]).toEqual(["Rejected the changes in new.ts.", "Undo"]);
    await act(async () => actions[0].run());
    await settled();
    expect(disk.get("/work/new.ts")).toBe("one\ntwo\n");
    expect(thread.transcript.changes.files.value.map((file) => file.path)).toEqual(["/work/new.ts"]);
  });
});

describe("in the thread", () => {
  it("counts what is open, until it is accepted", async () => {
    const thread = changed({ "/work/a.ts": [lines(), lines([3, "x"])] });
    await draw(<ChangesBar thread={thread} />);
    expect(root.querySelector(".agent-tool-title")?.textContent).toBe("1 file changed +1 −1");
    act(() => button("Accept All").click());
    await settled();
    expect(root.textContent).toBe("");
    expect(disk.get("/work/a.ts")).toBe(lines([3, "x"]));
  });

  it("undoes a turn, names what it left, and does it again (AP-5)", async () => {
    const thread = changed({ "/work/a.ts": [lines(), lines([3, "x"])], "/work/b.ts": [lines(), lines([3, "x"])] });
    disk.set("/work/b.ts", lines([3, "mine"]));
    await draw(<TurnChangesView turn="turn" thread={thread} />);
    act(() => button("Undo Turn").click());
    await settled();
    expect([disk.get("/work/a.ts"), disk.get("/work/b.ts")]).toEqual([lines(), lines([3, "mine"])]);
    expect(notes.warn.mock.calls[0][0]).toContain("b.ts: The same lines were changed since.");
    expect(root.querySelector(".agent-tool-title")?.textContent).toContain("Undone: ");
    act(() => button("Redo Turn").click());
    await settled();
    expect(disk.get("/work/a.ts")).toBe(lines([3, "x"]));
  });
});

describe("whose changes a file shows", () => {
  it("is the shown thread's, or else another's", () => {
    const first = changed({ "/work/a.ts": [lines(), lines([3, "x"])] });
    const second = changed({ "/work/a.ts": [lines(), lines([4, "y"])], "/work/b.ts": [null, "b"] });
    host.agentHost.mockReturnValue({ threads: signal([first, second]) });
    const shown = host.currentThread as ReturnType<typeof signal<unknown>>;
    expect(reviewFor("/work/a.ts")?.thread).toBe(second);
    shown.value = first;
    expect(reviewFor("/work/a.ts")?.thread).toBe(first);
    expect(reviewFor("/work/b.ts")?.thread).toBe(second);
    expect(reviewFor("/work/c.ts")).toBeUndefined();
  });
});
