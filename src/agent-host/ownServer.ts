// A tool (MCP) server of this app's own, for one agent. Every agent that
// speaks ACP can use tool servers that it starts itself, whoever made it.
// What it starts here only passes messages on (see platform/lane_tools.rs);
// the server is in this window, where the tools are.

import { errorMessage, laneToolsClose, laneToolsOpen, laneToolsSend } from "../platform/ipc";
import type { ContentPart, ToolServer } from "./protocol/types";
import { INVALID_PARAMS, RpcError, RpcPeer } from "./rpc";

/** The versions of MCP this speaks, the newest first. What it uses is the same in all of them. */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface OwnTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: object;
  annotations?: object;
}
/** What a tool answers. Agents can be told text and pictures. */
export type ToolAnswer = Extract<ContentPart, { type: "text" | "image" }>[];

export interface OwnTools {
  /** Agents name tools after their server, and some take only letters, digits, "-" and "_". */
  name: string;
  title: string;
  version: string;
  list(): readonly OwnTool[];
  /** What goes wrong is an answer for the agent, which can do something about it. */
  call(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ToolAnswer> | ToolAnswer;
}

export interface OwnServer {
  server: ToolServer;
  /** There are other tools now. */
  changed(): void;
  /** The agent has ended. */
  close(): void;
}

interface Peer {
  peer: RpcPeer;
  receive(message: string): void;
}

const newToken = (): string => [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export async function serveTools(tools: OwnTools): Promise<OwnServer> {
  const token = newToken();
  const peers = new Map<number, Peer>();
  const { command, args, env } = await laneToolsOpen(token, (event) => {
    if (event.kind === "opened") peers.set(event.connection, connect(tools, event.connection));
    else if (event.kind === "message") peers.get(event.connection)?.receive(event.body);
    else {
      peers.get(event.connection)?.peer.close();
      peers.delete(event.connection);
    }
  });
  return {
    server: { type: "stdio", name: tools.name, command, args, env },
    changed: () => {
      for (const { peer } of peers.values()) peer.notify("notifications/tools/list_changed", {});
    },
    close: () => {
      for (const { peer } of peers.values()) peer.close();
      peers.clear();
      void laneToolsClose(token).catch(() => undefined);
    },
  };
}

function connect(tools: OwnTools, connection: number): Peer {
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
      serverInfo: { name: tools.name, title: tools.title, version: tools.version },
    };
  });
  peer.onRequest("ping", async () => ({}));
  peer.onNotification("notifications/cancelled", (params) => peer.takeBack((params as { requestId?: string | number } | null)?.requestId));
  peer.onRequest("tools/list", async () => ({ tools: tools.list() }));
  peer.onRequest("tools/call", async (params, signal) => {
    const { name, arguments: given } = (params ?? {}) as { name?: unknown; arguments?: Record<string, unknown> };
    if (typeof name !== "string" || !tools.list().some((tool) => tool.name === name)) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${String(name)}`);
    try {
      return { content: await tools.call(name, given ?? {}, signal) };
    } catch (error) {
      return { content: [{ type: "text", text: errorMessage(error) }], isError: true };
    }
  });
  return { peer, receive: (message) => receive(message) };
}
