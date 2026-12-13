// Terminals in the editor area (SRS WB-8): a tab with a terminal in it. The
// terminal is the same one wherever it is, so it can go from the panel to an
// editor and back while its program runs.

import { untracked } from "@preact/signals";
import { editors, type CustomInput, type EditorEntry, type EditorGroup } from "../editor/editors";
import type { ItemIcon } from "../ui/FileIcon";
import type { TerminalInstance } from "./terminalInstance";
import { createTerminal, focusWhenShown, mayKill, placeOf, putElsewhere, removeTerminal, setActiveTerminal, type CreateOptions } from "./terminalService";
import { iconOf, TerminalPane } from "./TerminalView";

export class TerminalEditor implements CustomInput {
  readonly kind = "custom";
  readonly type = "terminalEditor";
  /** A program cannot be in two tabs. */
  readonly single = true;
  readonly id: string;
  /** The terminal has gone somewhere else, or has ended. */
  private left = false;

  constructor(readonly instance: TerminalInstance) {
    this.id = `terminal:${instance.id}`;
  }

  get title(): string {
    return this.instance.title.value;
  }
  get icon(): ItemIcon {
    return iconOf(this.instance);
  }
  render() {
    return <TerminalPane key={this.instance.id} instance={this.instance} size={1} active />;
  }
  focus(): void {
    setActiveTerminal(this.instance);
    focusWhenShown(this.instance);
  }
  mayClose(): Promise<boolean> {
    return this.left ? Promise.resolve(true) : mayKill(this.instance, "editor");
  }
  dispose(): void {
    if (this.left) return;
    this.left = true;
    removeTerminal(this.instance);
  }

  /** The tab closes, and the terminal stays. */
  leave(): void {
    if (this.left) return;
    this.left = true;
    const place = this.place();
    if (place) void editors.close(place.group, [place.entry], async () => true);
  }
  reveal(preserveFocus: boolean): void {
    const place = this.place();
    if (place) editors.openInput(this, { group: place.group, preserveFocus, preview: false });
    setActiveTerminal(this.instance);
  }
  private place(): { group: EditorGroup; entry: EditorEntry } | undefined {
    for (const group of editors.groups.peek()) {
      const entry = untracked(() => group.editors.value.find((one) => one.input === this));
      if (entry) return { group, entry };
    }
    return undefined;
  }
}

/** Puts a terminal into a tab of a group; of the active one if none. */
export function putIntoEditor(instance: TerminalInstance, { group, preserveFocus }: { group?: EditorGroup; preserveFocus?: boolean } = {}): void {
  const editor = new TerminalEditor(instance);
  putElsewhere(instance, { visible: true, reveal: (preserve) => editor.reveal(preserve), leave: () => editor.leave() });
  editors.openInput(editor, { group, preserveFocus, preview: false });
  setActiveTerminal(instance);
}

/** Starts a terminal in a tab. */
export const createTerminalEditor = (options: CreateOptions & { group?: EditorGroup; preserveFocus?: boolean } = {}): Promise<TerminalInstance> =>
  createTerminal({ ...options, place: (instance) => putIntoEditor(instance, options) });

export const isInEditor = (instance: TerminalInstance): boolean => !!placeOf(instance)?.visible;
