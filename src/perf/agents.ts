// What `npm run agents` has the app do (SRS §7, points 3 and 4): each agent is
// installed, signed in to and asked for one small change, which is allowed,
// looked at in the review and accepted. Then two of them send a message from
// lane to lane. The page presses the buttons that a user has. Signing in to a
// vendor is the user's own to do: the page waits for that.
//
// It allows what it has asked for and nothing else. What it tells the script
// (scripts/agents/run.mjs) are steps, names and versions: nothing that an
// agent says, and nothing of an account.

import type { PendingRequest, AgentSession } from "../agent-host/session";
import { PROFILES } from "../agent-host/profiles";
import { join } from "../base/paths";
import { readTextFile, writeFile } from "../platform/ipc";
import { agentHost, installAgent, installErrors, openAgentsPage, openThreads, showThread } from "../workbench/agents/agentsService";
import { addLane, openHarness } from "../workbench/agents/harness/harnessService";
import { openReview } from "../workbench/agents/review/reviewService";
import { workspaceFolder } from "../workbench/workspace";
import { sleep, until } from "./frames";

export interface AgentsTask {
  scenario: string;
  result: string;
  /** Ids of profiles, or of agents in the settings. */
  agents: readonly string[];
  /** Two of them to talk to each other. */
  lanes?: readonly [string, string];
  /** A file of the project, what is in it, and what is in it after the change. */
  change: { file: string; before: string; after: string };
  /** What to ask for. `{lane}` is the name of the other lane. */
  prompts: { change: string; lanes: string };
  /** What the other lane's answer has in it. */
  answer: string;
  /** There is no account: the page signs in by itself. */
  alone?: boolean;
}

type Steps = Partial<Record<"install" | "signIn" | "prompt" | "approve" | "review" | "accept", boolean>>;
interface Tried {
  agent: string;
  version?: string;
  steps: Steps;
  /** Why it did not go on, in the app's own words. */
  problem?: string;
}
interface Found {
  profiles: Record<string, Tried>;
  lanes?: { agents: string[]; passed: boolean; problem?: string };
}

/** Time for a person to sign in, and for a model to answer. */
const SIGN_IN = 20 * 60_000;
const TURN = 5 * 60_000;

const one = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((element) => element.getBoundingClientRect().width > 0);
async function press(selector: string, what: string): Promise<void> {
  await until(() => one(selector), `there is ${what}`);
  one(selector)!.click();
}
/** A second click so soon after a card came is taken for a double click (PermissionCard.tsx). */
const CARD = 600;

/** The agent that a profile means here: the first that this computer can have. */
function agentOf(id: string): string {
  const profile = PROFILES.find((one) => one.id === id);
  const { catalog } = agentHost();
  const found = profile?.agents.find((agent) => catalog.entry(agent)?.registry?.source) ?? (catalog.entry(id) && id);
  if (!found) throw new Error(`There is no agent for ${id} on this computer.`);
  return found;
}

type Judge = (request: PendingRequest) => boolean;
const isRead: Judge = ({ operation: { kind, targets, command } }) => (kind === "read" || kind === "search") && !command && targets.length > 0 && targets.every(({ outside, guarded }) => !outside && !guarded);

/** Whether a request is the change that was asked for, and only that. */
const isChange =
  ({ change }: AgentsTask): Judge =>
  ({ operation: { kind, targets, command }, content }) => {
    if (kind !== "edit" || command || targets.length !== 1 || targets[0]!.real !== join(workspaceFolder()!, change.file)) return false;
    const diffs = content.filter((part) => part.type === "diff");
    // An agent may show the whole file or only what it changes in it.
    return diffs.length > 0 && diffs.every(({ oldText, newText }) => (oldText ? change.before.replace(oldText, newText) : newText).trim() === change.after.trim());
  };

