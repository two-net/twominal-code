// What extensions have for agents (SRS EXT-15): their tools and their tool
// servers (MCP). Manifests say which there are; the extension host has the
// programs behind them. Which tools agents are offered is the user's choice.

import { computed, signal } from "@preact/signals";
import type { ExtensionTool, ExtensionTools } from "../../agent-host/extensionTools";
import type { ToolServer } from "../../agent-host/protocol/types";
import { t } from "../../base/l10n";
import { os } from "../../base/os";
import type { HostRun } from "../../extension-host/client/hostClient";
import type { ServerData, ServersData } from "../../extension-host/protocol/ai";
import { errorMessage } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { holds, menusVersion } from "../menus";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { workForAgent } from "./agentEdits";
import { answerOf, tokenOf } from "./modelParts";

export const TOOLS_SETTING = "twominal.agents.extensionTools";
export const TOOLS_OFF_SETTING = "twominal.agents.disabledTools";

export interface ContributedTool extends ExtensionTool {
  when?: string;
  /** What it does, for people. */
  about?: string;
}
/** The tools that manifests declare. */
export const contributedTools = signal<readonly ContributedTool[]>([]);
/** The providers of tool servers that manifests declare, with their extensions. */
export const contributedServers = signal<readonly { id: string; extension: string }[]>([]);

/** The extension host, once it takes calls. Undefined if there is none. */
let hostRun: () => Promise<HostRun | undefined> = async () => undefined;
let nameOf: (extension: string) => string = (id) => id;
export function setAiHost(run: typeof hostRun, name: typeof nameOf): void {
  hostRun = run;
  nameOf = name;
}
export async function readyHost(): Promise<HostRun> {
  const run = await hostRun();
  if (!run) throw new Error(t("Extensions do not run now."));
  return run;
}
const aiHost = async () => (await readyHost()).host.ai;

const isOn = () => settingValue<boolean>(TOOLS_SETTING, true);
const turnedOff = (): string[] => {
  const names = settingValue<unknown>(TOOLS_OFF_SETTING, []);
  return Array.isArray(names) ? names.map(String) : [];
};
/** Those that make sense now, by their `when` clauses. */
const usable = computed(() => (menusVersion.value, contributedTools.value.filter(({ when }) => holds(when))));

export const extensionTools: ExtensionTools = {
  tools: computed(() => {
    configuration.version.value; // again on every settings change
    if (!isOn()) return [];
    const off = turnedOff();
    return usable.value.filter(({ name }) => !off.includes(name));
  }),
  preview: async (name, input, stop) => (await aiHost()).previewTool(name, input, tokenOf(stop)),
  use: async (name, input, stop, edits) => {
    const ai = await aiHost();
    return answerOf(await workForAgent(edits, (work) => ai.useTool(name, input, work, tokenOf(stop))));
  },
};

/** Lets the user say which tools of extensions agents are offered. */
export async function chooseTools(): Promise<void> {
  const tools = contributedTools.peek();
  if (!tools.length) return void notifications.info(t("No extension that is on has tools for agents."));
  const off = isOn() ? turnedOff() : tools.map(({ name }) => name);
  const items = tools.map(({ name, title, from, about, description }) => ({ label: title, description: `${name} · ${from}`, detail: about ?? description.split("\n", 1)[0], name }));
  const chosen = await quickInput.pickMany(items, { title: t("Tools of Extensions for Agents"), placeholder: t("The tools that agents are offered"), matchOnDescription: true, checked: items.filter(({ name }) => !off.includes(name)) });
  if (!chosen) return;
  const now = new Set(chosen.map(({ name }) => name));
  // What was turned off and is not there now stays so.
  const next = [...turnedOff().filter((name) => !tools.some((tool) => tool.name === name)), ...tools.flatMap(({ name }) => (now.has(name) ? [] : [name]))];
  await configuration.update(TOOLS_OFF_SETTING, next.length ? [...new Set(next)].sort() : undefined);
  if (now.size && !isOn()) await configuration.update(TOOLS_SETTING, undefined);
}

// ---- Tool servers ----

/** Extensions may have to look for something first. A thread does not wait longer. */
const SERVERS_LIMIT = 20_000;

/** Agents take only such names, and name tools after their server. */
export function serverName(label: string, taken: ReadonlySet<string>): string {
  const name = label.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "") || "server";
  let unique = name;
  for (let i = 2; taken.has(unique); i++) unique = `${name}-${i}`;
  return unique;
}

/** Agents cannot be told in which folder a server is to run. A shell can. */
export function serverFor(data: ServerData, name: string, place: string, windows = os() === "windows"): { server: ToolServer; ignored?: string } {
  if (data.type === "http") return { server: { type: "http", name, url: data.url, headers: data.headers } };
  const { command, args, env, cwd } = data;
  if (cwd === undefined || cwd === place) return { server: { type: "stdio", name, command, args, env } };
  if (windows) return { server: { type: "stdio", name, command, args, env }, ignored: t("The tool server “{0}” does not run in {1}, where its extension wants it, because agents cannot be told that.", data.label, cwd) };
  return { server: { type: "stdio", name, command: "/bin/sh", args: ["-c", 'cd "$0" && exec "$@"', cwd, command, ...args], env } };
}

/** The tool servers of extensions, for an agent that works in `place`. `taken`: the names of the others that it gets. */
export async function extensionServers(place: string, taken: Iterable<string>): Promise<{ servers: ToolServer[]; skipped: string[] }> {
  const servers: ToolServer[] = [];
  const skipped: string[] = [];
  if (!isOn() || !contributedServers.peek().length) return { servers, skipped };
  let found: ServersData[];
  try {
    found = await (await aiHost()).toolServers(tokenOf(AbortSignal.timeout(SERVERS_LIMIT)));
  } catch (error) {
    return { servers, skipped: [t("The tool servers of extensions are not used: {0}", errorMessage(error))] };
  }
  const names = new Set(taken);
  for (const { extension, servers: own } of found) {
    for (const data of own) {
      const name = serverName(data.label, names);
      names.add(name);
      const { server, ignored } = serverFor(data, name, place);
      servers.push(server);
      if (ignored) skipped.push(`${nameOf(extension)}: ${ignored}`);
    }
  }
  return { servers, skipped };
}
