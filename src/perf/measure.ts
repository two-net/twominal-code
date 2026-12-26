// What `npm run perf` has the app do (SRS 5.1). Only its own build has this.
// The script (scripts/perf/run.mjs) starts the app with a folder whose
// `perf.json` says which scenario it is and where the result goes, and judges
// that. Here is only how to get the numbers.

import { effect } from "@preact/signals";
import { isResting } from "../base/motion";
import { isWindows } from "../base/os";
import { join } from "../base/paths";
import { monaco } from "../editor-core/monaco";
import { appQuit, readTextFile, stat, writeFile } from "../platform/ipc";
import { addLane, openAsLane } from "../workbench/agents/harness/harnessService";
import { agentHost, showThread } from "../workbench/agents/agentsService";
import { executeCommand } from "../workbench/commands";
import { configuration } from "../workbench/config/configuration";
import { saveFile } from "../workbench/editor/editorActions";
import { editors } from "../workbench/editor/editors";
import { createTerminal } from "../workbench/terminal/terminalService";
import { workspaceFolder } from "../workbench/workspace";
import { access, type AccessTask } from "./access";
import { agents, type AgentsTask } from "./agents";
import { crash } from "./crash";
import { features } from "./features";
import { blocks, during, moving, painted, sleep, type, until, type Frames } from "./frames";

interface Task {
  scenario: string;
  /** Where the result goes. */
  result: string;
  /** The thread with a long transcript. */
  thread?: string;
}
interface Started {
  readyAt: number;
  drawnAt: number;
}

/** What somebody might type: names, brackets, strings, comments and new lines. */
const CODE = `const total = items.filter((item) => item.count > 3).map((item) => item.name);
if (total.length === 0) return undefined;
// Names that come twice are counted once.
const seen = new Map<string, number>();
for (const name of total) seen.set(name, (seen.get(name) ?? 0) + 1);
return { first: total[0], last: total[total.length - 1], size: seen.size };
`;

const file = (path: string) => join(workspaceFolder()!, path);
/** Has a terminal write this many lines. */
const printed = (count: number) => (isWindows() ? `1..${count} | % { "line $_ of a long output => with != some <= ligatures" }` : `seq -f 'line %g of a long output => with != some <= ligatures' 1 ${count}`);
const run = (command: string, ...args: unknown[]) => executeCommand(command, ...args);

async function open(path: string, line = 1): Promise<monaco.editor.ICodeEditor> {
  await editors.openFile(file(path), { preview: false });
  await until(() => editors.activeCodeEditor()?.getModel()?.uri.fsPath === file(path), `${path} is shown`);
  const editor = editors.activeCodeEditor()!;
  editor.setPosition({ lineNumber: line, column: editor.getModel()!.getLineMaxColumn(line) });
  editor.revealLineInCenter(line);
  editor.focus();
  await until(() => editor.hasTextFocus(), "the editor has the focus");
  await painted();
  return editor;
}

/** Turns the wheel over an element, once for each frame. */
function wheel(over: Element, deltaY: number): void {
  const { left, top, width, height } = over.getBoundingClientRect();
  over.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true, clientX: left + width / 2, clientY: top + height / 2 }));
}
/** There and back again. */
const thereAndBack = (elapsed: number, every: number) => (Math.floor(elapsed / every) % 2 ? -1 : 1);

async function scrolling(thread: string): Promise<Record<string, Frames>> {
  const result: Record<string, Frames> = {};
  const editor = await open("src/big.ts", 100);
  await sleep(8000);
  const lines = editor.getDomNode()!.querySelector(".view-lines")!;
  const top = editor.getScrollTop();
  let moved = false;
  result.editor = await during(6000, (elapsed) => {
    wheel(lines, 90 * thereAndBack(elapsed, 3000));
    moved ||= editor.getScrollTop() > top + 5000;
  });
  if (!moved) throw new Error("The editor did not scroll.");

  await open("many/file-1500.ts");
  await sleep(1000);
  const tree = document.querySelector('[role="tree"]')!;
  if (tree.scrollHeight < 20_000) throw new Error("The Explorer has too few rows.");
  result.explorer = await during(6000, (elapsed) => (tree.scrollTop += 90 * thereAndBack(elapsed, 3000)));

  const terminal = await createTerminal();
  await sleep(2500);
  terminal.sendText(printed(5000), true);
  await sleep(3000);
  const { buffer } = (terminal as unknown as { xterm: { buffer: { active: { viewportY: number } } } }).xterm;
  const screen = terminal.element.querySelector(".xterm-screen")!;
  const from = buffer.active.viewportY;
  moved = false;
  result.terminal = await during(6000, (elapsed) => {
    wheel(screen, 60 * -thereAndBack(elapsed, 3000));
    moved ||= buffer.active.viewportY !== from;
  });
  if (!moved) throw new Error("The terminal did not scroll.");
  terminal.sendText(printed(400_000), true);
  result.terminalOutput = await during(5000, () => undefined);
  terminal.sendData("\x03");
  await run("workbench.action.togglePanel");

  await editors.openFile(join(workspaceFolder()!, "document.pdf"), { preview: false });
  await until(() => document.querySelector(".pdf-view .page .endOfContent"), "the PDF is drawn");
  await sleep(1000);
  const paper = document.querySelector(".pdf-scroll")!;
  if (paper.scrollHeight < 200_000) throw new Error("The PDF has too few pages.");
  result.pdf = await during(6000, (elapsed) => (paper.scrollTop += 90 * thereAndBack(elapsed, 3000)));
  await run("workbench.action.closeActiveEditor");

  const long = agentHost().thread(thread)!;
  await long.load();
  showThread(long);
  await sleep(1500);
  result.transcript = await scrollTranscript(6000, document.querySelector(".agent-transcript")!);
  return result;
}

