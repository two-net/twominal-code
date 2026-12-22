// The agents there are: from the public registry, installed or not, and the
// ones the user added in the settings (SRS ACP-5 to ACP-7).

import { computed, signal } from "@preact/signals";
import { t } from "../base/l10n";
import { agentsInstall, agentsInstalled, agentsRegistry, agentsRemove, type AgentRegistry, type AgentSource, type InstalledAgent, type InstallProgress, type RegistryAgent } from "../platform/ipc";
import { object, strings, text } from "./protocol/read";
import { NODE_ADVICE, ProblemError } from "./problems";
import { ASKING, PROFILES, type AgentProfile } from "./profiles";

/** An entry of the setting `twominal.agents.servers`. */
export interface AgentSetting {
  name?: string;
  /** With a command it is an agent of its own; without, it changes a registry agent. */
  command?: string;
  args: string[];
  env: Record<string, string>;
  /** The agent's mode in which it asks before it acts. */
  askMode?: string;
}

export interface AgentEntry {
  id: string;
  name: string;
  description: string;
  profile?: AgentProfile;
  registry?: RegistryAgent;
  installed?: InstalledAgent;
  setting?: AgentSetting;
  /** The version to update to. */
  update?: string;
  /** It can be started: installed, or a command of the user's. */
  ready: boolean;
}

/** Whether an agent can be made to ask before it does something, so that it can be refused. */
export function asksFirst({ id, setting }: AgentEntry): boolean {
  if (setting?.command || setting?.askMode) return setting.askMode !== undefined;
  return ASKING[id] !== undefined && ASKING[id].setting === undefined;
}

/**
 * Why the download of an agent cannot be checked, if that is known before it
 * is installed (SEC-5). Which checksums npm has is known only once it is asked.
 */
export function uncheckedReason(source: AgentSource | null | undefined): string | undefined {
  if (source?.kind === "binary" && !source.sha256) return t("The registry has no checksum for this agent, so its download cannot be verified.");
  if (source?.kind === "uv") return t("This agent is installed with uv, and what uv downloads cannot be verified here.");
  return undefined;
}

/** How to start an agent, and how it is made to ask. */
export interface LaunchPlan {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Its modes that ask. */
  askModes: readonly string[];
  /** It asks without having been put in a mode. */
  asks: boolean;
  /** Its own setting that can let it act without asking all the same. */
  setting?: string;
  /** To send along when a session is opened. */
  meta?: Readonly<Record<string, unknown>>;
  /** It may follow what an untrusted folder sets up for it, and there is no known way to keep it from that. */
  heedsFolder?: true;
}

export function readSettings(value: unknown): Record<string, AgentSetting> {
  const result: Record<string, AgentSetting> = {};
  for (const [id, item] of Object.entries(object(value) ?? {})) {
    const entry = object(item);
    if (!entry) continue;
    const command = text(entry.command)?.trim();
    const name = text(entry.name);
    const askMode = text(entry.askMode);
    result[id] = {
      args: Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === "string") : [],
      env: strings(entry.env),
      ...(command ? { command } : {}),
      ...(name ? { name } : {}),
      ...(askMode ? { askMode } : {}),
    };
  }
  return result;
}

export interface Installing {
  /** What it is doing, to show. */
  text: string;
  /** From 0 to 1, if known. */
  progress?: number;
}

export class Catalog {
  private readonly installed = signal<readonly InstalledAgent[]>([]);
  private readonly registry = signal<AgentRegistry | undefined>(undefined);
  private readonly settings = signal<Readonly<Record<string, AgentSetting>>>({});
  readonly installing = signal<ReadonlyMap<string, Installing>>(new Map());
  readonly loading = signal(false);

  /** Replaces `${env:NAME}` and the like in a setting's value. */
  resolve: (value: string) => Promise<string> = async (value) => value;

  readonly entries = computed<readonly AgentEntry[]>(() => {
    const entries = new Map<string, AgentEntry>();
    const profiles = new Map(PROFILES.flatMap((profile) => profile.agents.map((id) => [id, profile] as const)));
    const settings = this.settings.value;
    for (const agent of this.registry.value?.agents ?? []) {
      entries.set(agent.id, { id: agent.id, name: agent.name, description: agent.description, registry: agent, ready: false });
    }
    for (const agent of this.installed.value) {
      const known = entries.get(agent.id);
      const update = known?.registry?.source && known.registry.version !== agent.version ? known.registry.version : undefined;
      entries.set(agent.id, { ...(known ?? { id: agent.id, name: agent.name, description: "" }), installed: agent, ready: true, ...(update ? { update } : {}) });
    }
    for (const [id, setting] of Object.entries(settings)) {
      const known = entries.get(id);
      if (setting.command) entries.set(id, { id, name: setting.name ?? id, description: setting.command, setting, ready: true });
      else if (known) entries.set(id, { ...known, setting });
    }
    // The four profiles are there also before the registry was ever read.
    for (const profile of PROFILES) {
      if (!profile.agents.some((id) => entries.has(id))) {
        entries.set(profile.agents[0], { id: profile.agents[0], name: profile.name, description: "", ready: false });
      }
    }
    return [...entries.values()].map((entry) => {
      const profile = entry.setting?.command ? undefined : profiles.get(entry.id);
      return profile ? { ...entry, profile } : entry;
    });
  });

