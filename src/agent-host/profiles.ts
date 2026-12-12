// What differs between agents, as data (SRS ARC-3, ACP-5). Everything else
// about an agent comes from the registry or from the agent itself: there is
// no code for one vendor, and no list of models.

import type { LaunchPlan } from "./catalog";
import type { ConfigOption } from "./protocol/types";

/** One of the agents offered first. */
export interface AgentProfile {
  id: string;
  name: string;
  /** The registry's agents for it, the preferred one first. */
  agents: readonly string[];
}

export const PROFILES: readonly AgentProfile[] = [
  { id: "claude", name: "Claude", agents: ["claude-acp"] },
  { id: "gemini", name: "Gemini", agents: ["antigravity-acp", "gemini"] },
  { id: "gpt", name: "GPT", agents: ["codex-acp"] },
  { id: "grok", name: "Grok", agents: ["grok-build"] },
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
}

export const ASKING: Readonly<Record<string, Asking>> = {
  "claude-acp": { modes: ["default", "plan"] },
  "codex-acp": { modes: ["read-only"] },
  // Its default mode follows the user's own setting, and edits without asking
  // if that is "always-proceed". Its option --settings does not help: 1.5.29
  // does not pass it on to the process that runs the tools (tried).
  "antigravity-acp": { modes: ["default", "plan"], setting: "toolPermission" },
  gemini: { modes: ["default", "plan"] },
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
