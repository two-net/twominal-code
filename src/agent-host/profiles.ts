// What differs between agents, as data (SRS ARC-3, ACP-5). Everything else
// about an agent comes from the registry or from the agent itself: there is
// no code for one vendor, and no list of models.

import { dirname } from "../base/paths";
import type { LaunchPlan } from "./catalog";
import { object } from "./protocol/read";
import type { ConfigOption } from "./protocol/types";

/** One of the agents offered first. */
export interface AgentProfile {
  id: string;
  name: string;
  /** The registry's agents for it, the preferred one first. */
  agents: readonly string[];
  /** Where a folder has settings for it, which can run programs. No agent changes them without being asked about (SRS ACP-14). */
  folders: readonly string[];
}

export const PROFILES: readonly AgentProfile[] = [
  { id: "claude", name: "Claude", agents: ["claude-acp"], folders: [".claude"] },
  { id: "gemini", name: "Gemini", agents: ["antigravity-acp", "gemini"], folders: [".gemini", ".antigravity"] },
  { id: "gpt", name: "GPT", agents: ["codex-acp"], folders: [".codex"] },
  { id: "grok", name: "Grok", agents: ["grok-build"], folders: [".grok"] },
];

/**
 * How an agent is made to ask before it acts. An agent has permission modes
 * of its own and may start in one that does not ask, from its own settings.
 * The permission mode of a session here (Ask, Accept Edits, Bypass) decides
 * what happens with a request, so the agent must make the request, in every
 * mode (SRS ACP-13, ACP-14).
 */
export interface Asking {
  /** Its modes that ask, the one to start in first. The others stay a choice. */
  modes?: readonly string[];
  /** Put before its usual arguments. */
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  /** A setting of its own that can let it act without asking even so. The thread then says that it decides itself. */
  setting?: string;
  /**
   * How it is kept from what a folder sets up for it: hooks, tool servers,
   * rules that allow things. All of that can run programs as soon as a session
   * opens, so in a workspace that is not trusted the agent must leave it alone
   * (SRS SEC-2). Without this the user is asked before the agent starts.
   * Write one only after trying it with the real agent, as docs/architecture.md
   * says. `env` is what the agent would be started with.
   */
  untrusted?(folders: readonly string[], env: Readonly<Record<string, string>>): Untrusted;
}

/** What an agent is told in a workspace that is not trusted. */
export interface Untrusted {
  /** These win over the user's own. */
  env?: Readonly<Record<string, string>>;
  /** Goes with the request for a session, as the agent's own extension of the protocol. */
  meta?: Readonly<Record<string, unknown>>;
}

/** The folders, and all that they are in. */
function withParents(folders: readonly string[]): string[] {
  const all = new Set<string>();
  for (const folder of folders) for (let at = folder; at && !all.has(at); at = dirname(at)) all.add(at);
  return [...all];
}

function parsed(json: string | undefined): Record<string, unknown> {
  try {
    return object(JSON.parse(json ?? "{}")) ?? {};
  } catch {
    return {};
  }
}

export const ASKING: Readonly<Record<string, Asking>> = {
  // Its SDK reads the user's settings and the folder's; here only the user's
  // (tried with 0.117.1, for sessions that are new, resumed and loaded).
  "claude-acp": { modes: ["default", "plan"], untrusted: () => ({ meta: { claudeCode: { options: { settingSources: ["user"] } } } }) },
  // The adapter takes a folder that the user never decided about for trusted.
  // The folders around it count too: Codex reads the settings of each one up to
  // the root of the repository. This way of writing it wins over every other
  // in the same variable (tried with 2.14.1).
  "codex-acp": {
    modes: ["read-only"],
    untrusted: (folders, env) => ({
      env: { CODEX_CONFIG: JSON.stringify({ ...parsed(env.CODEX_CONFIG), ...Object.fromEntries(withParents(folders).map((folder) => [`projects.${folder}.trust_level`, "untrusted"])) }) },
    }),
  },
  // Its default mode follows the user's own setting, and edits without asking
  // if that is "always-proceed". Its option --settings does not help: 1.5.29
  // does not pass it on to the process that runs the tools (tried).
  "antigravity-acp": { modes: ["default", "plan"], setting: "toolPermission" },
  // Also if the user turned its folder trust off (tried with 0.73.0).
  gemini: { modes: ["default", "plan"], untrusted: () => ({ env: { GEMINI_CLI_TRUST_WORKSPACE: "false" } }) },
  // Grok has no modes over ACP. Without these it follows its config.toml, and
  // Claude Code's settings, which may let it act without asking.
  "grok-build": { args: ["--permission-mode", "default"], env: { GROK_AUTO_PERMISSION_MODE: "0", GROK_DISABLE_AUTOUPDATER: "1" } },
};

/**
 * What has to be done so that an agent asks, by the options of its session:
 * the mode to change to, if it is not in one that asks. `decidesItself` is
 * set if it may act without asking even so.
 */
export function askingMode(
  plan: Pick<LaunchPlan, "askModes" | "asks" | "setting"> | undefined,
  options: readonly ConfigOption[],
): { change?: { option: ConfigOption & { type: "select" }; target: string }; decidesItself: boolean } {
  const modes = plan?.askModes ?? [];
  const decidesItself = plan?.setting !== undefined;
  const option = options.find((one): one is ConfigOption & { type: "select" } => one.category === "mode" && one.type === "select");
  if (!option || !modes.length) return { decidesItself: !plan?.asks || decidesItself };
  if (modes.includes(option.value)) return { decidesItself };
  const target = modes.find((mode) => option.values.some((value) => value.value === mode));
  return target === undefined ? { decidesItself: true } : { change: { option, target }, decidesItself };
}