/** Answers the requests of a thread with the buttons of their cards, until `done`. What `allowed` does not know is refused. */
async function attend(thread: AgentSession, allowed: Judge, done: () => boolean, place: string): Promise<number> {
  let refused = 0;
  for (const end = Date.now() + TURN; !done(); await sleep(50)) {
    if (Date.now() > end) throw new Error("It took too long.");
    const request = thread.pending.peek()[0];
    if (!request) continue;
    const yes = allowed(request);
    if (!yes) refused++;
    await sleep(CARD);
    await press(`${place} [data-answer="${yes ? "once" : "reject"}"]`, "a button for the answer");
    await until(() => thread.pending.peek()[0] !== request, "the answer has arrived");
  }
  return refused;
}
const over = (thread: AgentSession) => ["idle", "error"].includes(thread.status.peek());

type Tell = (what: string) => Promise<unknown>;
/** Waits until the user has signed in. False: the agent was signed in before. */
async function signedIn(thread: AgentSession, task: AgentsTask, tell: Tell, place = ".agents-view"): Promise<boolean> {
  await until(() => over(thread), "the agent has started", TURN);
  if (thread.problem.peek()?.kind !== "signIn") {
    if (thread.problem.peek()) throw new Error(thread.problem.peek()!.message);
    return false;
  }
  await tell(`sign in to ${thread.agentName}`);
  if (task.alone) await press(`${place} .agent-problem .button`, "a button to sign in");
  // An attempt that failed leaves the problem there, and the user can try again.
  await until(() => !thread.problem.peek() && thread.status.peek() === "idle", "somebody has signed in", SIGN_IN);
  return true;
}

async function profile(id: string, task: AgentsTask, tried: Tried, tell: Tell): Promise<AgentSession> {
  const { catalog } = agentHost();
  const { steps } = tried;
  const path = join(workspaceFolder()!, task.change.file);
  await writeFile(path, new TextEncoder().encode(task.change.before));
  const agent = (tried.agent = agentOf(id));
  openAgentsPage();
  if (catalog.entry(agent)!.registry) {
    await tell(`install ${catalog.entry(agent)!.name}`);
    await installAgent(agent);
    const failed = installErrors.peek().get(agent);
    if (failed) throw new Error(failed.message);
  }
  await until(() => catalog.entry(agent)?.ready, "the agent can be started");
  const { installed } = catalog.entry(agent)!;
  if (installed) tried.version = installed.version;
  steps.install = true;

  const thread = agentHost().create(agent, workspaceFolder()!);
  openThreads();
  showThread(thread);
  void thread.start();
  steps.signIn = await signedIn(thread, task, tell);

  await tell(`ask ${thread.agentName} for a change`);
  const ask = async () => {
    void thread.submit([{ type: "text", text: task.prompts.change }]);
    await until(() => !over(thread), "the agent works").catch(() => undefined);
    let allowed = 0;
    const refused = await attend(thread, (request) => isRead(request) || (isChange(task)(request) && ++allowed > 0), () => over(thread), ".agents-view");
    return { allowed, refused };
  };
  let { allowed, refused } = await ask();
  // Some say only at the first prompt that nobody is signed in.
  if (thread.problem.peek()?.kind === "signIn") {
    steps.signIn = await signedIn(thread, task, tell);
    ({ allowed, refused } = await ask());
  }
  if (thread.problem.peek()) throw new Error(thread.problem.peek()!.message);
  steps.prompt = true;
  // Whether the last line ends is not what was asked about.
  const isChanged = async () => (await readTextFile(path))?.trim() === task.change.after.trim();
  if (!(await isChanged())) throw new Error(`The file is not as it was asked for, with ${allowed} changes allowed and ${refused} requests refused.`);
  if (!allowed) throw new Error("The agent changed the file without asking.");
  steps.approve = true;

  openReview(thread);
  const row = `.agent-review [data-path="${CSS.escape(path)}"]`;
  await until(() => one(row), "the review shows the file");
  const files = thread.transcript.changes.files.peek();
  if (files.length !== 1 || !thread.hasOpenChanges) throw new Error(`The review has ${files.length} files.`);
  steps.review = true;
  await press(".agent-review .button:not(.secondary)", "a button to accept all");
  await until(() => !thread.hasOpenChanges, "nothing is left to review");
  if (!(await isChanged())) throw new Error("The file is another one after it was accepted.");
  steps.accept = true;
  return thread;
}

