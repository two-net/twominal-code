// The user's tool servers (MCP), passed on to agents that accept them
// (SRS ACP-15). They are read from VS Code's `mcp.json`: the user's own, and
// the one in a workspace's `.vscode` folder.
//
// A tool server is a program that an agent starts. One that comes with a
// workspace could be anybody's, so it is passed on only after the user has
// seen what it runs, and is asked about again when that changes.

import { parse } from "jsonc-parser";
import type { ToolServer } from "../../agent-host/protocol/types";
import { list, t } from "../../base/l10n";
import type { InputConfig } from "../tasks/taskConfig";

/** A server as it is in the file, its variables not replaced. */
export interface ServerConfig {
  name: string;
  server: ToolServer;
  /** What agents cannot be told about it. */
  ignored: string[];
}

export interface ServersFile {
  servers: ServerConfig[];
  inputs: InputConfig[];
  /** Entries that make no sense, by name. */
  invalid: string[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function strings(value: unknown): Record<string, string> {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (typeof item === "string" || typeof item === "number" || typeof item === "boolean" ? [[key, String(item)]] : [])));
}

export function parseServers(text: string): ServersFile {
  const file: unknown = parse(text, [], { allowTrailingComma: true });
  const result: ServersFile = { servers: [], inputs: [], invalid: [] };
  if (!isObject(file)) return result;
  if (Array.isArray(file.inputs)) result.inputs = file.inputs.filter((input): input is InputConfig => isObject(input) && typeof input.id === "string");
  for (const [name, entry] of Object.entries(isObject(file.servers) ? file.servers : {})) {
    if (!isObject(entry)) {
      result.invalid.push(name);
      continue;
    }
    const { type, command, url } = entry;
    if (typeof command === "string" && command && (type === undefined || type === "stdio")) {
      const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
      const ignored = ["cwd", "envFile"].filter((key) => entry[key] !== undefined);
      result.servers.push({ name, ignored, server: { type: "stdio", name, command, args, env: strings(entry.env) } });
    } else if (typeof url === "string" && url && type !== "stdio") {
      result.servers.push({ name, ignored: [], server: { type: type === "sse" ? "sse" : "http", name, url, headers: strings(entry.headers) } });
    } else {
      result.invalid.push(name);
    }
  }
  return result;
}

/** What the user is shown of a server, as the file has it. */
export function describeServer({ server }: ServerConfig): string {
  if (server.type !== "stdio") {
    const headers = Object.keys(server.headers);
    return headers.length ? `${server.url} ${t("(sends {0})", headers.join(", "))}` : server.url;
  }
  const variables = Object.entries(server.env).map(([name, value]) => `${name}=${value}`);
  return [...variables, server.command, ...server.args].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(" ");
}

/** Stands for what a file would run: the same if it runs the same. */
export async function fingerprint(file: ServersFile): Promise<string> {
  const text = JSON.stringify([file.servers.map(({ server }) => server), file.inputs]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface ToolServerHost {
  userFile: string;
  /** The text of a file; undefined if there is none. */
  read(path: string): Promise<string | undefined>;
  /** Replaces the variables in a server, asking for its inputs. Undefined if the user cancels. */
  resolve(server: ToolServer, inputs: InputConfig[], folder: string | undefined): Promise<ToolServer | undefined>;
  /** Whether the user lets agents use a workspace's servers. */
  approve(file: string, servers: readonly ServerConfig[]): Promise<boolean>;
  /** The fingerprints of what was allowed or refused before, by file. */
  decisions: { get(file: string): { fingerprint: string; allowed: boolean } | undefined; set(file: string, value: { fingerprint: string; allowed: boolean }): void };
}

/** The servers for an agent that works in `folder`, and why others are left out. */
export async function collectServers(folder: string, workspaceFile: string, host: ToolServerHost): Promise<{ servers: ToolServer[]; skipped: string[] }> {
  const servers = new Map<string, ToolServer>();
  const skipped: string[] = [];
  for (const path of [host.userFile, workspaceFile]) {
    const own = path === host.userFile;
    const text = await host.read(path);
    if (text === undefined) continue;
    const file = parseServers(text);
    for (const name of file.invalid) skipped.push(t("The tool server “{0}” in {1} has neither a command nor a URL.", name, path));
    if (!file.servers.length) continue;
    if (!own) {
      const mark = await fingerprint(file);
      let decision = host.decisions.get(path);
      if (decision?.fingerprint !== mark) {
        decision = { fingerprint: mark, allowed: await host.approve(path, file.servers) };
        host.decisions.set(path, decision);
      }
      if (!decision.allowed) {
        skipped.push(t("The workspace's tool servers ({0}) are not used, because you did not allow them.", file.servers.map((s) => s.name).join(", ")));
        continue;
      }
    }
    for (const { name, server, ignored } of file.servers) {
      try {
        const resolved = await host.resolve(server, file.inputs, own ? undefined : folder);
        if (!resolved) {
          skipped.push(t("The tool server “{0}” is not used, because a value it needs was not given.", name));
          continue;
        }
        // A workspace's server goes before the user's of the same name.
        servers.set(name, resolved);
        if (ignored.length) skipped.push(t("The tool server “{0}” is used without its {1}, which agents cannot be told.", name, list(ignored.map((key) => `"${key}"`))));
      } catch (error) {
        skipped.push(t("The tool server “{0}” is not used: {1}", name, error instanceof Error ? error.message : String(error)));
      }
    }
  }
  return { servers: [...servers.values()], skipped };
}
