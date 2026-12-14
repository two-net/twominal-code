// Accepting and rejecting what an agent changed, and undoing a turn as a whole
// (SRS AP-4, AP-5). The agent's changes are in the files already: accepting
// only closes them, and rejecting writes the earlier text back.

import { t } from "../base/l10n";
import { applyHunk, hunksOf, merge3, revertHunk, type FileText, type Hunk } from "../base/lines";
import { presentText, setFileText } from "../editor-core/workspaceEdit";
import { errorMessage } from "../platform/ipc";
import { openChanges, type ChangeLog, type FileStep } from "./changes";
import type { KnownTexts } from "./recorder";

/** What could not be done, and why. */
export interface Left {
  path: string;
  reason: string;
}

export interface TurnResult {
  /** Files that were changed. */
  done: string[];
  left: Left[];
}

const sameHunk = (a: Hunk, b: Hunk) => a.modifiedStart === b.modifiedStart && a.removed.join("\n") === b.removed.join("\n") && a.added.join("\n") === b.added.join("\n");

export class Review {
  /** One after the other: each reads the file that the one before has written. */
  private work: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly changes: ChangeLog,
    private readonly known: KnownTexts,
    /** Resolves when all that the agent did so far is in `changes`. */
    private readonly settled: () => Promise<void>,
  ) {}

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.work.then(() => this.settled()).then(work);
    this.work = result.catch(() => undefined);
    return result;
  }

  /** Accepts a file's changes, or one of them. */
  accept(path: string, hunk?: Hunk): Promise<void> {
    return this.queue(async () => {
      const file = this.changes.file(path);
      if (!file) return;
      if (!hunk || file.opaque) return this.changes.accepted(path);
      const current = await presentText(path);
      const { base, hunks } = openChanges(file, current);
      const found = hunks.find((other) => sameHunk(other, hunk));
      if (found) this.changes.reviewed(path, applyHunk(base, current, found), current);
    });
  }

  /** Puts back what was there before a file's changes, or before one of them. Resolves to what that did, for `restore`. */
  reject(path: string, hunk?: Hunk): Promise<FileStep | undefined> {
    return this.queue(async () => {
      const file = this.changes.file(path);
      if (!file) return undefined;
      if (file.opaque) throw new Error(t("Its earlier content was not kept, because it is large or not text."));
      const current = await presentText(path);
      const { base, hunks } = openChanges(file, current);
      const found = hunk && hunks.find((other) => sameHunk(other, hunk));
      if (hunk && !found) return undefined;
      const next = found ? revertHunk(base, current, found) : base;
      await this.write(path, next, file.crlf);
      this.changes.reviewed(path, base, next);
      return { path, before: current, after: next, crlf: file.crlf };
    });
  }

  async acceptAll(): Promise<void> {
    for (const { path } of this.changes.files.peek()) await this.accept(path);
  }

  /** Takes back that changes were rejected: they are in the files again, and open. */
  restore(rejected: readonly FileStep[]): Promise<TurnResult> {
    return this.queue(async () => {
      const { steps, left } = await this.rewrite(rejected, (step, current) => {
        const merged = merge3(step.after, current, step.before);
        return merged.conflicts ? undefined : merged.text;
      });
      this.changes.reopened(steps);
      return { done: steps.map((step) => step.path), left };
    });
  }

  /** Files that cannot be put back stay open. */
  async rejectAll(): Promise<TurnResult & { steps: FileStep[] }> {
    const result: TurnResult & { steps: FileStep[] } = { done: [], left: [], steps: [] };
    for (const { path } of this.changes.files.peek()) {
      await this.reject(path).then(
        (step) => {
          result.done.push(path);
          if (step) result.steps.push(step);
        },
        (error: unknown) => result.left.push({ path, reason: errorMessage(error) }),
      );
    }
    return result;
  }

  /** The file is not what the agent left: maybe nothing is open any more. */
  look(path: string): Promise<void> {
    return this.queue(async () => {
      const file = this.changes.file(path);
      if (!file || file.opaque) return;
      const current = await presentText(path).catch(() => undefined);
      if (current !== undefined && !openChanges(file, current).hunks.length) this.changes.accepted(path);
    });
  }

  /**
   * Takes back everything a turn changed, also what was accepted. What was
   * changed since stays; a file where that is the same lines is left alone.
   */
  undoTurn(turn: string): Promise<TurnResult> {
    return this.queue(async () => {
      const files = this.changes.turns.peek().get(turn);
      if (!files || files.undone) return { done: [], left: [] };
      const { steps, left } = await this.rewrite(files.files, (file, current) => {
        let text = current;
        for (const { before, after } of [...file.steps].reverse()) {
          const merged = merge3(after, text, before);
          if (merged.conflicts) return undefined;
          text = merged.text;
        }
        return text;
      });
      if (steps.length || !left.length) this.changes.undone(turn, steps);
      return { done: steps.map((step) => step.path), left };
    });
  }

  /** Takes back that a turn was undone. */
  redoTurn(turn: string): Promise<TurnResult> {
    return this.queue(async () => {
      const undone = this.changes.turns.peek().get(turn)?.undone;
      if (!undone) return { done: [], left: [] };
      const { steps, left } = await this.rewrite(undone, (step, current) => {
        const merged = merge3(step.after, current, step.before);
        return merged.conflicts ? undefined : merged.text;
      });
      if (steps.length || !left.length) this.changes.redone(turn, steps);
      return { done: steps.map((step) => step.path), left };
    });
  }

  private async rewrite<T extends { path: string; crlf?: boolean; opaque?: boolean }>(files: readonly T[], next: (file: T, current: FileText) => FileText | undefined): Promise<{ steps: FileStep[]; left: Left[] }> {
    const steps: FileStep[] = [];
    const left: Left[] = [];
    for (const file of files) {
      const { path, crlf = false } = file;
      try {
        if (file.opaque) throw new Error(t("Its earlier content was not kept."));
        const before = await presentText(path);
        const after = next(file, before);
        if (after === undefined) throw new Error(t("The same lines were changed since."));
        if (after === before) continue;
        await this.write(path, after, crlf);
        steps.push({ path, before, after, crlf });
      } catch (error) {
        left.push({ path, reason: errorMessage(error) });
      }
    }
    return { steps, left };
  }

  private async write(path: string, text: FileText, crlf: boolean): Promise<void> {
    await setFileText(path, text, { crlf });
    // Not the agent's doing, if it is at work.
    this.known.note(path, text === null ? null : { text, crlf });
  }
}

/** Lines added and removed from one text to another. */
export function countLines({ before, after }: { before: FileText; after: FileText }): { added: number; removed: number } {
  const hunks = hunksOf(before, after);
  // What comes after the last line end of a whole file is no line.
  const end = (text: FileText, other: FileText) => (other === null && text?.endsWith("\n") ? 1 : 0);
  return {
    added: hunks.reduce((sum, hunk) => sum + hunk.added.length, 0) - end(after, before),
    removed: hunks.reduce((sum, hunk) => sum + hunk.removed.length, 0) - end(before, after),
  };
}