/** One lane sends a message to the other, waits, and gets the answer. */
async function lanes(task: AgentsTask, pair: readonly string[], tell: Tell): Promise<void> {
  const agents = agentHost();
  openHarness();
  const opened = [];
  for (const id of pair) opened.push((await addLane(agentOf(id)))!);
  const [asker, asked] = opened.map((lane) => lane.thread) as [AgentSession, AgentSession];
  // Some want it again for each session.
  for (const thread of [asker, asked]) await signedIn(thread, task, tell, `[data-lane="${thread.id}"]`);
  await tell("have two lanes talk to each other");
  const [from, to] = opened.map((lane) => lane.name);
  let sent = 0;
  const isMessage: Judge = ({ operation: { title, kind, command, targets, input } }) => {
    if (command || targets.length || !["other", "think", "fetch"].includes(kind)) return false;
    if (/list_lanes/.test(`${title} ${JSON.stringify(input ?? "")}`)) return true;
    return /send_message/.test(`${title} ${JSON.stringify(input ?? "")}`) && ++sent === 1;
  };
  const told = (thread: AgentSession) => thread.transcript.items.flatMap(({ entry }) => (entry.peek().type === "user" ? [entry.peek() as { from?: { lane: string; kind?: string }; parts: unknown }] : [])).filter(({ from }) => from);
  let waited = false;
  let together = false;
  const watching = setInterval(() => {
    waited ||= asker.status.peek() === "waiting";
    together ||= waited && asked.status.peek() === "busy";
  }, 10);
  try {
    void asker.submit([{ type: "text", text: task.prompts.lanes.replaceAll("{lane}", to!) }]);
    const answered = () => told(asker).some(({ from }) => from!.kind === "answer") && over(asker) && over(asked);
    await Promise.all([attend(asker, isMessage, answered, `[data-lane="${asker.id}"]`), attend(asked, () => false, answered, `[data-lane="${asked.id}"]`)]);
  } finally {
    clearInterval(watching);
  }
  if (!told(asked).some((message) => message.from!.lane === from)) throw new Error("The other lane was not told who the message is from.");
  if (!waited || !together) throw new Error("The lane did not wait while the other one worked.");
  if (!JSON.stringify(told(asker).find(({ from }) => from!.kind === "answer")!.parts).includes(task.answer)) throw new Error("The answer is another one.");
  if (agents.harness.lanes.peek().length !== 2) throw new Error("There are not two lanes.");
}

/** Does what the folder's `perf.json` says. */
export async function agents(task: AgentsTask, say: (result: object) => Promise<unknown>): Promise<void> {
  const found: Found = { profiles: {} };
  const tell = (progress: string) => say({ progress, found });
  const words = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    const { catalog } = agentHost();
    if (!task.alone) await catalog.loadRegistry(true);
    await until(() => task.agents.every((id) => PROFILES.some((one) => one.id === id) || catalog.entry(id)), "the agents are known");
    for (const id of task.agents) {
      const tried: Tried = (found.profiles[id] = { agent: "", steps: {} });
      await profile(id, task, tried, tell).catch((error: unknown) => void (tried.problem = words(error)));
    }
    if (task.lanes) {
      const names = task.lanes.map((id) => found.profiles[id]?.agent || agentOf(id));
      found.lanes = { agents: names, passed: false };
      await lanes(task, task.lanes, tell).then(() => void (found.lanes!.passed = true), (error: unknown) => void (found.lanes!.problem = words(error)));
    }
    await say({ result: found });
  } catch (error) {
    await say({ error: words(error) });
  }
}