  /** The agents a thread can be started with now. */
  readonly ready = computed(() => this.entries.value.filter((entry) => entry.ready));

  readonly fetchedAt = computed(() => this.registry.value?.fetchedAt ?? null);
  /** Why the registry could not be fetched, if it could not. */
  readonly offline = computed(() => this.registry.value?.error ?? null);

  entry(id: string): AgentEntry | undefined {
    return this.entries.peek().find((entry) => entry.id === id);
  }

  setSettings(value: unknown): void {
    this.settings.value = readSettings(value);
  }

  async loadInstalled(): Promise<void> {
    this.installed.value = await agentsInstalled();
  }

  /**
   * Reads the registry: a kept copy if it is at most a day old, unless
   * `refresh`. Only called when the user looks for agents, and to update those
   * that are installed: nothing is sent or fetched otherwise (SEC-3).
   */
  async loadRegistry(refresh = false): Promise<void> {
    if (this.loading.peek()) return;
    this.loading.value = true;
    try {
      this.registry.value = await agentsRegistry(refresh);
    } finally {
      this.loading.value = false;
    }
  }

  private setInstalling(id: string, state: Installing | undefined): void {
    const next = new Map(this.installing.peek());
    if (state) next.set(id, state);
    else next.delete(id);
    this.installing.value = next;
  }

  /** Installs or updates. `log` gets what the package manager prints. */
  async install(id: string, allowUnverified: boolean, log: (line: string) => void = () => undefined): Promise<void> {
    if (this.installing.peek().has(id)) return;
    this.setInstalling(id, { text: t("Starting…") });
    try {
      await agentsInstall(id, allowUnverified, (event: InstallProgress) => {
        if (event.kind === "log") {
          log(event.text);
          this.setInstalling(id, { text: t("Installing…") });
        } else if (event.kind === "unpack") {
          this.setInstalling(id, { text: t("Unpacking…") });
        } else {
          const size = (bytes: number) => t("{0} MB", Math.round(bytes / 1024 / 1024));
          this.setInstalling(id, {
            text: event.total ? t("Downloading {0} of {1}", size(event.received), size(event.total)) : t("Downloading {0}", size(event.received)),
            ...(event.total ? { progress: event.received / event.total } : {}),
          });
        }
      });
      await this.loadInstalled();
    } finally {
      this.setInstalling(id, undefined);
    }
  }

  async remove(id: string): Promise<void> {
    await agentsRemove(id);
    await this.loadInstalled();
  }

  /** `untrusted` are the folders it works in, if the user does not trust them (SEC-2). */
  async launchPlan(id: string, untrusted?: readonly string[]): Promise<LaunchPlan> {
    const entry = this.entry(id);
    const setting = entry?.setting;
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(setting?.env ?? {})) env[name] = await this.resolve(value);
    const args = await Promise.all((setting?.args ?? []).map((arg) => this.resolve(arg)));
    const askMode = setting?.askMode;
    if (setting?.command) {
      return { command: await this.resolve(setting.command), args, env, askModes: askMode ? [askMode] : [], asks: false, ...(untrusted ? { heedsFolder: true } : {}) };
    }
    const name = entry?.name ?? id;
    if (!entry?.installed) {
      throw new ProblemError({ kind: "install", message: t("{0} is not installed.", name), advice: t("Install it on the Agents page.") });
    }
    const { launch, missing } = entry.installed;
    if (!launch) {
      throw new ProblemError(
        missing === "node"
          ? { kind: "node", message: t("{0} needs Node.js, which was not found on this computer.", name), advice: NODE_ADVICE }
          : { kind: "install", message: t("The files of {0} are gone.", name), advice: t("Install it again on the Agents page.") },
      );
    }
    const asking = ASKING[id];
    // The user's variables win, also over the ones that make it ask.
    const usual = { ...launch.env, ...asking?.env, ...env };
    const apart = untrusted && asking?.untrusted?.(untrusted, usual);
    return {
      command: launch.command,
      args: [...insertArgs(launch, asking?.args ?? []), ...args],
      env: { ...usual, ...apart?.env },
      askModes: askMode ? [askMode] : (asking?.modes ?? []),
      asks: asking?.args !== undefined || asking?.env !== undefined,
      ...(asking?.setting === undefined ? {} : { setting: asking.setting }),
      ...(apart?.meta ? { meta: apart.meta } : {}),
      ...(untrusted && !apart ? { heedsFolder: true } : {}),
    };
  }
}

/** Puts `extra` before the agent's own arguments, but after the script Node.js runs. */
function insertArgs(launch: { command: string; args: string[] }, extra: readonly string[]): string[] {
  const script = /(^|[\\/])node(\.exe)?$/i.test(launch.command) ? 1 : 0;
  return [...launch.args.slice(0, script), ...extra, ...launch.args.slice(script)];
}
