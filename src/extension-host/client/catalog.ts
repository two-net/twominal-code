// The installed extensions: which there are, whether each may run in this
// window and if not why, and how others get installed (SRS EXT-2, EXT-4,
// EXT-7, EXT-14).

import { computed, signal } from "@preact/signals";
import { t } from "../../base/l10n";
import { errorMessage, extensionsDetails, extensionsDisable, extensionsInstall, extensionsInstalled, extensionsInstallVsix, extensionsReadVsix, extensionsRemove, extensionsVersions, type ExtensionVersion, type InstalledExtension } from "../../platform/ipc";
import { API_VERSION, compareVersions } from "../manifest/engine";
import { knownProblem, newestThatFits, problemWith } from "../manifest/fits";
import { extensionKey, manifestId, readManifest, type ExtensionManifest } from "../manifest/manifest";

/** Why an extension does not run in this window. */
export type Off =
  | { kind: "safeMode" }
  /** The workspace is not trusted, and it does not say that it is safe there (EXT-10). */
  | { kind: "untrusted"; text: string | undefined }
  /** It cannot run in this app, or its files are damaged. */
  | { kind: "problem"; text: string }
  | { kind: "everywhere" }
  | { kind: "workspace" }
  /** Another one that it needs is missing or off. */
  | { kind: "dependency"; id: string; missing: boolean };

export interface ExtensionEntry {
  id: string;
  /** The id in lower case. */
  key: string;
  name: string;
  version: string;
  installed: InstalledExtension;
  /** It comes with the app: it can be disabled, but not updated or removed. */
  builtin: boolean;
  manifest: ExtensionManifest | undefined;
  off: Off | undefined;
  /** The version to update to. */
  update: string | undefined;
}

export interface Installing {
  /** What it is doing, to show. */
  text: string;
  /** From 0 to 1, if known. */
  progress?: number;
}

/** One extension to install, as part of a plan. */
export interface Step {
  id: string;
  name: string;
  version: string;
  preRelease: boolean;
  /** False: the registry has no checksum, so nobody can check the download (SEC-5). */
  checksum: boolean;
  /** It comes with a pack: the rest goes on if it cannot be installed. */
  optional: boolean;
}

export interface Plan {
  steps: Step[];
  /** Members of packs that will be missing, and why. */
  left: { id: string; reason: string }[];
}

/**
 * The extensions that come with VS Code have this publisher, and so does what
 * the app adds to them (TOML). They are never in the registry's hands: the app
 * has most of them, and does without the rest.
 */
export const isBuiltin = (id: string) => extensionKey(id).startsWith("vscode.");

/** How many pages of old versions are looked through for one that fits. */
const MAX_PAGES = 8;

/** The newest version that fits this app, or why there is none. */
export async function chooseVersion(id: string, preRelease: boolean): Promise<ExtensionVersion> {
  const problem = knownProblem(id);
  if (problem) throw new Error(t("{0} cannot be installed. {1}", id, problem));
  const seen: ExtensionVersion[] = [];
  let offset: number | null = 0;
  for (let page = 0; page < MAX_PAGES && offset !== null; page++) {
    const found = await extensionsVersions(id, offset);
    seen.push(...found.versions);
    const best = newestThatFits(seen, preRelease);
    // One that is not final is the last resort: there may be a final one further back.
    if (best && (preRelease || !best.preRelease)) return best;
    offset = found.next;
  }
  const last = newestThatFits(seen, true);
  if (last) return last;
  if (!seen.length) throw new Error(t("The registry has no {0} for this computer.", id));
  throw new Error(t("No version of {0} fits this app, which has the extension API of VS Code {1}. The newest needs VS Code {2}.", id, API_VERSION, seen[0].engine || "?"));
}

