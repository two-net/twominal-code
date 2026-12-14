// The tools that a lane's agent has for the other lanes (SRS HAR-8), in a
// tool server of this app's own.
//
// Every thread gets the server, because any can become a lane later. It
// offers tools only while the thread is one.

import { effect } from "@preact/signals";
import type { Harness } from "./harness";
import type { LaneMessages } from "./laneMessages";
import { serveTools, type OwnServer, type OwnTool } from "./ownServer";
import type { AgentSession, SessionStatus } from "./session";
import type { PermissionMode } from "./transcript";

export const SERVER_NAME = "twominal-lanes";

const TOOLS: readonly OwnTool[] = [
  {
    name: "list_lanes",
    title: "List lanes",
    description: "Lists the lanes: the other agents that work beside you on this project in Twominal Code. Says what each is doing, and what your own lane is called.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "send_message",
    title: "Send a message to a lane",
    description:
      "Sends a message to another lane: a question, or something for it to do. It does not see your conversation, so say all that it needs to know. Then end your turn: its answer comes to you by itself, as a message of its own. Use this if the user asks for it, or if you need something that only the other lane knows.",
    inputSchema: {
      type: "object",
      properties: { lane: { type: "string", description: "The name of the lane, such as Claude-1. list_lanes has the names." }, message: { type: "string", description: "What to tell it." } },
      required: ["lane", "message"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

const DOES: Record<SessionStatus, string> = {
  starting: "its agent starts",
  idle: "free",
  busy: "working",
  permission: "waiting for the user's permission",
  waiting: "waiting for another lane",
  error: "stopped by a problem",
  stopped: "not running, and starts with a message",
};
/** Agents read English, whatever the user reads. */
const MODES: Record<PermissionMode, string> = { ask: "Ask", acceptEdits: "Accept Edits", bypass: "Bypass" };

export class LaneTools {
  constructor(
    private readonly harness: Harness,
    private readonly messages: LaneMessages,
    private readonly version: string,
  ) {}

  /** The tool server for one process of a thread's agent. */
  async serve(thread: AgentSession): Promise<OwnServer> {
    const own = await serveTools({
      name: SERVER_NAME,
      title: "Lanes of Twominal Code",
      version: this.version,
      list: () => (this.harness.laneOf(thread) ? TOOLS : []),
      call: async (name, input, signal) => [{ type: "text", text: name === "list_lanes" ? await thread.runTool(name, input, () => this.list(thread)) : await this.send(thread, name, input, signal) }],
    });
    let was: boolean | undefined;
    const stop = effect(() => {
      const now = this.harness.lanes.value.some((lane) => lane.thread === thread);
      if (was !== undefined && was !== now) own.changed();
      was = now;
    });
    return {
      ...own,
      close: () => {
        stop();
        own.close();
      },
    };
  }

  /** Another agent acts on it, so the user decides, also if this one did not ask (SEC-1). */
  private send(thread: AgentSession, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const { lane, message } = input;
    if (typeof lane !== "string" || typeof message !== "string") throw new Error("This needs the name of a lane and a message.");
    // What cannot be sent is not worth a question.
    const { to } = this.messages.check(thread, lane, message);
    return thread.useTool(tool, input, signal, {
      request: () => ({ title: `Send a message to ${to.name}`, targets: [], text: message }),
      use: () => this.messages.send(thread, lane, message),
    });
  }

  private list(thread: AgentSession): string {
    const own = this.harness.laneOf(thread);
    if (!own) throw new Error("This thread is no lane of the Harness.");
    const sharing = this.harness.sharing.peek();
    const shares = sharing.includes(own);
    const others = this.harness.lanes.peek().filter((lane) => lane !== own);
    if (!others.length) return `You are ${own.name}. There is no other lane.`;
    const lines = others.map((lane) => {
      const { agentName, status, title, mode, worktree } = lane.thread;
      const about = title.peek() ? `, on “${title.peek()}”` : "";
      const tree = worktree.peek();
      const place = tree ? `works in its own worktree, ${tree.path}` : shares ? "works in the same files as you" : "works in the folder of the project";
      return `- ${lane.name} (${agentName}): ${DOES[status.peek()]}${about}; ${place}; its permission mode is ${MODES[mode.peek()]}`;
    });
    return `You are ${own.name}. The other lanes are:\n${lines.join("\n")}`;
  }
}
