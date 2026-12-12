// The settings Twominal Code understands. Defaults are VS Code's, so an
// imported settings.json means the same thing here. Each feature registers
// its own settings next to its code.

export type SettingScope = "application" | "window" | "resource" | "language-overridable";

export interface SettingSchema {
  key: string;
  type: "boolean" | "string" | "number" | "integer" | "array" | "object";
  default: unknown;
  description: string;
  enum?: readonly (string | number)[];
  enumDescriptions?: readonly string[];
  minimum?: number;
  maximum?: number;
  /** Default "window". */
  scope?: SettingScope;
  /** It can make the app run a program: a folder that is not trusted cannot set it (SRS EXT-10). */
  restricted?: boolean;
  /** Takes effect only after a restart; the settings editor says so. */
  requiresRestart?: boolean;
  /** Settings editor group, e.g. "Workbench › Appearance". */
  category: string;
}

const registry = new Map<string, SettingSchema>();
const listeners = new Set<() => void>();

export function registerSettings(settings: readonly SettingSchema[]): void {
  for (const setting of settings) {
    registry.set(setting.key, setting);
  }
  for (const listener of listeners) listener();
}

export function settingSchema(key: string): SettingSchema | undefined {
  return registry.get(key);
}

export function allSettings(): SettingSchema[] {
  return [...registry.values()];
}

export function onDidRegisterSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A settings-file text with every registered default, for the default layer. */
export function defaultsText(): string {
  const values: Record<string, unknown> = {};
  for (const setting of registry.values()) {
    values[setting.key] = setting.default;
  }
  return JSON.stringify(values);
}
