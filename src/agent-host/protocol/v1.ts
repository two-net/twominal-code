// Agent Client Protocol, version 1, on the wire. Everything this app knows
// of version 1's own ways is here; `types.ts` is what the rest sees.

import type * as acp from "@agentclientprotocol/sdk";
import { t } from "../../base/l10n";
import { spelled } from "../../base/paths";
import { isPlatformError } from "../../platform/ipc";
import { RpcError, type RpcPeer } from "../rpc";
import { defined, list, number, object, oneOf, strings, text, type Json } from "./read";
import {
  AuthRequiredError,
  SessionNotFoundError,
  type AgentCapabilities,
  type AgentConnection,
  type AgentRequests,
  type AgentStoredSession,
  type AuthMethod,
  type ConfigOption,
  type ContentPart,
  type OpenedSession,
  type OptionValue,
  type PermissionOption,
  type SessionEvent,
  type SessionSetup,
  type ToolContent,
  type ToolKind,
  type ToolPatch,
  type ToolServer,
  type ToolStatus,
} from "./types";

export const VERSION = 1;

const AUTH_REQUIRED = -32000;
const RESOURCE_NOT_FOUND = -32002;

/**
 * Version 1 does not say what a prompt during a turn does. The adapters of
 * Claude and Codex share this extension for it, and tell in the handshake that
 * they have it (`_meta.steering.supported`).
 */
const STEER = "_session/steering";

/** What this app can do, told in the handshake. Only what it really does. */
export const CLIENT_CAPABILITIES: acp.ClientCapabilities = {
  fs: { readTextFile: true, writeTextFile: true },
  terminal: true,
  auth: { terminal: true },
  session: { configOptions: { boolean: {} } },
};

const TOOL_KINDS: readonly ToolKind[] = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"];
const TOOL_STATUSES: readonly ToolStatus[] = ["pending", "in_progress", "completed", "failed"];
const STOP_REASONS = ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"] as const;
const PERMISSION_KINDS = ["allow_once", "allow_always", "reject_once", "reject_always"] as const;

// Options made from the older ways to choose a mode or a model.
const MODE_OPTION = "$mode";
const MODEL_OPTION = "$model";

// ---- From the agent ----

export function contentPart(value: unknown): ContentPart | undefined {
  const block = object(value);
  if (!block) return undefined;
  switch (block.type) {
    case "text": {
      const body = text(block.text);
      return body === undefined ? undefined : { type: "text", text: body };
    }
    case "image":
    case "audio": {
      const mimeType = text(block.mimeType);
      const data = text(block.data);
      return mimeType !== undefined && data !== undefined ? { type: block.type, mimeType, data } : undefined;
    }
    case "resource_link": {
      const uri = text(block.uri);
      return uri === undefined ? undefined : { type: "link", uri, name: text(block.title) ?? text(block.name) ?? uri };
    }
    case "resource": {
      const resource = object(block.resource);
      const uri = text(resource?.uri);
      if (uri === undefined) return undefined;
      const body = text(resource?.text);
      return body === undefined ? { type: "link", uri, name: uri } : { type: "resource", uri, text: body };
    }
    default:
      return undefined;
  }
}

function toolContent(item: Json): ToolContent | undefined {
  switch (item.type) {
    case "content": {
      const part = contentPart(item.content);
      return part && { type: "content", part };
    }
    case "diff": {
      const path = text(item.path);
      const newText = text(item.newText);
      return path !== undefined && newText !== undefined ? { type: "diff", path: spelled(path), oldText: text(item.oldText) ?? null, newText } : undefined;
    }
    case "terminal": {
      const terminalId = text(item.terminalId);
      return terminalId === undefined ? undefined : { type: "terminal", terminalId };
    }
    default:
      return undefined;
  }
}

/** A new tool call or a change to one: both say what is known now. */
export function toolPatch(update: Json): ToolPatch | undefined {
  const id = text(update.toolCallId);
  if (id === undefined) return undefined;
  return defined({
    id,
    title: text(update.title),
    kind: update.kind === undefined || update.kind === null ? undefined : (oneOf(update.kind, TOOL_KINDS) ?? "other"),
    status: oneOf(update.status, TOOL_STATUSES),
    content: list(update.content, toolContent),
    locations: list(update.locations, (item) => {
      const path = text(item.path);
      return path === undefined ? undefined : defined({ path: spelled(path), line: number(item.line) });
    }),
    rawInput: update.rawInput ?? undefined,
    rawOutput: update.rawOutput ?? undefined,
  });
}

