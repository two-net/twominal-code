// What the agent host works with, whatever version of the Agent Client
// Protocol an agent speaks (SRS ACP-4). The shapes follow version 2 where the
// versions differ: things are changed by id, and the end of a turn is an
// event. Each version has an adapter (`v1.ts`) that translates; nothing above
// this folder knows the wire format.

import { t } from "../../base/l10n";

/** A piece of a message. */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string }
  | { type: "audio"; mimeType: string; data: string }
  /** A file or page the agent can read itself. */
  | { type: "link"; uri: string; name: string }
  /** A file's text, sent along. */
  | { type: "resource"; uri: string; text: string };

export type ToolKind = "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "switch_mode" | "other";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed" | "cancelled";

export type ToolContent =
  | { type: "content"; part: ContentPart }
  /** `oldText` is null for a new file. */
  | { type: "diff"; path: string; oldText: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export interface ToolLocation {
  path: string;
  line?: number;
}

/** Something the agent does. */
export interface ToolCall {
  id: string;
  title: string;
  kind: ToolKind;
  status: ToolStatus;
  content: ToolContent[];
  locations: ToolLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

/** A change to a tool call. What is left out stays; lists are replaced whole. */
export type ToolPatch = { id: string } & Partial<Omit<ToolCall, "id">>;

export interface PlanEntry {
  content: string;
  priority?: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

/** A slash command the agent offers. */
export interface AgentCommand {
  name: string;
  description: string;
  hint?: string;
}

export interface OptionValue {
  value: string;
  name: string;
  description?: string;
  group?: string;
}

/**
 * A setting of the session that the agent offers, such as its model, its
 * reasoning effort or its mode. These are the only choices there are (ACP-11).
 */
export type ConfigOption = {
  id: string;
  name: string;
  description?: string;
  /** "model", "thought_level", "mode"… or something this app does not know. */
  category?: string;
} & ({ type: "select"; value: string; values: OptionValue[] } | { type: "boolean"; value: boolean });

export interface Usage {
  /** Tokens in the context, and how many fit. */
  used?: number;
  size?: number;
  cost?: { amount: number; currency: string };
}

export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

/** What an agent tells about a session. */
export type SessionEvent =
  /** More of a message. Without an id it continues the last one of its role. */
  | { type: "message"; role: "user" | "agent" | "thought"; messageId?: string; part: ContentPart }
  | { type: "tool"; patch: ToolPatch }
  /** What a command wrote that the agent runs itself, and how it ended. */
  | { type: "output"; terminalId: string; data?: string; exit?: TerminalExit }
  | { type: "plan"; entries: PlanEntry[] }
  | { type: "commands"; commands: AgentCommand[] }
  /** Every option, with its current value. */
  | { type: "options"; options: ConfigOption[] }
  | { type: "title"; title: string }
  | { type: "usage"; usage: Usage }
  | { type: "turn"; state: "running" }
  | { type: "turn"; state: "idle"; stopReason: StopReason }
  /** The turn ended with an error. */
  | { type: "turn"; state: "failed"; error: Error };

export interface PermissionOption {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "other";
}

export interface PermissionRequest {
  sessionId: string;
  /** What is known of the tool call; it may be one not seen before. */
  tool: ToolPatch;
  options: PermissionOption[];
}

/** The id of the option that was chosen; undefined if the turn was cancelled. */
export type PermissionAnswer = string | undefined;

export interface TerminalRequest {
  sessionId: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  /** Keep at most this many bytes of output, dropping from the start. */
  outputLimit?: number;
}

export interface TerminalExit {
  code: number | null;
  signal: string | null;
}

/** What the agent may ask of this app. A rejected promise is an error to the agent. */
export interface AgentRequests {
  permission(request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer>;
  readTextFile(request: { sessionId: string; path: string; line?: number; limit?: number }): Promise<string>;
  writeTextFile(request: { sessionId: string; path: string; text: string }, signal: AbortSignal): Promise<void>;
  createTerminal(request: TerminalRequest, signal: AbortSignal): Promise<string>;
  terminalOutput(terminalId: string): { output: string; truncated: boolean; exit?: TerminalExit };
  waitForTerminal(terminalId: string): Promise<TerminalExit>;
  killTerminal(terminalId: string): void;
  releaseTerminal(terminalId: string): void;
}

/** A tool (MCP) server for the agent to use. */
export type ToolServer =
  | { type: "stdio"; name: string; command: string; args: string[]; env: Record<string, string> }
  | { type: "http" | "sse"; name: string; url: string; headers: Record<string, string> };

/** A way to sign in. The agent does it; this app only starts it (ACP-8). */
export type AuthMethod = { id: string; name: string; description?: string } & (
  /** The agent's own flow, such as a page it opens. */
  | { type: "agent" }
  /** Its program, run in a terminal with these on top of its usual arguments. */
  | { type: "terminal"; args: string[]; env: Record<string, string> }
);

export interface AgentCapabilities {
  /** Opens an earlier session and tells its history again. */
  load: boolean;
  /** Opens an earlier session without its history. */
  resume: boolean;
  list: boolean;
  close: boolean;
  additionalDirectories: boolean;
  images: boolean;
  embeddedContext: boolean;
  /** Takes a message into the turn that runs. */
  steer: boolean;
  httpServers: boolean;
  sseServers: boolean;
}

export interface SessionSetup {
  cwd: string;
  additionalDirectories: string[];
  toolServers: ToolServer[];
  /** What is for this agent alone, by names that it made up (see `profiles.ts`). */
  meta?: Readonly<Record<string, unknown>>;
}

export interface OpenedSession {
  sessionId: string;
  options: ConfigOption[];
}

/** A session the agent itself keeps. */
export interface AgentStoredSession {
  sessionId: string;
  cwd: string;
  title?: string;
  updatedAt?: string;
}

/** A conversation with one agent process, after the handshake. */
export interface AgentConnection {
  readonly protocolVersion: number;
  readonly agentVersion?: string;
  readonly capabilities: AgentCapabilities;
  readonly authMethods: readonly AuthMethod[];
  authenticate(methodId: string): Promise<void>;
  newSession(setup: SessionSetup): Promise<OpenedSession>;
  /** "load" tells the history again through events before it resolves. */
  openSession(sessionId: string, how: "load" | "resume", setup: SessionSetup): Promise<OpenedSession>;
  listSessions(cwd: string): Promise<AgentStoredSession[]>;
  closeSession(sessionId: string): Promise<void>;
  /** Starts a turn. Its course and its end come as events. */
  prompt(sessionId: string, content: ContentPart[]): void;
  /** Says something in the turn that runs. False if the agent did not take it, so that it still has to be sent. */
  steer(sessionId: string, content: ContentPart[]): Promise<boolean>;
  cancel(sessionId: string): void;
  setOption(sessionId: string, option: ConfigOption, value: string | boolean): Promise<void>;
}

/** The agent wants the user to sign in first. */
export class AuthRequiredError extends Error {
  constructor(message = t("Sign in to use this agent.")) {
    super(message);
  }
}

/** The agent no longer has the session. */
export class SessionNotFoundError extends Error {}

/** The agent speaks no version of the protocol that this app does. */
export class UnsupportedVersionError extends Error {
  constructor(readonly version: unknown) {
    super(t("The agent speaks version {0} of the Agent Client Protocol, which Twominal Code does not support.", String(version)));
  }
}
