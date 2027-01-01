// Pickers of open editors: "edt " lists every editor by group and tab
// order, "edt mru " by most recent use, "edt active " the active group's
// by most recent use (⌃Tab, which accepts when Ctrl is released).

import { fuzzyMatch } from "../../base/filters";
import { t } from "../../base/l10n";
import { dirname } from "../../base/paths";
import { registerCommand } from "../commands";
import { editors, inputName, inputPath, isComparison, isDirty, type EditorEntry, type EditorGroup } from "../editor/editors";
import { relativeLabel } from "../workspace";
import { currentQuickInput, quickInput, registerQuickAccessProvider, type QuickPickItem } from "./quickinput";

interface EditorItem extends QuickPickItem {
  group: EditorGroup;
  entry: EditorEntry;
}

const ALL = "edt ";
const MRU = "edt mru ";
const ACTIVE = "edt active ";

function toItem(group: EditorGroup, entry: EditorEntry, withGroup: boolean): EditorItem {
  const path = inputPath(entry.input);
  const dirty = isDirty(entry.input);
  const index = editors.groups.value.indexOf(group) + 1;
  const where = path && !isComparison(entry.input) ? relativeLabel(dirname(path)) : undefined;
  return {
    label: `${dirty ? "● " : ""}${inputName(entry.input)}`,
    description: [withGroup ? t("Group {0}", index) : undefined, where].filter(Boolean).join(" • ") || undefined,
    icon: isComparison(entry.input) ? "diff" : entry.input.kind === "custom" ? entry.input.icon : { path: path ?? inputName(entry.input) },
    group,
    entry,
  };
}

function list(mode: "all" | "mru" | "active"): EditorItem[] {
  const groups = editors.groups.value;
  const multiple = groups.length > 1;
  if (mode === "active") {
    const group = editors.activeGroup.value;
    return orderedMru(group).map((e) => toItem(group, e, false));
  }
  if (mode === "mru") {
    // The active group first, then the others.
    const ordered = [editors.activeGroup.value, ...groups.filter((g) => g !== editors.activeGroup.value)];
    return ordered.flatMap((g) => orderedMru(g).map((e) => toItem(g, e, multiple)));
  }
  return groups.flatMap((g) => g.editors.value.map((e) => toItem(g, e, multiple)));
}

/** A group's editors, most recently active first; never-active ones last, in tab order. */
function orderedMru(group: EditorGroup): EditorEntry[] {
  const tabs = group.editors.value;
  const seen = group.mru.filter((e) => tabs.includes(e));
  return [...seen, ...tabs.filter((e) => !seen.includes(e))];
}

function filter(items: EditorItem[], value: string): QuickPickItem[] {
  const query = value.trim();
  if (!query) return items;
  const result: { item: EditorItem; score: number }[] = [];
  for (const item of items) {
    const match = fuzzyMatch(query, inputName(item.entry.input));
    if (!match) continue;
    const offset = item.label.length - inputName(item.entry.input).length;
    result.push({ item: { ...item, highlights: { label: match.ranges.map(([s, e]) => [s + offset, e + offset]) } }, score: match.score });
  }
  return result.sort((a, b) => b.score - a.score).map((r) => r.item);
}

function accept(item: QuickPickItem, sideways: boolean): void {
  const { group, entry } = item as EditorItem;
  if (!group || !entry) return;
  if (sideways) {
    const target = editors.neighbourOf(group, "right") ?? editors.splitGroup(group, "right", false);
    editors.openInput(entry.input, { group: target, preview: false });
    return;
  }
  editors.openInput(entry.input, { group, preview: entry.preview });
}

function isOpen(prefix: string): boolean {
  const session = currentQuickInput.value;
  return !!session && session.kind === "pick" && session.value.value.startsWith(prefix);
}

export function startEditorsQuickAccess(): void {
  const register = (prefix: string, mode: "all" | "mru" | "active", help: string) =>
    registerQuickAccessProvider({
      prefix,
      placeholder: t("Search open editors by name"),
      help,
      provide: (value) => filter(list(mode), value),
      accept: (item, { sideways }) => accept(item, sideways),
    });
  register(ALL, "all", t("Show All Opened Editors By Appearance"));
  register(MRU, "mru", t("Show All Opened Editors By Most Recently Used"));
  register(ACTIVE, "active", t("Show Editors in Active Group By Most Recently Used"));

  registerCommand({ id: "workbench.action.showAllEditors", title: t("Show All Editors By Appearance"), category: t("View"), run: () => quickInput.show(ALL) });
  registerCommand({
    id: "workbench.action.showAllEditorsByMostRecentlyUsed",
    title: t("Show All Editors By Most Recently Used"),
    category: t("View"),
    run: () => quickInput.show(MRU),
  });
  registerCommand({
    id: "workbench.action.showEditorsInActiveGroup",
    title: t("Show Editors in Active Group By Most Recently Used"),
    category: t("View"),
    run: () => quickInput.show(ACTIVE),
  });
  const cycle = (step: 1 | -1) => () => {
    if (isOpen(ACTIVE)) quickInput.navigate(step);
    else quickInput.show(ACTIVE, { activeIndex: step > 0 ? 1 : -1, quickNavigate: true });
  };
  registerCommand({
    id: "workbench.action.quickOpenPreviousRecentlyUsedEditorInGroup",
    title: t("Quick Open Previous Recently Used Editor in Group"),
    category: t("View"),
    run: cycle(1),
  });
  registerCommand({
    id: "workbench.action.quickOpenLeastRecentlyUsedEditorInGroup",
    title: t("Quick Open Least Recently Used Editor in Group"),
    category: t("View"),
    run: cycle(-1),
  });
}
