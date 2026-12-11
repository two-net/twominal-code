// The command palette (">") and quick access help ("?").

import { commandLabel, executeCommand, paletteCommands, registerCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { fuzzyMatch } from "../../base/filters";
import {
  quickAccessProviders,
  quickInput,
  registerQuickAccessProvider,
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

/** Most recent first. Kept for the session; saved with the window state. */
export const recentCommands: string[] = [];
const RECENT_LIMIT = 50;

function rememberCommand(id: string): void {
  const index = recentCommands.indexOf(id);
  if (index >= 0) recentCommands.splice(index, 1);
  recentCommands.unshift(id);
  recentCommands.length = Math.min(recentCommands.length, RECENT_LIMIT);
}

function allCommands(): { id: string; label: string }[] {
  const seen = new Set<string>();
  const result: { id: string; label: string }[] = [];
  for (const command of paletteCommands()) {
    seen.add(command.id);
    result.push({ id: command.id, label: commandLabel(command) });
  }
  for (const source of sources) {
    for (const command of source()) {
      if (!seen.has(command.id)) {
        seen.add(command.id);
        result.push(command);
      }
    }
  }
  return result;
}

export function provideCommandItems(filter: string): CommandItem[] {
  const commands = allCommands();
  const recentRank = new Map(recentCommands.map((id, i) => [id, i]));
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
    items[0] = { ...items[0], separator: "recently used" };
    items[firstOther] = { ...items[firstOther], separator: "other commands" };
  }
  return items;
}

export function startCommandsQuickAccess(): void {
  registerQuickAccessProvider({
    prefix: ">",
    placeholder: "Type the name of a command to run.",
    help: "Show and Run Commands",
    provide: (filter) => provideCommandItems(filter),
    accept: (item) => {
      const id = (item as CommandItem).commandId;
      rememberCommand(id);
      void executeCommand(id);
    },
  });

  registerQuickAccessProvider({
    prefix: "?",
    placeholder: "Type '?' to get help on the actions you can take from here.",
    provide: () =>
      quickAccessProviders()
        .filter((p) => p.help)
        .sort((a, b) => a.prefix.localeCompare(b.prefix))
        .map((p) => ({ label: p.prefix || "…", description: p.help })),
    accept: (item) => quickInput.show(item.label === "…" ? "" : item.label),
  });

  registerCommand({
    id: "workbench.action.showCommands",
    title: "Show All Commands",
    run: () => quickInput.show(">"),
  });
}
