// launch.json (SRS WB-13): the debug configurations and compounds of each
// folder's .vscode/launch.json and of a workspace file's "launch" section,
// read as VS Code reads them: the OS's section over the rest, hidden ones
// left out, and the order `presentation` asks for.

import { t } from "../../base/l10n";
import type { InputConfig, Os, TaskFolder } from "../tasks/taskConfig";

export interface Presentation {
  hidden?: boolean;
  group?: string;
  order?: number;
}

export interface LaunchConfig {
  type: string;
  request: "launch" | "attach";
  name: string;
  preLaunchTask?: string | { task: string; type?: string };
  postDebugTask?: string | { task: string; type?: string };
  /** The port of an adapter that is already running. */
  debugServer?: number;
  presentation?: Presentation;
  [key: string]: unknown;
}

export interface Compound {
  name: string;
  configurations: (string | { name: string; folder: string })[];
  preLaunchTask?: string;
  stopAll?: boolean;
  presentation?: Presentation;
}

/** Where a configuration or compound comes from. */
export interface LaunchSource {
  /** The folder whose launch.json has it; for the workspace file's, the first folder. */
  folder?: TaskFolder;
  inWorkspaceFile: boolean;
}

export interface LaunchEntry extends LaunchSource {
  config: LaunchConfig;
}

export interface CompoundEntry extends LaunchSource {
  compound: Compound;
}

export interface LaunchFile {
  configurations: LaunchEntry[];
  compounds: CompoundEntry[];
  inputs: InputConfig[];
  issues: string[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** The configuration with its OS's section over it, as VS Code's getEffectiveConfigForPlatform. */
export function forPlatform(config: Json, os: Os): Json {
  const specific = config[os];
  const { osx: _osx, windows: _windows, linux: _linux, ...rest } = config;
  void _osx;
  void _windows;
  void _linux;
  if (!isObject(specific)) return rest;
  const presentation = isObject(specific.presentation) ? { ...(isObject(rest.presentation) ? rest.presentation : {}), ...specific.presentation } : rest.presentation;
  return { ...rest, ...specific, ...(presentation !== undefined ? { presentation } : {}) };
}

export function parseLaunchFile(json: unknown, os: Os, source: LaunchSource): LaunchFile {
  const file: LaunchFile = { configurations: [], compounds: [], inputs: [], issues: [] };
  if (!isObject(json)) return file;
  for (const item of Array.isArray(json.configurations) ? json.configurations : []) {
    if (!isObject(item)) continue;
    const config = forPlatform(item, os);
    const name = typeof config.name === "string" ? config.name : undefined;
    if (!name) {
      file.issues.push(t("A launch configuration has no 'name' and is left out."));
      continue;
    }
    file.configurations.push({ ...source, config: config as LaunchConfig });
  }
  for (const item of Array.isArray(json.compounds) ? json.compounds : []) {
    if (!isObject(item) || typeof item.name !== "string") continue;
    const configurations = Array.isArray(item.configurations)
      ? item.configurations.filter((c): c is Compound["configurations"][number] => typeof c === "string" || (isObject(c) && typeof c.name === "string" && typeof c.folder === "string"))
      : [];
    file.compounds.push({
      ...source,
      compound: {
        name: item.name,
        configurations,
        preLaunchTask: typeof item.preLaunchTask === "string" ? item.preLaunchTask : undefined,
        stopAll: item.stopAll === true,
        presentation: isObject(item.presentation) ? (item.presentation as Presentation) : undefined,
      },
    });
  }
  for (const input of Array.isArray(json.inputs) ? json.inputs : []) {
    if (isObject(input) && typeof input.id === "string" && (input.type === "promptString" || input.type === "pickString" || input.type === "command")) {
      file.inputs.push(input as unknown as InputConfig);
    }
  }
  return file;
}

/** What makes a configuration unusable, in VS Code's words; none when it can start. */
export function configProblem(config: LaunchConfig): string | undefined {
  if (typeof config.type !== "string" || !config.type) return t("Missing property 'type' for the chosen launch configuration.");
  if (config.request !== "launch" && config.request !== "attach") return t("Attribute 'request' has an unsupported value '{0}' in the chosen debug configuration.", String(config.request));
  return undefined;
}

function compareOrders(a: number | undefined, b: number | undefined): number {
  if (typeof a !== "number") return typeof b !== "number" ? 0 : 1;
  if (typeof b !== "number") return -1;
  return a - b;
}

/** Without hidden ones, in `presentation` order: grouped first (by group), then the rest, as VS Code's getVisibleAndSorted. */
export function visibleAndSorted<T extends { presentation?: Presentation }>(items: readonly T[]): T[] {
  return items
    .filter((item) => !item.presentation?.hidden)
    .sort((first, second) => {
      const a = first.presentation;
      const b = second.presentation;
      if (!a) return b ? 1 : 0;
      if (!b) return -1;
      if (!a.group) return b.group ? 1 : compareOrders(a.order, b.order);
      if (!b.group) return -1;
      if (a.group !== b.group) return a.group.localeCompare(b.group);
      return compareOrders(a.order, b.order);
    });
}

/** The task name in preLaunchTask or postDebugTask. */
export function taskName(value: LaunchConfig["preLaunchTask"]): string | undefined {
  if (typeof value === "string") return value || undefined;
  if (isObject(value) && typeof value.task === "string") return value.task;
  return undefined;
}
