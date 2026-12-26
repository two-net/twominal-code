// What `npm run crash` has the app do (SRS REL-1 to REL-3). The page works as a
// user would, and asks the script (scripts/crash/run.mjs) to end something.
// After that, the next page says what it has. The script judges.

import { agentHost, openAgentsPage, openThreads, showThread } from "../workbench/agents/agentsService";
import { openHarness } from "../workbench/agents/harness/harnessService";
import { executeCommand } from "../workbench/commands";
import { saveFile } from "../workbench/editor/editorActions";
import { searchExtensions } from "../workbench/extensions/ExtensionsView";
import { installFromVsix } from "../workbench/extensions/extensionsService";
import { extensionHost } from "../workbench/extensions/host/hostService";
import { notificationList } from "../workbench/notifications/notifications";
import { repositoryFor } from "../workbench/scm/scmService";
import { createTerminal } from "../workbench/terminal/terminalService";
import { workspaceFolder } from "../workbench/workspace";
import type { AgentSession } from "../agent-host/session";
import { monaco } from "../editor-core/monaco";
import { textFiles } from "../editor-core/textFiles";
import { dirname, join } from "../base/paths";
import { appQuit, extensionsSearch, stat, writeFile } from "../platform/ipc";
import { sleep, until } from "./frames";

export interface CrashTask {
  scenario: string;
  /** Where the result goes. Next to it are what the page asks for, and how far it is. */
  result: string;
  /** The computer is slow: no time limit that is meant for a user's. */
  slow?: boolean;
}
type Open = (path: string, line?: number) => Promise<monaco.editor.ICodeEditor>;

const utf8 = new TextEncoder();
const write = (path: string, text: string) => writeFile(path, utf8.encode(text));
const said = () => notificationList.peek().map(({ message }) => message);
/** Of the page: what is left of the window without its frame and menu bar. */
const size = () => `${innerWidth} × ${innerHeight}`;

