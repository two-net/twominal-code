// What an agent changed in files, and what the user made of it (SRS AP-4,
// AP-5). It is part of the transcript, so that changes can still be reviewed
// and turns undone after a restart. `recorder.ts` finds the changes, and
// `review.ts` writes to files when the user rejects or undoes some.
//
// Of a file under review two texts are kept: `base`, which is what it would be
// had the agent done nothing that is still open, and `last`, what it was after
// the agent last wrote it. What the user does to the file meanwhile is carried
// into `base`, so that only the agent's lines are open.

import { signal, type ReadonlySignal } from "@preact/signals";
import { t } from "../base/l10n";
import { hunksOf, linesOf, merge3, type FileText, type Hunk } from "../base/lines";

/** A file whose changes are not all accepted or rejected. */
export interface ChangedFile {
  readonly path: string;
  readonly base: FileText;
  readonly last: FileText;
  /** The file had "\r\n" line ends, for when it has to be made again. */
  readonly crlf: boolean;
  /** Its texts are not known, because it is large or binary: it can only be accepted. */
  readonly opaque: boolean;
}

/** One step of a file from one text to another. */
export interface Step {
  readonly before: FileText;
  readonly after: FileText;
}

export interface FileStep extends Step {
  readonly path: string;
  readonly crlf?: boolean;
  readonly opaque?: boolean;
}

export interface TurnFile {
  readonly path: string;
  /** More than one if someone else changed the file in between. */
  readonly steps: readonly Step[];
  readonly crlf: boolean;
  readonly opaque: boolean;
}

/** What one turn changed. */
export interface TurnChanges {
  readonly files: readonly TurnFile[];
  /** Set while the turn is undone: what undoing it did. */
  readonly undone?: readonly FileStep[];
}

// ---- As kept ----

/** A text by how it differs from one that is known, with a check of the result. */
interface Edited {
  edits: [start: number, removed: number, added: string[]][];
  sum: number;
}
type Kept = FileText | Edited;

interface KeptStep {
  path: string;
  /** Not there if it is the text that is known of the file. */
  before?: Kept;
  /** By how it differs from `before`. */
  after: Kept;
  crlf?: true;
  opaque?: true;
}

/** Lines of the transcript. A turn goes by the id of the message that began it. */
export type ChangeRecord =
  | { change: { turn: string; files: KeptStep[] } }
  /** Without texts, nothing of the file is open any more. */
  | { reviewed: { path: string; base?: Kept; last?: Kept } }
  /** The user took back that they rejected these. */
  | { reopened: { files: KeptStep[] } }
  | { undone: { turn: string; files: KeptStep[] } }
  | { redone: { turn: string; files: KeptStep[] } };

/** FNV-1a. It finds a log with a line missing, not somebody who forges one. */
function sumOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

function encode(text: FileText, known: FileText | undefined): Kept {
  if (text === null || known === null || known === undefined) return text;
  const edits = hunksOf(known, text).map((hunk): Edited["edits"][number] => [hunk.originalStart, hunk.originalLength, hunk.added]);
  const size = edits.reduce((sum, [, , added]) => sum + 20 + added.reduce((length, line) => length + line.length + 3, 0), 40);
  return size < text.length ? { edits, sum: sumOf(text) } : text;
}

function decode(kept: Kept, known: FileText | undefined): FileText {
  if (kept === null || typeof kept === "string") return kept;
  const lines = linesOf(known ?? null);
  for (const [start, removed, added] of [...kept.edits].reverse()) lines.splice(start, removed, ...added);
  const text = lines.join("\n");
  // A text put together wrongly must never get into the user's file.
  if (sumOf(text) !== kept.sum) throw new Error(t("The text before is missing."));
  return text;
}

// ---- The log ----

/** What of a file is open, given what it is now. */
export function openChanges(file: ChangedFile, current: FileText): { base: FileText; hunks: Hunk[] } {
  if (file.opaque) return { base: current, hunks: [] };
  const base = merge3(file.last, file.base, current).text;
  return { base, hunks: hunksOf(base, current) };
}

export class ChangeLog {
  private readonly fileList = signal<readonly ChangedFile[]>([]);
  private readonly turnMap = signal<ReadonlyMap<string, TurnChanges>>(new Map());
  /** The text each file had when the log last spoke of it; what is kept builds on it. */
  private readonly texts = new Map<string, FileText>();

  /** `keep` writes a record down and gives it to `apply`. */
  constructor(private readonly keep: (record: ChangeRecord) => void) {}

  /** The files with open changes, in the order in which they came. */
  get files(): ReadonlySignal<readonly ChangedFile[]> {
    return this.fileList;
  }

  /** By the id of the message that began the turn. */
  get turns(): ReadonlySignal<ReadonlyMap<string, TurnChanges>> {
    return this.turnMap;
  }

  file(path: string): ChangedFile | undefined {
    return this.fileList.peek().find((file) => file.path === path);
  }

  /** The agent did this. */
  record(turn: string, steps: readonly FileStep[]): void {
    const files = this.encodeSteps(steps);
    if (files.length) this.keep({ change: { turn, files } });
  }

  /** The user's decision: what is left open is what is between these two. */
  reviewed(path: string, base: FileText, last: FileText): void {
    const file = this.file(path);
    if (!file) return;
    if (base === last || file.opaque) this.keep({ reviewed: { path } });
    else this.keep({ reviewed: { path, base: encode(base, file.base), last: encode(last, this.texts.get(path)) } });
  }

