// The process of an agent and the connection to it: starting it, shaking hands,
// ending it. Threads, inline assist and short questions all begin here.

import { t } from "../base/l10n";
import { agentSend, agentStart, agentStop } from "../platform/ipc";
import type { LaunchPlan } from "./catalog";
import { endedProblem, ProblemError } from "./problems";
import { connect } from "./protocol/connect";
import type { AgentConnection, AgentRequests, ContentPart, SessionEvent } from "./protocol/types";
import { RpcPeer } from "./rpc";
import type { AgentServices } from "./session";

/** One agent process and the conversation with it. */
export interface Run {
  process?: number;
  rpc?: RpcPeer;
  connection?: AgentConnection;
  sessionId?: string;
  /** The session is open: prompts can be sent. */
  opened: boolean;
  log: string[];
  /** This app ended it. */
  stopping: boolean;
  /** The tools this app has for it. */
  tools?: { close(): void };
}

export const newRun = (): Run => ({ log: [], opened: false, stopping: false });

const HANDSHAKE_LIMIT = 120_000;

function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** A file's path with its lines, or another address, to be read by people. */
export function placeOf(uri: string): string {
  try {
    return decodeURIComponent(uri.replace(/^[a-z]+:\/\/(?:\/(?=[a-z]:))?/i, ""));
  } catch {
    return uri;
  }
}

/** Text that goes along, for an agent that takes only messages. */
export function inText({ uri, text }: ContentPart & { type: "resource" }): ContentPart {
  // Longer than any fence in the text itself.
  const fence = "`".repeat(Math.max(3, ...(text.match(/`{3,}/g) ?? []).map((ticks) => ticks.length + 1)));
  return { type: "text", text: `\n\n${placeOf(uri)}:\n${fence}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}\n` };
}

/** Ends the process, if it runs. */
export function closeRun(run: Run): void {
  run.rpc?.close();
  run.tools?.close();
  if (run.process !== undefined) void agentStop(run.process).catch(() => undefined);
}

/** Starts an agent and shakes hands with it. */
export async function openConnection(
  run: Run,
  plan: LaunchPlan,
  cwd: string,
  services: AgentServices,
  name: string,
  requests: AgentRequests,
  onEvent: (sessionId: string, event: SessionEvent) => void,
  onExit: (code: number | null, signal: number | null) => void,
): Promise<AgentConnection> {
  const onMessage: ((message: string) => void)[] = [];
  const exited = new Promise<never>((_, reject) => {
    const process = agentStart({ command: plan.command, args: plan.args, env: plan.env, cwd }, (event) => {
      if (event.kind === "message") for (const listener of onMessage) listener(event.body);
      else if (event.kind === "log") {
        run.log.push(event.text);
        if (run.log.length > 50) run.log.shift();
        services.log(name, event.text);
      } else {
        run.rpc?.close();
        reject(new ProblemError(endedProblem(name, event.code, event.signal, run.log)));
        if (run.connection) onExit(event.code, event.signal);
      }
    });
    process.then((id) => {
      run.process = id;
      // Ended while it was starting.
      if (run.stopping) void agentStop(id).catch(() => undefined);
    }, reject);
    run.rpc = new RpcPeer({
      send: (message) => void process.then((id) => agentSend(id, message)).catch(() => undefined),
      onMessage: (listener) => onMessage.push(listener),
      onClose: () => undefined,
      close: () => undefined,
    });
  });
  // Nobody may be waiting for this any more when it happens.
  exited.catch(() => undefined);
  const shaken = connect(run.rpc!, { version: services.version }, requests, onEvent);
  // The process ending closes the conversation; why it ended says more.
  shaken.catch(() => undefined);
  return within(Promise.race([exited, shaken.catch((error: unknown) => Promise.race([exited, later(error)]))]), HANDSHAKE_LIMIT, t("{0} did not answer. It may not be an agent that speaks the Agent Client Protocol.", name));
}

/** Rejects a moment later, so that a better reason can come first. */
const later = (error: unknown) => new Promise<never>((_, reject) => setTimeout(() => reject(error), 200));

/** A short conversation that opens no session: to list sessions, or to sign in. */
export async function withAgent<T>(
  agent: { id: string; name: string },
  cwd: string,
  services: AgentServices,
  work: (connection: AgentConnection, plan: LaunchPlan) => Promise<T>,
): Promise<T> {
  const run = newRun();
  const no = () => {
    throw new Error(t("There is no session."));
  };
  const requests: AgentRequests = {
    permission: async () => undefined,
    readTextFile: async () => no(),
    writeTextFile: async () => no(),
    createTerminal: async () => no(),
    terminalOutput: no,
    waitForTerminal: async () => no(),
    killTerminal: no,
    releaseTerminal: no,
  };
  try {
    const plan = await services.launchPlan(agent.id, cwd);
    const connection = await openConnection(run, plan, cwd, services, agent.name, requests, () => undefined, () => undefined);
    return await work(connection, plan);
  } finally {
    run.stopping = true;
    closeRun(run);
  }
}