const scrollTranscript = (ms: number, view: Element) =>
  during(ms, (elapsed) => {
    wheel(view, -90);
    view.scrollTop += -90 * thereAndBack(elapsed, ms * 0.7);
  });

async function animations(): Promise<Record<string, Frames>> {
  await open("src/changed.ts", 50);
  await open("src/big.ts", 100);
  await sleep(6000);
  const times = (count: number, command: string) => Array.from({ length: count }, () => () => run(command));
  return {
    sideBar: await moving(times(12, "workbench.action.toggleSidebarVisibility")),
    panel: await moving(times(12, "workbench.action.togglePanel")),
    tabs: await moving(times(12, "workbench.action.nextEditor")),
    palette: await moving(Array.from({ length: 12 }, (_, i) => () => run(i % 2 ? "workbench.action.closeQuickOpen" : "workbench.action.showCommands"))),
    split: await moving(Array.from({ length: 8 }, (_, i) => () => run(i % 2 ? "workbench.action.closeActiveEditor" : "workbench.action.splitEditorRight"))),
    appearance: await moving(Array.from({ length: 4 }, (_, i) => () => configuration.update("twominal.appearance.mode", i % 2 ? "dark" : "light"))),
  };
}

async function typing(): Promise<unknown> {
  const result: Record<string, unknown> = {};
  // Typing without Vim mode first, which is on by default (A3).
  await configuration.update("twominal.vim.enabled", false);
  for (const [path, times] of [["src/big.ts", 2], ["src/changed.ts", 1]] as const) {
    const editor = await open(path, 5001);
    // The language's program reads the project first.
    await sleep(15_000);
    editor.focus();
    const before = editor.getModel()!.getVersionId();
    result[path] = await type(CODE.repeat(times));
    if (editor.getModel()!.getVersionId() < before + CODE.length) throw new Error("The keys did not arrive.");
  }
  await configuration.update("twominal.vim.enabled", true);
  const editor = await open("src/big.ts", 5001);
  await sleep(2000);
  editor.focus();
  await type("o");
  const before = editor.getModel()!.getVersionId();
  result.vim = await type(CODE);
  if (editor.getModel()!.getVersionId() < before + CODE.length / 2) throw new Error("The keys did not arrive in Vim mode.");
  return result;
}

async function large(): Promise<unknown> {
  const from = performance.now();
  const opened = await blocks(async () => {
    await editors.openFile(file("large.log"), { preview: false });
    await until(() => document.querySelector(".editor-group.active .view-line")?.textContent?.trim(), "the text is there");
    await painted();
    return performance.now() - from;
  });
  const after = await blocks(() => sleep(8000));
  // It was opened as the app comes, with Vim mode (A3). The text is typed without it.
  await configuration.update("twominal.vim.enabled", false);
  const editor = editors.activeCodeEditor()!;
  const model = editor.getModel()!;
  const line = Math.floor(model.getLineCount() / 2);
  editor.setPosition({ lineNumber: line, column: 1 });
  editor.revealLineInCenter(line);
  editor.focus();
  await sleep(1000);
  const before = model.getVersionId();
  const typed = await type(CODE.slice(0, 220));
  if (model.getVersionId() < before + 220) throw new Error("The keys did not arrive in the large file.");
  const scrolled = await during(4000, (elapsed) => wheel(editor.getDomNode()!.querySelector(".view-lines")!, 90 * thereAndBack(elapsed, 2000)));
  await sleep(3000);
  const { activeInput } = editors;
  if (activeInput?.kind !== "text") throw new Error("The large file is not shown.");
  const wanted = new TextEncoder().encode(model.getValue()).length;
  const saving = performance.now();
  const saved = await blocks(() => saveFile(activeInput.file));
  const saveMs = Math.round(performance.now() - saving);
  // It counts only if all of it is in the file.
  const { size } = await stat(file("large.log"));
  if (!saved.result || activeInput.file.dirty.peek() || size !== wanted) throw new Error(`The file was not saved: it has ${size} bytes, and should have ${wanted}.`);
  return { lines: model.getLineCount(), openMs: Math.round(opened.result), openBlocks: opened.blocks, afterBlocks: after.blocks, typing: typed, scroll: scrolled, saveMs, saveBlocks: saved.blocks };
}