export class ExtensionCatalog {
  private readonly installed = signal<readonly { installed: InstalledExtension; manifest: ExtensionManifest | undefined }[]>([]);
  private readonly disabled = signal<ReadonlySet<string>>(new Set());
  /** What this workspace says about an extension, against what holds everywhere. */
  private readonly workspace = signal<Readonly<Record<string, boolean>>>({});
  private readonly updates = signal<ReadonlyMap<string, string>>(new Map());
  readonly safeMode = signal(false);
  /** Whether the user trusts this window's workspace (EXT-10). */
  readonly trusted = signal(true);
  /** What the user says about extensions in workspaces that are not trusted, by id in lower case, against their authors. */
  readonly untrustedSupport = signal<ReadonlyMap<string, boolean | "limited">>(new Map());
  /** The list of installed extensions has been read. */
  readonly loaded = signal(false);
  /** By id in lower case. */
  readonly installing = signal<ReadonlyMap<string, Installing>>(new Map());

  /** Called with what this workspace says now, to keep it. */
  saveWorkspace: (enablement: Readonly<Record<string, boolean>>) => void = () => undefined;

  readonly entries = computed<readonly ExtensionEntry[]>(() => {
    const all = new Map(this.installed.value.map((one) => [extensionKey(one.installed.id), one]));
    const own = new Map<string, Off | undefined>();
    for (const [key, one] of all) own.set(key, this.ownReason(key, one));
    /** With the extensions it needs. Two that need each other are no reason to be off. */
    const reason = (key: string, above: ReadonlySet<string>): Off | undefined => {
      const off = own.get(key);
      if (off) return off;
      for (const id of all.get(key)?.manifest?.extensionDependencies ?? []) {
        if (above.has(id) || (isBuiltin(id) && !all.has(id))) continue;
        if (!all.has(id)) return { kind: "dependency", id, missing: true };
        if (reason(id, new Set([...above, key]))) return { kind: "dependency", id: all.get(id)!.installed.id, missing: false };
      }
      return undefined;
    };
    return [...all]
      .map(([key, { installed, manifest }]) => {
        const update = this.updates.value.get(key);
        return {
          id: installed.id,
          key,
          name: manifest?.displayName ?? installed.id,
          version: installed.version,
          installed,
          builtin: installed.source.kind === "builtin",
          manifest,
          off: reason(key, new Set()),
          update: update && compareVersions(update, installed.version) > 0 ? update : undefined,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  /** Those that may run in this window. */
  readonly enabled = computed(() => this.entries.value.filter((entry) => !entry.off));

  private ownReason(key: string, { installed, manifest }: { installed: InstalledExtension; manifest: ExtensionManifest | undefined }): Off | undefined {
    if (!manifest) return { kind: "problem", text: installed.problem ? t("It cannot be loaded: {0}.", installed.problem) : t("Its package.json is not that of an extension.") };
    const problem = installed.source.kind !== "builtin" && problemWith(installed.id, manifest);
    if (problem) return { kind: "problem", text: problem };
    if (this.safeMode.value) return { kind: "safeMode" };
    const here = this.workspace.value[key];
    if (here === false) return { kind: "workspace" };
    if (here === undefined && this.disabled.value.has(key)) return { kind: "everywhere" };
    if (!this.trusted.value && this.untrusted(key, manifest) === false) return { kind: "untrusted", text: manifest.untrustedWorkspaces?.description };
    return undefined;
  }

  /** Whether an extension works in a workspace that is not trusted. One without a program has nothing that could run there. */
  private untrusted(key: string, manifest: ExtensionManifest): boolean | "limited" {
    return this.untrustedSupport.value.get(key) ?? manifest.untrustedWorkspaces?.supported ?? !(manifest.main || manifest.browser);
  }

  /** Settings that extensions do not want from a workspace that is not trusted. */
  readonly restrictedSettings = computed<ReadonlySet<string>>(
    () => new Set(this.installed.value.flatMap(({ installed, manifest }) => (manifest && this.untrusted(extensionKey(installed.id), manifest) === "limited" ? manifest.untrustedWorkspaces?.restrictedConfigurations ?? [] : []))),
  );

  entry(id: string): ExtensionEntry | undefined {
    const key = extensionKey(id);
    return this.entries.peek().find((entry) => entry.key === key);
  }

  /** Reads what is installed. `anew`: for the first time in this window. */
  async load(anew = false): Promise<void> {
    const { extensions, disabled } = await extensionsInstalled(anew);
    const before = new Map(this.installed.peek().map((one) => [one.installed.path, one]));
    // An unchanged one stays the same object: whoever reads manifests need not read it again.
    this.installed.value = extensions.map((installed) => {
      const known = before.get(installed.path);
      return known && !installed.problem && known.manifest ? { installed, manifest: known.manifest } : { installed, manifest: readManifest(installed.manifest, installed.nls) };
    });
    this.disabled.value = new Set(disabled);
    this.loaded.value = true;
  }

  restoreWorkspace(enablement: unknown): void {
    if (typeof enablement !== "object" || enablement === null) return;
    this.workspace.value = Object.fromEntries(Object.entries(enablement).filter((e): e is [string, boolean] => typeof e[1] === "boolean"));
  }

  private setWorkspace(key: string, enabled: boolean | undefined): void {
    const next = { ...this.workspace.peek() };
    if (enabled === undefined) delete next[key];
    else next[key] = enabled;
    this.workspace.value = next;
    this.saveWorkspace(next);
  }

  /** Turns an extension on or off, everywhere or in this workspace only. */
  async enable(id: string, enabled: boolean, where: "everywhere" | "workspace"): Promise<void> {
    const key = extensionKey(id);
    if (where === "workspace") {
      const everywhere = !this.disabled.peek().has(key);
      this.setWorkspace(key, enabled === everywhere ? undefined : enabled);
      return;
    }
    await extensionsDisable(id, !enabled);
    // The user said it here, so it holds here too.
    this.setWorkspace(key, undefined);
    await this.load();
  }

  /** Installed extensions that need this one. */
  dependents(id: string): ExtensionEntry[] {
    const key = extensionKey(id);
    return this.entries.peek().filter((entry) => entry.key !== key && entry.manifest?.extensionDependencies.includes(key));
  }

  /**
   * What has to be installed for an extension: the ones it needs first, then
   * itself, then the rest of its pack. With `version`, that one.
   */
  async plan(id: string, options: { version?: string; preRelease?: boolean } = {}): Promise<Plan> {
    if (isBuiltin(id)) throw new Error(t("{0} is part of this app.", id));
    const plan: Plan = { steps: [], left: [] };
    const seen = new Set<string>();
    const add = async (wanted: string, optional: boolean, version?: string, preRelease = false): Promise<void> => {
      const key = extensionKey(wanted);
      if (seen.has(key)) return;
      seen.add(key);
      const chosen = version ?? (await chooseVersion(wanted, preRelease)).version;
      const details = await extensionsDetails(wanted, chosen);
      for (const needed of details.dependencies) if (!isBuiltin(needed) && !this.entry(needed)) await add(needed, false);
      plan.steps.push({ id: details.id, name: details.name, version: details.version, preRelease, checksum: details.checksum, optional });
      for (const member of details.pack) {
        if (isBuiltin(member) || this.entry(member) || seen.has(extensionKey(member))) continue;
        const before = plan.steps.length;
        const known = [...seen];
        try {
          await add(member, true);
        } catch (error) {
          // What only this member needs is not installed either; another may ask for it again.
          plan.steps.length = before;
          seen.clear();
          for (const one of [...known, extensionKey(member)]) seen.add(one);
          plan.left.push({ id: member, reason: errorMessage(error) });
        }
      }
    };
    await add(id, false, options.version, options.preRelease);
    return plan;
  }

  /** Carries out a plan. Gives the members of packs that could not be installed. */
  async install(plan: Plan, allowUnverified: boolean): Promise<Plan["left"]> {
    const left = [...plan.left];
    for (const step of plan.steps) this.setInstalling(step.id, { text: t("Waiting…") });
    try {
      for (const step of plan.steps) {
        try {
          await extensionsInstall(step.id, step.version, { preRelease: step.preRelease, allowUnverified }, (event) => this.setInstalling(step.id, progressOf(event)));
          this.setUpdate(step.id, undefined);
        } catch (error) {
          if (!step.optional) throw error;
          left.push({ id: step.id, reason: errorMessage(error) });
        } finally {
          this.setInstalling(step.id, undefined);
        }
      }
    } finally {
      for (const step of plan.steps) this.setInstalling(step.id, undefined);
      await this.load();
    }
    return left;
  }

  /** Reads a VSIX file. Fails with the reason if it cannot run here. `otherPlatform`: it is made for that, and may not work. */
  async checkVsix(path: string): Promise<{ manifest: ExtensionManifest; otherPlatform?: string }> {
    const { manifest: json, nls, otherPlatform } = await extensionsReadVsix(path);
    const manifest = readManifest(json, nls);
    if (!manifest) throw new Error(t("Its package.json does not say which extension it is."));
    const id = manifestId(manifest);
    if (isBuiltin(id)) throw new Error(t("{0} is part of this app.", id));
    const problem = problemWith(id, manifest);
    if (problem) throw new Error(t("{0} cannot be installed. {1}", manifest.displayName, problem));
    return { manifest, otherPlatform: otherPlatform ?? undefined };
  }

  async installVsix(path: string): Promise<void> {
    await extensionsInstallVsix(path);
    await this.load();
  }

  async remove(id: string): Promise<void> {
    await extensionsRemove(id);
    this.setWorkspace(extensionKey(id), undefined);
    this.setUpdate(id, undefined);
    await this.load();
  }

  /** Looks for newer versions of the extensions that came from a registry. Gives what could not be asked. */
  async checkUpdates(): Promise<{ id: string; reason: string }[]> {
    const failed: { id: string; reason: string }[] = [];
    const found = new Map<string, string>();
    const queue = this.entries.peek().filter((entry) => entry.installed.source.kind === "registry" && !knownProblem(entry.id));
    const worker = async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        try {
          const { version } = await chooseVersion(entry.id, entry.installed.preRelease);
          if (compareVersions(version, entry.version) > 0) found.set(entry.key, version);
        } catch (error) {
          failed.push({ id: entry.id, reason: errorMessage(error) });
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    this.updates.value = found;
    return failed;
  }

  /** What the last check found, by id in lower case; another window may have done it. */
  knownUpdates(): Record<string, string> {
    return Object.fromEntries(this.updates.peek());
  }

  restoreUpdates(known: unknown): void {
    if (typeof known !== "object" || known === null) return;
    this.updates.value = new Map(Object.entries(known).filter((e): e is [string, string] => typeof e[1] === "string"));
  }

  private setUpdate(id: string, version: string | undefined): void {
    const next = new Map(this.updates.peek());
    if (version) next.set(extensionKey(id), version);
    else next.delete(extensionKey(id));
    this.updates.value = next;
  }

  private setInstalling(id: string, state: Installing | undefined): void {
    const next = new Map(this.installing.peek());
    if (state) next.set(extensionKey(id), state);
    else next.delete(extensionKey(id));
    this.installing.value = next;
  }
}

function progressOf(event: { kind: "unpack" } | { kind: "download"; received: number; total: number | null }): Installing {
  if (event.kind === "unpack") return { text: t("Unpacking…") };
  const size = (bytes: number) => (bytes < 1024 * 1024 ? t("{0} KB", Math.ceil(bytes / 1024)) : t("{0} MB", Math.round(bytes / 1024 / 1024)));
  return event.total ? { text: t("Downloading {0} of {1}", size(event.received), size(event.total)), progress: event.received / event.total } : { text: t("Downloading {0}", size(event.received)) };
}

/** Why an extension is off, in a sentence; nothing for one that runs. */
export function offText(off: Off | undefined): string {
  switch (off?.kind) {
    case undefined:
      return "";
    case "safeMode":
      return t("Off in safe mode.");
    case "untrusted":
      return `${t("Off in Restricted Mode.")} ${off.text ?? ""}`.trim();
    case "problem":
      return off.text;
    case "everywhere":
      return t("Disabled.");
    case "workspace":
      return t("Disabled in this workspace.");
    case "dependency":
      return off.missing ? t("Off: it needs {0}, which is not installed.", off.id) : t("Off: it needs {0}, which is off.", off.id);
  }
}
