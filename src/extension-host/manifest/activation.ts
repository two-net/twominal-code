// The events that start extensions (SRS EXT-7).

import type { ExtensionManifest } from "./manifest";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value : [value]).filter(isObject);
const named = (value: unknown, key: string, event: string) => list(value).flatMap((item) => (typeof item[key] === "string" ? [`${event}:${item[key]}`] : []));

/** The events that start an extension. What it declares starts it without its saying so. */
export function activationEvents(manifest: ExtensionManifest): Set<string> {
  const { contributes } = manifest;
  const views = isObject(contributes.views) ? Object.values(contributes.views).flat() : [];
  const terminals = isObject(contributes.terminal) ? contributes.terminal.profiles : undefined;
  return new Set([
    ...manifest.activationEvents,
    ...named(contributes.commands, "command", "onCommand"),
    ...named(contributes.languages, "id", "onLanguage"),
    ...named(views, "id", "onView"),
    ...named(contributes.customEditors, "viewType", "onCustomEditor"),
    ...named(contributes.notebooks, "type", "onNotebook"),
    ...named(contributes.authentication, "id", "onAuthenticationRequest"),
    ...named(contributes.taskDefinitions, "type", "onTaskType"),
    ...named(contributes.debuggers, "type", "onDebugResolve"),
    ...named(terminals, "id", "onTerminalProfile"),
    ...named(contributes.chatParticipants, "id", "onChatParticipant"),
    ...named(contributes.languageModelTools, "name", "onLanguageModelTool"),
    ...named(contributes.languageModelChatProviders, "vendor", "onLanguageModelChatProvider"),
    ...named(contributes.mcpServerDefinitionProviders, "id", "onMcpCollection"),
    ...named(contributes.walkthroughs, "id", "onWalkthrough"),
  ]);
}