async function lanes(thread: string): Promise<unknown> {
  await until(() => agentHost().thread(thread), "the threads are known");
  const long = agentHost().thread(thread)!;
  const reading = performance.now();
  await long.load();
  const readMs = Math.round(performance.now() - reading);
  openAsLane(long);
  await run("workbench.action.closeSidebar");
  for (let i = 0; i < 3; i++) await addLane("scripted");
  const { harness } = agentHost();
  await until(() => harness.lanes.peek().length === 4, "there are four lanes");
  await sleep(4000);
  for (const lane of harness.lanes.peek()) void lane.thread.submit([{ type: "text", text: "stream 75" }]);
  await until(() => harness.lanes.peek().every((lane) => lane.thread.status.peek() === "busy"), "every lane is busy");
  await sleep(3000);
  const items = long.transcript.length.peek();
  const streaming = await blocks(() => during(10_000, () => undefined));
  const view = document.querySelector(`[data-lane="${thread}"] .agent-transcript`)!;
  const scrolled = await blocks(() => scrollTranscript(20_000, view));
  // To the top and back, as with the keys.
  const key = (name: string) => view.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  let step = 0;
  const jumps = await blocks(() =>
    during(12_000, (elapsed) => {
      if (elapsed > step * 1000) key(step++ % 2 ? "End" : "Home");
    }),
  );
  harness.activate(harness.lanes.peek()[1].thread);
  const box = document.querySelector<HTMLElement>(".harness-composer textarea, .harness-composer [contenteditable]")!;
  box.focus();
  const typed = await type("Please look at the second test as well, it seems to fail now and then. ");
  const busy = harness.lanes.peek().filter((lane) => lane.thread.status.peek() === "busy").length;
  if (busy < 4) throw new Error(`Only ${busy} lanes were still busy at the end.`);
  return { items, readMs, streaming: streaming.result, streamingBlocks: streaming.blocks, scroll: scrolled.result, scrollBlocks: scrolled.blocks, jumps: jumps.result, jumpBlocks: jumps.blocks, typing: typed, drawn: view.querySelectorAll(".agent-entry").length };
}

/** A window as somebody leaves it: a file, a terminal, and nothing to do. */
async function idle(): Promise<void> {
  await createTerminal();
  await open("src/big.ts", 100);
}

/** For somebody who looks for the reason: what happened to the box that takes the keys while nobody used the window. */
function watchRest(result: string): void {
  const from = Date.now();
  const seen: string[] = [];
  const note = (what: string) => {
    const box = document.activeElement as HTMLTextAreaElement;
    seen.push(`${((Date.now() - from) / 1000).toFixed(1)} s ${what}: ${box?.className.split(" ")[0]} ${box?.value?.length} characters, ${box?.selectionStart}-${box?.selectionEnd}`);
  };
  document.addEventListener("selectionchange", () => note("selection"));
  effect(() => note(isResting.value ? "rests" : "is used"));
  setTimeout(() => void writeFile(`${result}.rest`, new TextEncoder().encode(seen.join("\n"))), 60_000);
}

const SCENARIOS: Record<string, (task: Task) => Promise<unknown>> = {
  start: async () => {
    // Frames also show when the app itself holds the window up, which the page's own timers do not notice.
    const { blocks: after, result } = await blocks(() => during(4000, () => undefined));
    return { after: [...after, result.longest] };
  },
  prepare: async () => {
    await open("many/file-1.ts");
    await open("src/big.ts", 100);
    // Until the session is saved.
    await sleep(4000);
  },
  typing,
  scrolling: ({ thread }) => scrolling(thread!),
  animations,
  large,
  lanes: ({ thread }) => lanes(thread!),
  idle,
};

/** Does what the folder's `perf.json` says. */
export async function measure(started: Started): Promise<void> {
  const folder = workspaceFolder();
  const text = folder && (await readTextFile(join(folder, "perf.json")));
  if (!text) return;
  const task = JSON.parse(text) as Task;
  if (task.scenario.startsWith("crash-")) return crash(task, open);
  if (task.scenario.startsWith("access-")) return access(task as AccessTask, open);
  const say = (result: object) => writeFile(task.result, new TextEncoder().encode(JSON.stringify({ started, ...result })));
  if (task.scenario.startsWith("features-")) return features(task, open, say);
  if (task.scenario === "agents") return agents(task as unknown as AgentsTask, say);
  try {
    // A window that is covered, or a computer that saves power, draws less often.
    let still = task.scenario === "start" ? undefined : await during(1000, () => undefined);
    // What begins with the window may still be at work.
    for (let i = 0; still && still.fps < 57 && i < 10; i++) still = await during(1000, () => undefined);
    if (still && still.fps < 57) throw new Error(`The window draws only ${still.fps} frames a second at rest. Is it covered, or does the computer save power?`);
    const result = await SCENARIOS[task.scenario](task);
    await say({ still, result });
  } catch (error) {
    await say({ error: error instanceof Error ? `${error.message}\n${error.stack}` : String(error) });
  }
  if (task.scenario === "idle") return watchRest(task.result);
  await appQuit().catch(() => undefined);
}
