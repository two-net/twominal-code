// The command palette (">") and quick access help ("?").

import { t } from "../../base/l10n";
import { commandLabel, executeCommand, registerCommand } from "../commands";
import { focusContext } from "../context";
import { keybindingLabel } from "../keybindings/defaults";
import { fuzzyMatch } from "../../base/filters";
import { monacoPaletteCommands, paletteCommands } from "../menus";
import { appState } from "../session/appState";
import {
  acceptQuickInput,
  contextBeforeQuickInput,
  currentQuickInput,
  hideQuickInput,
  quickAccessProviders,
  quickInput,
  registerQuickAccessProvider,
  setFocusContext,
  toggleItem,
  type QuickPickItem,
} from "./quickinput";

interface CommandItem extends QuickPickItem {
  commandId: string;
}

/** More commands for the palette, such as the focused editor's actions. */
export type CommandSource = () => { id: string; label: string }[];
const sources: CommandSource[] = [];

export function registerCommandSource(source: CommandSource): void {
  sources.push(source);
}

const RECENT_LIMIT = 50;
/** Most recent first; shared by every window and kept across launches. */
export function recentCommands(): string[] {
  const kept = appState.get("recentCommands");
  return Array.isArray(kept) ? kept.filter((id) => typeof id === "string").slice(0, RECENT_LIMIT) : [];
}

const rememberCommand = (id: string): void => appState.set("recentCommands", [id, ...recentCommands().filter((other) => other !== id)].slice(0, RECENT_LIMIT));

function allCommands(): { id: string; label: string }[] {
  const seen = new Set<string>();
  const result: { id: string; label: string }[] = [];
  for (const command of paletteCommands(contextBeforeQuickInput())) {
    seen.add(command.id);
    result.push({ id: command.id, label: commandLabel(command) });
  }
  for (const source of [() => monacoPaletteCommands(contextBeforeQuickInput()), ...sources]) {
    for (const command of source()) {
      if (!seen.has(command.id)) {
        seen.add(command.id);
        result.push({ id: command.id, label: command.label });
      }
    }
  }
  return result;
}

export function provideCommandItems(filter: string): CommandItem[] {
  const commands = allCommands();
  const recentRank = new Map(recentCommands().map((id, i) => [id, i]));
  const scored: { item: CommandItem; score: number; recent: number }[] = [];
  for (const command of commands) {
    const match = fuzzyMatch(filter, command.label);
    if (!match) continue;
    scored.push({
      item: {
        commandId: command.id,
        label: command.label,
        keybinding: keybindingLabel(command.id),
        highlights: { label: match.ranges },
      },
      score: match.score,
      recent: recentRank.get(command.id) ?? Number.MAX_SAFE_INTEGER,
    });
  }
  const filtered = filter.trim().length > 0;
  scored.sort((a, b) => {
    const aRecent = a.recent !== Number.MAX_SAFE_INTEGER;
    const bRecent = b.recent !== Number.MAX_SAFE_INTEGER;
    if (aRecent !== bRecent) return aRecent ? -1 : 1;
    if (aRecent && bRecent && !filtered) return a.recent - b.recent;
    if (filtered && a.score !== b.score) return b.score - a.score;
    return a.item.label.localeCompare(b.item.label);
  });
  const items = scored.map((s) => s.item);
  const firstOther = scored.findIndex((s) => s.recent === Number.MAX_SAFE_INTEGER);
  if (firstOther > 0) {
    items[0] = { ...items[0], separator: t("recently used") };
    items[firstOther] = { ...items[firstOther], separator: t("other commands") };
  }
  return items;
}

export function startCommandsQuickAccess(): void {
  setFocusContext(focusContext);
  registerQuickAccessProvider({
    prefix: ">",
    placeholder: t("Type the name of a command to run."),
    help: t("Show and Run Commands"),
    provide: (filter) => provideCommandItems(filter),
    accept: (item) => {
      const id = (item as CommandItem).commandId;
      rememberCommand(id);
      void executeCommand(id);
    },
  });

  registerQuickAccessProvider({
    prefix: "?",
    placeholder: t("Type '?' to get help on the actions you can take from here."),
    provide: () =>
      quickAccessProviders()
        .filter((p) => p.help)
        .sort((a, b) => a.prefix.localeCompare(b.prefix))
        .map((p) => ({ label: p.prefix || "…", description: p.help })),
    accept: (item) => quickInput.show(item.label === "…" ? "" : item.label),
  });

  registerCommand({
    id: "workbench.action.showCommands",
    title: t("Show All Commands"),
    run: () => quickInput.show(">"),
  });
  registerCommand({ id: "workbench.action.clearCommandHistory", title: t("Clear Command History"), run: () => appState.set("recentCommands", undefined) });
  registerCommand({ id: "workbench.action.closeQuickOpen", title: t("Close Quick Open"), f1: false, run: () => hideQuickInput() });
  // For key bindings, and for extensions that steer their own lists. In the palette they would run what only the user may.
  registerCommand({ id: "workbench.action.acceptSelectedQuickOpenItem", title: t("Accept Selected Quick Open Item"), f1: false, userOnly: () => !currentQuickInput.peek()?.ofExtension, run: () => acceptQuickInput() });
  registerCommand({ id: "workbench.action.quickOpenSelectNext", title: t("Select Next in Quick Open"), f1: false, run: () => quickInput.navigate(1) });
  registerCommand({ id: "workbench.action.quickOpenSelectPrevious", title: t("Select Previous in Quick Open"), f1: false, run: () => quickInput.navigate(-1) });
  registerCommand({ id: "workbench.action.quickPickManyToggle", title: t("Toggle Selection in Quick Pick"), f1: false, run: () => toggleItem() });
}
