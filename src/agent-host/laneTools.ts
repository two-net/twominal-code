// The tools that a lane's agent has for the other lanes (SRS HAR-8). Every
// agent that speaks ACP can use tool (MCP) servers that it starts itself, so
// that is how it gets them, whoever made it. What it starts only passes
// messages on (see platform/lane_tools.rs); the server is here.
//
// Every thread gets the server, because any can become a lane later. It
// offers tools only while the thread is one.

import { effect } from "@preact/signals";
import { laneToolsClose, laneToolsOpen, laneToolsSend } from "../platform/ipc";
import type { Harness } from "./harness";
import type { LaneMessages } from "./laneMessages";
import { PERMISSION_MODES } from "./permissions";
import type { ToolServer } from "./protocol/types";
import { INVALID_PARAMS, RpcError, RpcPeer } from "./rpc";
import type { AgentSession, SessionStatus } from "./session";

/** Agents name tools after their server, and some take only such names. */
export const SERVER_NAME = "twominal-lanes";
/** The versions of MCP this speaks, the newest first. What it uses is the same in all of them. */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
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

export interface LaneServer {
  server: ToolServer;
  /** The agent has ended. */
  close(): void;
}

function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class LaneTools {
  constructor(
    private readonly harness: Harness,
    private readonly messages: LaneMessages,
    private readonly version: string,
  ) {}

  /** The tool server for one process of a thread's agent. */
  async serve(thread: AgentSession): Promise<LaneServer> {
    const token = newToken();
    const peers = new Map<number, { peer: RpcPeer; receive: (message: string) => void }>();
    const { command, args, env } = await laneToolsOpen(token, (event) => {
      if (event.kind === "opened") peers.set(event.connection, this.connect(thread, event.connection));
      else if (event.kind === "message") peers.get(event.connection)?.receive(event.body);
      else {
        peers.get(event.connection)?.peer.close();
        peers.delete(event.connection);
      }
    });
    const isLane = () => this.harness.lanes.value.some((lane) => lane.thread === thread);
    let was: boolean | undefined;
    const stop = effect(() => {
      const now = isLane();
      if (was !== undefined && was !== now) for (const { peer } of peers.values()) peer.notify("notifications/tools/list_changed", {});
      was = now;
    });
    return {
      server: { type: "stdio", name: SERVER_NAME, command, args, env },
      close: () => {
        stop();
        for (const { peer } of peers.values()) peer.close();
        peers.clear();
        void laneToolsClose(token).catch(() => undefined);
      },
    };
  }

  private connect(thread: AgentSession, connection: number): { peer: RpcPeer; receive: (message: string) => void } {
    let receive: (message: string) => void = () => undefined;
    const peer = new RpcPeer({
      send: (message) => void laneToolsSend(connection, message).catch(() => undefined),
      onMessage: (listener) => (receive = listener),
      onClose: () => undefined,
      close: () => undefined,
    });
    peer.onRequest("initialize", async (params) => {
      const wanted = (params as { protocolVersion?: unknown } | null)?.protocolVersion;
      return {
        protocolVersion: VERSIONS.find((version) => version === wanted) ?? VERSIONS[0],
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: SERVER_NAME, title: "Lanes of Twominal Code", version: this.version },
      };
    });
    peer.onRequest("ping", async () => ({}));
    peer.onRequest("tools/list", async () => ({ tools: this.harness.laneOf(thread) ? TOOLS : [] }));
    peer.onRequest("tools/call", async (params) => {
      const { name, arguments: given } = (params ?? {}) as { name?: unknown; arguments?: Record<string, unknown> };
      if (!TOOLS.some((tool) => tool.name === name)) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${String(name)}`);
      try {
        return { content: [{ type: "text", text: name === "list_lanes" ? this.list(thread) : this.send(thread, given ?? {}) }] };
      } catch (error) {
        // An answer for the agent, which can do something about it.
        return { content: [{ type: "text", text: (error as Error).message }], isError: true };
      }
    });
    return { peer, receive: (message) => receive(message) };
  }

  private send(thread: AgentSession, { lane, message }: Record<string, unknown>): string {
    if (typeof lane !== "string" || typeof message !== "string") throw new Error("This needs the name of a lane and a message.");
    return this.messages.send(thread, lane, message);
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
      return `- ${lane.name} (${agentName}): ${DOES[status.peek()]}${about}; ${place}; its permission mode is ${PERMISSION_MODES.find(({ id }) => id === mode.peek())?.label ?? mode.peek()}`;
    });
    return `You are ${own.name}. The other lanes are:\n${lines.join("\n")}`;
  }
}
