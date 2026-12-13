// What the menus of a tab and a tab bar give their commands, as in VS Code:
// the address of what the editor shows, and the editor's place.

import { editors, type EditorEntry, type EditorGroup } from "./editors";

export interface EditorPlace {
  /** The group's index among all groups. */
  groupId: number;
  editorIndex?: number;
}

const isPlace = (arg: unknown): arg is EditorPlace => !!arg && typeof arg === "object" && typeof (arg as EditorPlace).groupId === "number";

/** The editor that a menu means, else the active one. */
export function editorOf(args: readonly unknown[]): { group: EditorGroup; entry: EditorEntry | undefined } {
  const place = args.find(isPlace);
  const group = (place && editors.groups.peek()[place.groupId]) ?? editors.activeGroup.peek();
  return { group, entry: place?.editorIndex === undefined ? group.active.peek() : group.editors.peek()[place.editorIndex] };
}

/** For what is always done with the active editor: the one that the menu means becomes it. */
export function activateGiven(args: readonly unknown[]): void {
  if (!args.some(isPlace)) return;
  const { group, entry } = editorOf(args);
  if (entry) editors.openInput(entry.input, { group, preview: entry.preview });
}
