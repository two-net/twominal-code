// What the window and the extension host say about AI (SRS EXT-15): language
// models that extensions ask, tools and tool servers that they have for
// agents, and chat participants that answer the user themselves.

import type { CommandData } from "./languages";
import type { Token } from "./rpc";
import type { AgentWork, RangeData, UriLike } from "./services";

// ---- Language models ----

/** A piece of a message to or from a model. */
export type ModelPart =
  | { type: "text"; value: string }
  | { type: "data"; mime: string; data: Uint8Array }
  /** The model wants a tool to be used. */
  | { type: "call"; id: string; name: string; input: unknown }
  /** What a tool answered. */
  | { type: "result"; id: string; content: ModelPart[] };

/** The API's numbers. */
export const USER = 1;
export interface ModelMessage {
  role: number;
  name?: string;
  content: ModelPart[];
}
export interface ModelTool {
  name: string;
  description: string;
  schema?: object;
}
export interface ModelRequest {
  /** The id of the extension that asks, for the record of what agents do. */
  extension: string;
  messages: ModelMessage[];
  tools?: ModelTool[];
  /** It has to use a tool. */
  mustUseTool?: boolean;
}

export interface ModelData {
  id: string;
  vendor: string;
  family: string;
  version: string;
  name: string;
  detail?: string;
  maxInputTokens: number;
}
/** Names a model of the window or of an extension. */
export const modelKey = ({ vendor, id }: Pick<ModelData, "vendor" | "id">): string => `${vendor}/${id}`;

// ---- Tools ----

/** What a tool says before it is used. */
export interface ToolPreview {
  /** What it is doing, while it does it. */
  message?: string;
  /** The extension wants the user to be asked. */
  confirm?: { title: string; message: string };
}

// ---- Tool servers (MCP) ----

export type ServerData = { label: string } & ({ type: "stdio"; command: string; args: string[]; env: Record<string, string>; cwd?: string } | { type: "http"; url: string; headers: Record<string, string> });
export interface ServersData {
  extension: string;
  servers: ServerData[];
}

// ---- Chat participants ----

/** Something that goes along with what the user said. */
export interface ReferenceData {
  id: string;
  value: string | UriLike | { uri: UriLike; range: RangeData };
  /** What it is, for a model. */
  description?: string;
}
export interface ChatQuestion {
  prompt: string;
  command?: string;
  references: ReferenceData[];
}
/** A turn that the host has not heard of, because it was before the window was opened. */
export interface EarlierTurn extends ChatQuestion {
  /** What was answered, as Markdown. */
  answer: string;
}
export interface FileTreeData {
  name: string;
  children?: FileTreeData[];
}
export type ChatPart =
  | { type: "markdown"; value: string }
  | { type: "progress"; text: string }
  | { type: "place"; uri: UriLike; range?: RangeData; title?: string }
  | { type: "reference"; uri: UriLike; range?: RangeData }
  | { type: "files"; base: UriLike; tree: FileTreeData[] }
  | { type: "button"; command: CommandData };
export interface FollowupData {
  prompt: string;
  label?: string;
  participant?: string;
  command?: string;
}

export interface HostAi {
  /** The models that the window has: the user's agents. */
  onModels(models: ModelData[]): void;
  /** A piece of the answer to a request of `WindowAi.request`. */
  onPart(request: number, part: ModelPart): void;
  /** Whether an extension may ask models was decided. */
  onAccess(extension: string, allowed: boolean | undefined): void;

  /** What is to be said and asked before a tool is used. Starts its extension. */
  previewTool(name: string, input: unknown, cancel?: Token): Promise<ToolPreview>;
  /** `work`: what its edits are to say that they are for. */
  useTool(name: string, input: unknown, work: AgentWork, cancel?: Token): Promise<ModelPart[]>;
  /** The tool servers that extensions have now. */
  toolServers(cancel?: Token): Promise<ServersData[]>;

  /** Has a participant answer. What it says comes as `WindowAi.onAnswer`. Fails with the participant's words if it cannot. */
  answer(session: number, participant: string, question: ChatQuestion, model: string | undefined, earlier: EarlierTurn[], work: AgentWork, cancel?: Token): Promise<void>;
  /** What the user could say next. */
  followups(session: number, cancel?: Token): Promise<FollowupData[]>;
  /** What the user thought of the last answer. */
  onFeedback(session: number, helpful: boolean): void;
  onSessionClosed(session: number): void;
}

export interface WindowAi {
  /** The models that extensions have. */
  onModels(models: ModelData[]): void;
  /** Whether an extension may ask models. The user is asked if they have not been. */
  mayAsk(extension: string, reason: string | undefined, cancel?: Token): Promise<boolean>;
  /** Asks a model of the window. Done when the answer is whole. */
  request(id: number, model: string, request: ModelRequest, cancel?: Token): Promise<void>;
  /** The next piece of what a participant says. */
  onAnswer(session: number, part: ChatPart): void;
  /** An extension uses a tool: the user may be asked. In a conversation it is shown there, and `onToolEnded` says how it went. */
  mayUseTool(call: number, name: string, input: unknown, preview: ToolPreview, session: number | undefined, cancel?: Token): Promise<boolean>;
  onToolEnded(call: number, session: number | undefined, error?: string): void;
}
