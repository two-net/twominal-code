// Vim's steps of undo. Monaco ends a step at every word typed, Vim only when
// a command ends, and all of one Insert mode is one command. So the version
// of the text is noted at the end of each command, and undoing goes back
// through Monaco's steps to the version noted before.
//
// `getAlternativeVersionId()` grows with every edit and returns to what it
// was when the edit is undone, so along one history it only grows.

import type { monaco } from "../monaco";

const stacks = new WeakMap<monaco.editor.ITextModel, UndoSteps>();

export class UndoSteps {
  /** Versions at which a command ended, smallest first. */
  private steps: number[];
  private version: number;

  private constructor(private readonly model: monaco.editor.ITextModel) {
    this.version = model.getAlternativeVersionId();
    this.steps = [this.version];
    model.onDidChangeContent((e) => {
      // A new edit ends the history there was to redo.
      if (!e.isUndoing && !e.isRedoing) this.steps = this.steps.filter((s) => s <= this.version);
      this.version = model.getAlternativeVersionId();
    });
  }

  static of(model: monaco.editor.ITextModel): UndoSteps {
    let steps = stacks.get(model);
    if (!steps) stacks.set(model, (steps = new UndoSteps(model)));
    return steps;
  }

  /** A command has ended here. */
  mark(): void {
    // Or Monaco would add the next edit to this step.
    this.model.pushStackElement();
    const last = this.steps.findLastIndex((s) => s <= this.version);
    if (this.steps[last] !== this.version) this.steps.splice(last + 1, 0, this.version);
  }

  undo(): void {
    const target = this.steps.findLast((s) => s < this.version) ?? 0;
    this.go(() => this.model.undo(), () => this.version <= target || !this.model.canUndo());
  }

  redo(): void {
    const target = this.steps.find((s) => s > this.version) ?? Infinity;
    this.go(() => this.model.redo(), () => this.version >= target || !this.model.canRedo());
  }

  private go(step: () => void | Promise<void>, done: () => boolean): void {
    while (!done()) {
      const before = this.version;
      // An edit of several files asks first, and answers later: one step is all that can be done now.
      void step();
      if (this.version === before) return;
    }
  }
}