function optionValues(value: unknown): OptionValue[] {
  return (
    list<OptionValue[]>(value, (item) => {
      const inGroup = list(item.options, readValue);
      if (inGroup) return inGroup.map((entry) => ({ ...entry, group: text(item.name) ?? text(item.group) ?? "" }));
      const single = readValue(item);
      return single && [single];
    })?.flat() ?? []
  );
}

function readValue(item: Json): OptionValue | undefined {
  const value = text(item.value);
  return value === undefined ? undefined : defined({ value, name: text(item.name) ?? value, description: text(item.description) });
}

function configOption(item: Json): ConfigOption | undefined {
  const id = text(item.id);
  if (id === undefined) return undefined;
  const base = defined({ id, name: text(item.name) ?? id, description: text(item.description), category: text(item.category) });
  if (item.type === "boolean" && typeof item.currentValue === "boolean") return { ...base, type: "boolean", value: item.currentValue };
  const value = text(item.currentValue);
  // Kinds of options this app does not know are left out.
  if (item.type !== "select" || value === undefined) return undefined;
  return { ...base, type: "select", value, values: optionValues(item.options) };
}

/** Modes and models as options, from agents that have no options for them. */
function olderOptions(result: Json, known: readonly ConfigOption[]): ConfigOption[] {
  const made: ConfigOption[] = [];
  const add = (id: string, name: string, category: string, state: Json | undefined, current: string, values: string, valueId: string) => {
    const value = text(state?.[current]);
    if (value === undefined || known.some((option) => option.category === category)) return;
    const choices = list(state?.[values], (item) => readValue({ ...item, value: item[valueId] })) ?? [];
    if (choices.length) made.push({ id, name, category, type: "select", value, values: choices });
  };
  add(MODEL_OPTION, t("Model"), "model", object(result.models), "currentModelId", "availableModels", "modelId");
  add(MODE_OPTION, t("Mode"), "mode", object(result.modes), "currentModeId", "availableModes", "id");
  return made;
}

function capabilities(initialized: Json): AgentCapabilities {
  const told = object(initialized.agentCapabilities) ?? {};
  const session = object(told.sessionCapabilities) ?? {};
  const prompt = object(told.promptCapabilities) ?? {};
  const mcp = object(told.mcpCapabilities) ?? {};
  // A session capability is there when its object is, even empty.
  const has = (name: string) => object(session[name]) !== undefined || session[name] === true;
  return {
    load: told.loadSession === true,
    resume: has("resume"),
    list: has("list"),
    close: has("close"),
    additionalDirectories: has("additionalDirectories"),
    images: prompt.image === true,
    embeddedContext: prompt.embeddedContext === true,
    steer: object(object(initialized._meta)?.steering)?.supported === true,
    httpServers: mcp.http === true,
    sseServers: mcp.sse === true,
  };
}

function authMethod(item: Json): AuthMethod | undefined {
  const id = text(item.id);
  if (id === undefined) return undefined;
  const base = defined({ id, name: text(item.name) ?? id, description: text(item.description) });
  if (item.type === "terminal") {
    const args = Array.isArray(item.args) ? item.args.filter((arg): arg is string => typeof arg === "string") : [];
    return { ...base, type: "terminal", args, env: strings(item.env) };
  }
  // "agent" is the default. Other types are not for this version of the app.
  return item.type === undefined || item.type === null || item.type === "agent" ? { ...base, type: "agent" } : undefined;
}

/**
 * The output of a command that the agent runs itself. This is not part of the
 * protocol, but Claude, Codex and Grok all tell it this way.
 */
function commandOutput(change: Json): SessionEvent | undefined {
  const meta = object(change._meta);
  const told = object(meta?.terminal_output_delta) ?? object(meta?.terminal_output);
  const ended = object(meta?.terminal_exit);
  const terminalId = text(told?.terminal_id) ?? text(ended?.terminal_id);
  if (terminalId === undefined) return undefined;
  const code = ended?.exit_code;
  const exit = ended && { code: typeof code === "number" ? code : null, signal: text(ended.signal) ?? null };
  return defined({ type: "output" as const, terminalId, data: text(told?.data), exit });
}