/** Has the script end something, and goes on when it has. */
export async function ask(task: CrashTask, what: string): Promise<void> {
  const file = `${task.result}.ask`;
  await write(file, what);
  while (await stat(file).then(() => true, () => false)) await sleep(50);
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One key after the other, without a pause, until the app ends. */
async function typing(task: CrashTask, open: Open): Promise<never> {
  const editor = await open("src/changed.ts", 100);
  for (let count = 1; ; count++) {
    editor.trigger("keyboard", "type", { text: "x" });
    void write(`${task.result}.progress`, `${count} `);
    await sleep(50);
  }
}

/** Changes a large file and saves it, again and again, until the app ends. */
async function saving(task: CrashTask, open: Open): Promise<never> {
  const editor = await open("large.log");
  const model = editor.getModel()!;
  const file = textFiles.byUri(model.uri.toString())!;
  for (let count = 1; ; count++) {
    editor.executeEdits("crash", [{ range: new monaco.Range(1, 1, 1, model.getLineMaxColumn(1)), text: `saved ${String(count).padStart(6, "0")}` }]);
    if (!(await saveFile(file))) throw new Error(`The file was not saved: ${said().join(" ")}`);
    await write(`${task.result}.progress`, `${count} `);
  }
}

/** What is there after the app, or the page, has started again. */
async function look() {
  await sleep(1500);
  const files = textFiles.files.peek().map(async (file) => {
    const text = file.model.getValue();
    const end = text.indexOf("\n");
    return { path: file.path, dirty: file.dirty.peek(), line100: file.model.getLineCount() >= 100 ? file.model.getLineContent(100) : "", first: text.slice(0, end), rest: await hash(text.slice(end)) };
  });
  return { files: await Promise.all(files), size: size(), said: said() };
}

/** The extension host ends three times. The window goes on, and the user starts it again. */
async function host(task: CrashTask, open: Open) {
  const editor = await open("src/changed.ts", 100);
  const runs = () => extensionHost.state.peek() === "running";
  await until(runs, "extensions run");
  for (let i = 0; i < 3; i++) {
    const before = extensionHost.run;
    await ask(task, "host");
    if (i < 2) await until(() => runs() && extensionHost.run !== before, "extensions run again");
  }
  await until(() => extensionHost.state.peek() === "failed", "the extension host stays off");
  editor.trigger("keyboard", "type", { text: "typed without extensions" });
  const file = textFiles.byUri(editor.getModel()!.uri.toString())!;
  const saved = await saveFile(file);
  await executeCommand("workbench.view.extensions");
  const button = () => document.querySelector<HTMLButtonElement>(".extensions-restart button");
  await until(button, "the Extensions view offers to start them again");
  button()!.click();
  await until(runs, "extensions run after the user has started them");
  await until(() => !button(), "the offer is gone");
  return { saved: saved && !file.dirty.peek(), said: said() };
}

/** One of two agents ends in the middle of its work. */
async function agent() {
  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  const threads = [agents.create("scripted", workspaceFolder()!), agents.create("scripted", workspaceFolder()!)];
  const tell = async (thread: AgentSession, text: string) => {
    await thread.submit([{ type: "text", text }]);
    await until(() => ["idle", "error"].includes(thread.status.peek()), `"${text}" is done`);
    return thread.status.peek();
  };
  const [one, two] = threads;
  const before = [await tell(one, "say one"), await tell(two, "say two")];
  const crashed = [await tell(one, "crash"), one.problem.peek()?.kind];
  const other = await tell(two, "say three");
  await one.restart();
  const again = [await tell(one, "say four"), one.problem.peek()?.message];
  return { before, crashed, other, again };
}

/** The page itself ends, with something unsaved and a program in a terminal. */
async function page(task: CrashTask, open: Open): Promise<never> {
  const editor = await open("src/changed.ts", 100);
  await createTerminal();
  editor.trigger("keyboard", "type", { text: "typed before the page ended" });
  await sleep(2000);
  await ask(task, "page");
  throw new Error("The page did not end.");
}

/** What everybody does: a change that the language's extension looks at, a command in a terminal, and a commit. */
async function work(open: Open) {
  const editor = await open("a.ts");
  const model = editor.getModel()!;
  const file = textFiles.byUri(model.uri.toString())!;
  // Only the extension for TypeScript knows that this is wrong.
  editor.executeEdits("crash", [{ range: new monaco.Range(2, 1, 2, 1), text: 'export const two: number = "two";\n' }]);
  await until(() => monaco.editor.getModelMarkers({ resource: model.uri }).some(({ message }) => message.includes("not assignable")), "an extension finds the mistake", 60_000);
  if (!(await saveFile(file))) throw new Error(`The file was not saved: ${said().join(" ")}`);

  const terminal = await createTerminal();
  await sleep(2500);
  terminal.sendText("echo $((40 + 2)) > terminal.txt", true);
  const made = join(workspaceFolder()!, "terminal.txt");
  for (let i = 0; i < 100 && !(await stat(made).then(({ size }) => size > 0, () => false)); i++) await sleep(100);

  await until(() => repositoryFor(file.path!), "the repository is known");
  const committed = await repositoryFor(file.path!)!.commit("Made by the app", { all: true });
  return { editor, terminal, committed };
}

/** What somebody does in a day, in the app as it is installed. The rest is for the next start. */
async function day(task: CrashTask, open: Open) {
  const { editor, terminal, committed } = await work(open);
  const ended = new Promise<number | null>((done) => terminal.onExit(done));
  terminal.sendText("exit", true);
  const code = await Promise.race([ended, sleep(20_000).then(() => "still running")]);

  await installFromVsix(join(dirname(task.result), "toy.vsix"));
  const greeting = await executeCommand("toy.greet", "you");
  // The registry is asked through the app's own connection, with the certificates of the system.
  const registry = await extensionsSearch("", { sort: "downloadCount", offset: 0, size: 5 }).then(({ extensions }) => extensions.length, String);

  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  const thread = agents.create("scripted", workspaceFolder()!);
  await thread.submit([{ type: "text", text: "say hello" }]);
  await until(() => ["idle", "error"].includes(thread.status.peek()), "the agent has answered");
  showThread(thread);

  await createTerminal();
  editor.setPosition({ lineNumber: 1, column: 1 });
  editor.trigger("keyboard", "type", { text: "// kept, and not saved" });
  await sleep(2000);
  await ask(task, "picture");
  return { committed, code, greeting, registry, agent: thread.status.peek(), size: size(), said: said() };
}

/** The app has no network. Everything but the models of agents works, and each place for agents says so. */
async function offline(_task: CrashTask, open: Open) {
  const { editor, committed } = await work(open);
  const notes: Record<string, string> = {};
  const note = async (place: string, selector: string) => {
    const found = () => document.querySelector(selector)?.textContent;
    await until(() => found()?.includes("You are offline"), `${place} says that there is no network`);
    notes[place] = found()!;
  };
  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  openThreads();
  await note("The Agents view", ".agents-view > .agent-offline");
  const thread = agents.create("scripted", workspaceFolder()!);
  await thread.submit([{ type: "text", text: "say hello" }]);
  await until(() => ["idle", "error"].includes(thread.status.peek()), "the agent has answered");

  editor.focus();
  await executeCommand("twominal.inlineAssist.start");
  await note("Inline assist", ".inline-assist-box .agent-offline");
  openHarness();
  await note("The Harness", ".harness > .agent-offline");
  openAgentsPage();
  await note("The Agents page", ".agents-page .agent-offline");
  await executeCommand("workbench.view.extensions");
  searchExtensions("theme", true);
  await note("The search for extensions", ".extensions-view [role=alert]");
  return { committed, agent: thread.status.peek(), notes };
}

const SCENARIOS: Record<string, (task: CrashTask, open: Open) => Promise<unknown>> = { typing, saving, look, host, agent, page, day, offline };

/** Does what the folder's `perf.json` says, if that is a crash. The script ends the app. */
export async function crash(task: CrashTask, open: Open): Promise<void> {
  const say = (result: object) => write(task.result, JSON.stringify(result));
  try {
    await say({ result: await SCENARIOS[task.scenario.replace("crash-", "")](task, open) });
    // With something that is not saved, and without a question.
    if (task.scenario === "crash-day") await appQuit();
  } catch (error) {
    await say({ error: error instanceof Error ? `${error.message}\n${error.stack}` : String(error) });
  }
}
