// The tools that extensions have for agents (SRS EXT-15). Agents in threads
// get them in a tool server of this app's own. Whether a tool may be used is
// decided as for everything else that an agent does: most agents ask before
// they use one, and for one that did not, the thread asks.

import { effect, type ReadonlySignal } from "@preact/signals";
import { serveTools, type OwnServer, type ToolAnswer } from "./ownServer";

export const EXTENSIONS_SERVER = "twominal-extensions";

export interface ExtensionTool {
  name: string;
  /** For people. */
  title: string;
  description: string;
  schema?: object;
  /** The name of its extension. */
  from: string;
}
/** What the extension says before its tool is used. */
export interface ToolPreview {
  message?: string;
  confirm?: { title: string; message: string };
}
/** Has `change` change these files for the agent: that is saved, recorded and reviewed as what the agent writes itself (ARC-4). */
export type AgentEdits = <T>(paths: readonly string[], change: () => Promise<T>) => Promise<T>;
/** What the workbench has for it. */
export interface ExtensionTools {
  /** Those that agents may be offered now. */
  readonly tools: ReadonlySignal<readonly ExtensionTool[]>;
  preview(name: string, input: object, signal: AbortSignal): Promise<ToolPreview>;
  /** What the tool edits goes through `edits`. */
  use(name: string, input: object, signal: AbortSignal, edits: AgentEdits): Promise<ToolAnswer>;
}

const describe = ({ name, title, description, schema, from }: ExtensionTool) => ({ name, title, description: description || `${title}, from the extension ${from}.`, inputSchema: { type: "object", properties: {}, ...schema } });

/** Gives an agent the tools, as they come and go. */
export async function serveExtensionTools({ tools }: ExtensionTools, version: string, call: (tool: ExtensionTool, input: object, signal: AbortSignal) => Promise<ToolAnswer>): Promise<OwnServer> {
  const own = await serveTools({
    name: EXTENSIONS_SERVER,
    title: "Tools of extensions in Twominal Code",
    version,
    list: () => tools.peek().map(describe),
    call: (name, input, signal) => call(tools.peek().find((tool) => tool.name === name)!, input, signal),
  });
  let first = true;
  const stop = effect(() => {
    tools.value; // Told each time there are others.
    if (!first) own.changed();
    first = false;
  });
  return {
    ...own,
    close: () => {
      stop();
      own.close();
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The same values, in whatever order they were written. */
export function sameInput(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameInput(item, b[index]));
  if (!isObject(a) || !isObject(b)) return Object.is(a, b);
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameInput(a[key], b[key]));
}

/**
 * Whether an agent asked for this very use of a tool. Agents name it in their
 * own ways, such as `mcp__twominal-extensions__test`, and tell its input as it
 * is or beside the name of the server.
 */
export function asksFor(asked: { title: string; input: unknown }, tool: string, input: object): boolean {
  const names = [asked.title, ...(isObject(asked.input) ? [asked.input.tool, asked.input.name, asked.input.tool_name] : [])];
  const named = names.some((name) => typeof name === "string" && (name.endsWith(`__${tool}`) || name.split(/[^\w-]+|__/).includes(tool)));
  return named && (sameInput(asked.input, input) || (isObject(asked.input) && Object.values(asked.input).some((value) => isObject(value) && sameInput(value, input))));
}