/** The errors with a meaning of their own. */
function meaning(error: unknown): unknown {
  if (!(error instanceof RpcError)) return error;
  if (error.code === AUTH_REQUIRED) return new AuthRequiredError(error.message);
  if (error.code === RESOURCE_NOT_FOUND) return new SessionNotFoundError(error.message);
  // Agents put the reason where they like: "Internal error" says nothing.
  const details = text(object(error.data)?.details) ?? text(object(error.data)?.message) ?? text(error.data);
  return details && /^internal error$/i.test(error.message) ? new RpcError(error.code, details, error.data) : error;
}

// ---- To the agent ----

function contentBlock(part: ContentPart): acp.ContentBlock {
  switch (part.type) {
    case "link":
      return { type: "resource_link", uri: part.uri, name: part.name };
    case "resource":
      return { type: "resource", resource: { uri: part.uri, text: part.text } };
    default:
      return part;
  }
}

const pairs = (record: Record<string, string>) => Object.entries(record).map(([name, value]) => ({ name, value }));

function toolServer(server: ToolServer): acp.McpServer {
  if (server.type === "stdio") return { name: server.name, command: server.command, args: server.args, env: pairs(server.env) };
  return { type: server.type, name: server.name, url: server.url, headers: pairs(server.headers) };
}

// ---- The conversation ----