  accepted(path: string): void {
    if (this.file(path)) this.keep({ reviewed: { path } });
  }

  reopened(steps: readonly FileStep[]): void {
    this.keep({ reopened: { files: this.encodeSteps(steps) } });
  }

  undone(turn: string, steps: readonly FileStep[]): void {
    this.keep({ undone: { turn, files: this.encodeSteps(steps) } });
  }

  redone(turn: string, steps: readonly FileStep[]): void {
    this.keep({ redone: { turn, files: this.encodeSteps(steps) } });
  }

  private encodeSteps(steps: readonly FileStep[]): KeptStep[] {
    return steps
      .filter((step) => step.opaque || step.before !== step.after)
      .map((step) => {
        const marks = { ...(step.crlf ? { crlf: true as const } : {}), ...(step.opaque ? { opaque: true as const } : {}) };
        if (step.opaque) return { path: step.path, after: null, ...marks };
        const known = this.texts.get(step.path);
        const same = this.texts.has(step.path) && known === step.before;
        return { path: step.path, ...(same ? {} : { before: encode(step.before, known) }), after: encode(step.after, step.before), ...marks };
      });
  }

  private decodeStep(kept: KeptStep): FileStep {
    const { path, crlf = false, opaque = false } = kept;
    if (!opaque) {
      try {
        const known = this.texts.get(path);
        if (kept.before === undefined && known === undefined) throw new Error(t("The text before is missing."));
        const before = kept.before === undefined ? known! : decode(kept.before, known);
        const after = decode(kept.after, before);
        this.texts.set(path, after);
        return { path, before, after, crlf, opaque };
      } catch {
        // Part of the log is lost. That the file changed is still known.
      }
    }
    this.texts.delete(path);
    return { path, before: null, after: null, crlf, opaque: true };
  }

  /** Also for records that are read back. */
  apply(record: ChangeRecord): void {
    if ("reviewed" in record) {
      const { path, base, last } = record.reviewed;
      const file = this.file(path);
      if (!file) return;
      if (base === undefined || last === undefined) return this.set(path, undefined);
      try {
        const next = { ...file, base: decode(base, file.base), last: decode(last, this.texts.get(path)) };
        this.texts.set(path, next.last);
        this.set(path, next);
      } catch {
        this.texts.delete(path);
        this.set(path, { ...file, opaque: true });
      }
      return;
    }
    if ("reopened" in record) return this.track(record.reopened.files.map((kept) => this.decodeStep(kept)));
    if ("undone" in record) {
      const { turn, files } = record.undone;
      const steps = files.map((kept) => this.decodeStep(kept));
      for (const step of steps) this.rebase(step);
      this.setTurn(turn, { files: this.turnMap.peek().get(turn)?.files ?? [], undone: steps });
      return;
    }
    const { turn, files } = "change" in record ? record.change : record.redone;
    const steps = files.map((kept) => this.decodeStep(kept));
    this.track(steps);
    const before = this.turnMap.peek().get(turn)?.files ?? [];
    this.setTurn(turn, { files: "change" in record ? joined(before, steps) : before });
  }

  /** The agent's change comes on top of what is open. */
  private track(steps: readonly FileStep[]): void {
    const files = new Map(this.fileList.peek().map((file) => [file.path, file]));
    for (const step of steps) {
      const { path } = step;
      const file = files.get(path);
      const opaque = (step.opaque ?? false) || (file?.opaque ?? false);
      const base = file && !opaque ? merge3(file.last, file.base, step.before).text : step.before;
      // It may have put back what was there.
      if (!opaque && base === step.after) files.delete(path);
      else files.set(path, { path, base, last: step.after, crlf: file?.crlf || (step.crlf ?? false), opaque });
    }
    this.fileList.value = [...files.values()];
  }

  /** The file was given another text, not by the agent. */
  private rebase(step: FileStep): void {
    const file = this.file(step.path);
    if (!file || file.opaque || step.opaque) return;
    const { base, hunks } = openChanges(file, step.after);
    this.set(step.path, hunks.length ? { ...file, base, last: step.after } : undefined);
  }

  private set(path: string, file: ChangedFile | undefined): void {
    this.fileList.value = this.fileList.peek().flatMap((f) => (f.path !== path ? [f] : file ? [file] : []));
  }

  private setTurn(turn: string, changes: TurnChanges): void {
    this.turnMap.value = new Map(this.turnMap.peek()).set(turn, changes);
  }
}

/** Steps that follow each other are one. */
function joined(files: readonly TurnFile[], steps: readonly FileStep[]): TurnFile[] {
  const all = new Map(files.map((file) => [file.path, file]));
  for (const { path, before, after, crlf = false, opaque = false } of steps) {
    const file = all.get(path);
    const last = file?.steps.at(-1);
    const rest = !file || !last ? [] : last.after === before ? file.steps.slice(0, -1) : file.steps;
    const step = last && last.after === before ? { before: last.before, after } : { before, after };
    all.set(path, { path, steps: step.before === step.after ? rest : [...rest, step], crlf: file?.crlf || crlf, opaque: file?.opaque || opaque });
  }
  return [...all.values()].filter((file) => file.opaque || file.steps.length);
}
