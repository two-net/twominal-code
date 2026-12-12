// The handshake. It decides which version of the Agent Client Protocol a
// conversation uses, so that agents on different versions run side by side
// (SRS ACP-4). To add a version: write its adapter next to `v1.ts`, put it in
// `ADAPTERS`, and offer it as `NEWEST`.

import type * as acp from "@agentclientprotocol/sdk";
import type { RpcPeer } from "../rpc";
import { object, type Json } from "./read";
import { UnsupportedVersionError, type AgentConnection, type AgentRequests, type SessionEvent } from "./types";
import * as v1 from "./v1";

type Adapter = (
  rpc: RpcPeer,
  initialized: Json,
  requests: AgentRequests,
  onEvent: (sessionId: string, event: SessionEvent) => void,
) => AgentConnection;

const ADAPTERS: Record<number, Adapter> = { [v1.VERSION]: v1.connectV1 };
const NEWEST = v1.VERSION;

export async function connect(
  rpc: RpcPeer,
  client: { version: string },
  requests: AgentRequests,
  onEvent: (sessionId: string, event: SessionEvent) => void,
): Promise<AgentConnection> {
  const answer = object(
    await rpc.request("initialize", {
      protocolVersion: NEWEST,
      clientCapabilities: v1.CLIENT_CAPABILITIES,
      clientInfo: { name: "twominal-code", title: "Twominal Code", version: client.version },
    } satisfies acp.InitializeRequest),
  );
  const adapter = ADAPTERS[answer?.protocolVersion as number];
  if (!answer || !adapter) throw new UnsupportedVersionError(answer?.protocolVersion);
  return adapter(rpc, answer, requests, onEvent);
}