/** Handles what the agent asks and tells, and gives the connection to use. */
export function connectV1(
  rpc: RpcPeer,
  initialized: Json,
  requests: AgentRequests,
  onEvent: (sessionId: string, event: SessionEvent) => void,
): AgentConnection {
  const can = capabilities(initialized);
  /** The options last told, to change one by what its agent said only in part. */
  const options = new Map<string, ConfigOption[]>();

  const request = async (method: string, params: unknown): Promise<Json> => {
    try {
      return object(await rpc.request(method, params)) ?? {};
    } catch (error) {
      throw meaning(error);
    }
  };

  const setOptions = (sessionId: string, next: ConfigOption[]): ConfigOption[] => {
    options.set(sessionId, next);
    return next;
  };

  /** Options an agent told again; the made ones stay as they are. */
  const toldOptions = (sessionId: string, told: ConfigOption[]): ConfigOption[] =>
    setOptions(sessionId, [
      ...told,
      ...(options.get(sessionId) ?? []).filter((o) => (o.id === MODE_OPTION || o.id === MODEL_OPTION) && !told.some((t) => t.category === o.category)),
    ]);

  const opened = (sessionId: string, result: Json): OpenedSession => {
    const told = list(result.configOptions, configOption) ?? [];
    return { sessionId, options: setOptions(sessionId, [...told, ...olderOptions(result, told)]) };
  };

  const setup = (value: SessionSetup) => ({
    cwd: value.cwd,
    mcpServers: value.toolServers.filter((s) => s.type === "stdio" || (s.type === "http" ? can.httpServers : can.sseServers)).map(toolServer),
    ...(can.additionalDirectories && value.additionalDirectories.length ? { additionalDirectories: value.additionalDirectories } : {}),
    ...(value.meta ? { _meta: { ...value.meta } } : {}),
  });

  const update = (sessionId: string, change: Json): SessionEvent | undefined => {
    switch (change.sessionUpdate) {
      case "user_message_chunk":
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const part = contentPart(change.content);
        const role = ({ user_message_chunk: "user", agent_message_chunk: "agent", agent_thought_chunk: "thought" } as const)[change.sessionUpdate];
        return part && defined({ type: "message" as const, role, messageId: text(change.messageId), part });
      }
      case "tool_call":
      case "tool_call_update": {
        const patch = toolPatch(change);
        return patch && { type: "tool", patch };
      }
      case "plan": {
        const entries = list(change.entries, (item) => {
          const content = text(item.content);
          if (content === undefined) return undefined;
          const status = oneOf(item.status, ["pending", "in_progress", "completed"] as const) ?? "pending";
          return defined({ content, status, priority: oneOf(item.priority, ["high", "medium", "low"] as const) });
        });
        return entries && { type: "plan", entries };
      }
      case "available_commands_update": {
        const commands = list(change.availableCommands, (item) => {
          const name = text(item.name);
          return name === undefined ? undefined : defined({ name, description: text(item.description) ?? "", hint: text(object(item.input)?.hint) });
        });
        return commands && { type: "commands", commands };
      }
      case "config_option_update": {
        const told = list(change.configOptions, configOption);
        return told && { type: "options", options: toldOptions(sessionId, told) };
      }
      case "current_mode_update": {
        const mode = text(change.currentModeId);
        const known = options.get(sessionId);
        if (mode === undefined || !known?.some((o) => o.category === "mode" && o.type === "select" && o.value !== mode)) return undefined;
        return {
          type: "options",
          options: setOptions(
            sessionId,
            known.map((o) => (o.category === "mode" && o.type === "select" ? { ...o, value: mode } : o)),
          ),
        };
      }
      case "session_info_update": {
        const title = text(change.title);
        return title ? { type: "title", title } : undefined;
      }
      case "usage_update": {
        const cost = object(change.cost);
        const amount = number(cost?.amount);
        const currency = text(cost?.currency);
        return {
          type: "usage",
          usage: defined({ used: number(change.used), size: number(change.size), cost: amount !== undefined && currency ? { amount, currency } : undefined }),
        };
      }
      default:
        return undefined;
    }
  };

  rpc.onNotification("session/update", (params) => {
    const sessionId = text(object(params)?.sessionId);
    const change = object(object(params)?.update);
    if (sessionId === undefined || !change) return;
    // The output comes first: a tool call that has ended says no more.
    const output = commandOutput(change);
    if (output) onEvent(sessionId, output);
    const event = update(sessionId, change);
    if (event) onEvent(sessionId, event);
  });

  const answer = (method: string, handle: (params: Json, sessionId: string, signal: AbortSignal) => Promise<unknown>) =>
    rpc.onRequest(method, async (value, signal) => {
      const params = object(value) ?? {};
      try {
        return await handle(params, text(params.sessionId) ?? "", signal);
      } catch (error) {
        if (isPlatformError(error, "ENOENT")) throw new RpcError(RESOURCE_NOT_FOUND, error.message);
        throw error;
      }
    });
  const needed = (params: Json, name: string): string => {
    const value = text(params[name]);
    if (value === undefined) throw new RpcError(-32602, `${name} is missing`);
    return value;
  };

  answer("session/request_permission", async (params, sessionId, signal) => {
    const tool = toolPatch(object(params.toolCall) ?? {});
    if (!tool) throw new RpcError(-32602, "toolCall is missing");
    const choices =
      list<PermissionOption>(params.options, (item) => {
        const id = text(item.optionId);
        return id === undefined ? undefined : { id, name: text(item.name) ?? id, kind: oneOf(item.kind, PERMISSION_KINDS) ?? "other" };
      }) ?? [];
    const optionId = await requests.permission({ sessionId, tool, options: choices }, signal);
    return { outcome: optionId === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId } } satisfies acp.RequestPermissionResponse;
  });
  answer("fs/read_text_file", async (params, sessionId) => ({
    content: await requests.readTextFile(defined({ sessionId, path: spelled(needed(params, "path")), line: number(params.line), limit: number(params.limit) })),
  }));
  answer("fs/write_text_file", async (params, sessionId, signal) => {
    await requests.writeTextFile({ sessionId, path: spelled(needed(params, "path")), text: needed(params, "content") }, signal);
    return {};
  });
  answer("terminal/create", async (params, sessionId, signal) => {
    const env: Record<string, string> = {};
    list(params.env, (item) => {
      const name = text(item.name);
      if (name) env[name] = text(item.value) ?? "";
      return name;
    });
    const args = Array.isArray(params.args) ? params.args.filter((arg): arg is string => typeof arg === "string") : [];
    const terminalId = await requests.createTerminal(
      defined({ sessionId, command: needed(params, "command"), args, env, cwd: text(params.cwd), outputLimit: number(params.outputByteLimit) }),
      signal,
    );
    return { terminalId };
  });
  answer("terminal/output", async (params) => {
    const { output, truncated, exit } = requests.terminalOutput(needed(params, "terminalId"));
    return { output, truncated, exitStatus: exit ? { exitCode: exit.code, signal: exit.signal } : null };
  });
  answer("terminal/wait_for_exit", async (params) => {
    const exit = await requests.waitForTerminal(needed(params, "terminalId"));
    return { exitCode: exit.code, signal: exit.signal };
  });
  answer("terminal/kill", async (params) => {
    requests.killTerminal(needed(params, "terminalId"));
    return {};
  });
  answer("terminal/release", async (params) => {
    requests.releaseTerminal(needed(params, "terminalId"));
    return {};
  });

  return {
    protocolVersion: VERSION,
    agentVersion: text(object(initialized.agentInfo)?.version),
    capabilities: can,
    authMethods: list(initialized.authMethods, authMethod) ?? [],
    authenticate: async (methodId) => {
      await request("authenticate", { methodId } satisfies acp.AuthenticateRequest);
    },
    newSession: async (value) => {
      const result = await request("session/new", setup(value) satisfies acp.NewSessionRequest);
      const sessionId = text(result.sessionId);
      if (sessionId === undefined) throw new Error(t("The agent opened no session."));
      return opened(sessionId, result);
    },
    openSession: async (sessionId, how, value) =>
      opened(sessionId, await request(`session/${how}`, { sessionId, ...setup(value) } satisfies acp.LoadSessionRequest)),
    listSessions: async (cwd) => {
      const found: AgentStoredSession[] = [];
      let cursor: string | undefined;
      // Enough pages for any list a person would look through.
      for (let page = 0; page < 20; page++) {
        const result = await request("session/list", { cwd, ...(cursor ? { cursor } : {}) } satisfies acp.ListSessionsRequest);
        found.push(
          ...(list(result.sessions, (item) => {
            const sessionId = text(item.sessionId);
            return sessionId === undefined ? undefined : defined({ sessionId, cwd: text(item.cwd) ?? cwd, title: text(item.title), updatedAt: text(item.updatedAt) });
          }) ?? []),
        );
        cursor = text(result.nextCursor);
        if (!cursor) break;
      }
      return found;
    },
    closeSession: async (sessionId) => {
      options.delete(sessionId);
      if (can.close) await request("session/close", { sessionId } satisfies acp.CloseSessionRequest);
    },
    prompt: (sessionId, content) => {
      onEvent(sessionId, { type: "turn", state: "running" });
      request("session/prompt", { sessionId, prompt: content.map(contentBlock) } satisfies acp.PromptRequest).then(
        // A reason this app does not know still ends the turn.
        (result) => onEvent(sessionId, { type: "turn", state: "idle", stopReason: oneOf(result.stopReason, STOP_REASONS) ?? "end_turn" }),
        (error: unknown) => onEvent(sessionId, { type: "turn", state: "failed", error: error instanceof Error ? error : new Error(String(error)) }),
      );
    },
    steer: async (sessionId, content) => {
      // If the turn has just ended, it is to say so and not to begin one that nobody sees the end of.
      const result = await request(STEER, { sessionId, prompt: content.map(contentBlock), _meta: { steering: { idleBehavior: "promptRequired" } } });
      return result.outcome === "injected" || result.outcome === "startedNewTurn";
    },
    cancel: (sessionId) => rpc.notify("session/cancel", { sessionId } satisfies acp.CancelNotification),
    setOption: async (sessionId, option, value) => {
      const now = () => options.get(sessionId) ?? [];
      const locally = () =>
        setOptions(
          sessionId,
          now().map((o) => (o.id === option.id ? ({ ...o, value } as ConfigOption) : o)),
        );
      let next: ConfigOption[];
      if (option.id === MODE_OPTION) {
        await request("session/set_mode", { sessionId, modeId: String(value) } satisfies acp.SetSessionModeRequest);
        next = locally();
      } else if (option.id === MODEL_OPTION) {
        await request("session/set_model", { sessionId, modelId: String(value) });
        next = locally();
      } else {
        const result = await request(
          "session/set_config_option",
          (typeof value === "boolean"
            ? { sessionId, configId: option.id, type: "boolean", value }
            : { sessionId, configId: option.id, value }) satisfies acp.SetSessionConfigOptionRequest,
        );
        const told = list(result.configOptions, configOption);
        next = told ? toldOptions(sessionId, told) : locally();
      }
      onEvent(sessionId, { type: "options", options: next });
    },
  };
}
