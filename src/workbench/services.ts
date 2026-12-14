// The workbench's keybinding, context-key and command infrastructure is
// VS Code's own, as bundled in Monaco: one keybinding resolver for the whole
// window (chords, `when` clauses, weights, user overrides), one context-key
// service, one command registry. This module starts those services and is the
// only place that reaches into Monaco's internals for them.

import "monaco-editor";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IKeybindingService } from "monaco-editor/platform/keybinding/common/keybinding";
import type { IKeybindingService as KeybindingService } from "monaco-editor/platform/keybinding/common/keybinding";
import { IContextKeyService } from "monaco-editor/platform/contextkey/common/contextkey";
import type { IContextKeyService as ContextKeyService } from "monaco-editor/platform/contextkey/common/contextkey";
import { ContextKeyService as MonacoContextKeyService } from "monaco-editor/platform/contextkey/browser/contextKeyService";
import { ICommandService } from "monaco-editor/platform/commands/common/commands";
import type { ICommandService as CommandService } from "monaco-editor/platform/commands/common/commands";
import { IConfigurationService } from "monaco-editor/platform/configuration/common/configuration";
import { IStandaloneThemeService } from "monaco-editor/editor/standalone/common/standaloneTheme";
import { configuration } from "./config/configuration";

let started = false;

/**
 * Starts the services with the workbench's own in place of some of Monaco's,
 * such as for notifications, by their names there. It gives `when` clauses the app's settings
 * (`config.editor.tabSize`). Must run before anything creates an editor.
 */
export function startServices(overrides: Record<string, object>): void {
  if (started) return;
  started = true;
  const settings = {
    getValue: (key: string) => configuration.get(key),
    onDidChangeConfiguration: (listener: (e: { source: number; affectedKeys: readonly string[] }) => void) => configuration.onDidChange(({ keys }) => listener({ source: 2, affectedKeys: keys })),
  };
  StandaloneServices.initialize({ ...overrides, contextKeyService: new MonacoContextKeyService(settings) });
  // Installs the codicon and theme CSS for the whole window, not only
  // inside editors: the workbench uses the same icons.
  StandaloneServices.get(IStandaloneThemeService).registerEditorContainer(document.body);
}

export const keybindingService = (): KeybindingService => StandaloneServices.get(IKeybindingService);
export const contextKeyService = (): ContextKeyService => StandaloneServices.get(IContextKeyService);
export const commandService = (): CommandService => StandaloneServices.get(ICommandService);

/**
 * Monaco reads this setting from its own configuration. There it has no
 * default, not even "auto", so without this Monaco never reduces motion.
 */
export function reduceMonacoMotion(reduce: boolean): void {
  void StandaloneServices.get(IConfigurationService).updateValue("workbench.reduceMotion", reduce ? "on" : "off");
}

/** Whether Monaco's editors keep their text ready for a screen reader. Monaco reads this from its own configuration, too. */
export function optimizeMonacoForScreenReader(wanted: boolean): void {
  void StandaloneServices.get(IConfigurationService).updateValue("editor.accessibilitySupport", wanted ? "on" : "off");
}

/** Whether tokens from a language's program are coloured. Monaco reads this from its own configuration as well. */
export function setSemanticHighlighting(wanted: unknown): void {
  void StandaloneServices.get(IConfigurationService).updateValue("editor.semanticHighlighting.enabled", wanted);
}
