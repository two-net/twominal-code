// The editor core reads settings through this interface, which the
// workbench's configuration service satisfies. Dependencies point from the
// workbench to the editor core, not back.

import type { Disposable } from "../base/event";

export interface SettingsScope {
  /** A file path, for folder settings. */
  resource?: string;
  language?: string;
}

export interface EditorSettings {
  get<T>(key: string, scope?: SettingsScope): T;
  onDidChange(listener: (e: { affects(section: string): boolean }) => void): Disposable;
}

let provider: EditorSettings | undefined;

export function setEditorSettings(settings: EditorSettings): void {
  provider = settings;
}

export function settings(): EditorSettings {
  if (!provider) throw new Error("The editor core has no settings yet.");
  return provider;
}
