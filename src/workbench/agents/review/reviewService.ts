// What the user does with the changes of agents (SRS AP-4, AP-5), from the
// editor, the review page and the thread. What it means is in
// src/agent-host/review.ts.

import { computed, signal } from "@preact/signals";
import type { ChangedFile, FileStep } from "../../../agent-host/changes";
import { openChanges } from "../../../agent-host/changes";
import { countLines, type Left, type TurnResult } from "../../../agent-host/review";
import type { AgentSession } from "../../../agent-host/session";
import { plural, t } from "../../../base/l10n";
import type { Hunk } from "../../../base/lines";
import { basename } from "../../../base/paths";
import { presentText } from "../../../editor-core/workspaceEdit";
import { errorMessage } from "../../../platform/ipc";
import { editors, type CustomInput } from "../../editor/editors";
import { notifications } from "../../notifications/notifications";
import { agentHost, currentThread, groupForFiles } from "../agentsService";

/** A file with open changes, and the thread whose they are. */
export interface Reviewed {
  thread: AgentSession;
  file: ChangedFile;
}

/** Whose changes to show in a file: those of the thread the user works with, or else those of the thread used last. Follows signals. */
export function reviewFor(path: string): Reviewed | undefined {
  const shown = currentThread.value;
  const threads = agentHost().threads.value;
  for (const thread of shown ? [shown, ...threads] : threads) {
    const file = thread.transcript.changes.files.value.find((other) => other.path === path);
    if (file) return { thread, file };
  }
  return undefined;
}

// ---- Counting ----

export interface Counts {
  added: number;
  removed: number;
}

// Files and steps are never changed in place, so each is counted once.
const counted = new WeakMap<object, Counts>();

function countOnce(key: object, steps: readonly Pick<FileStep, "before" | "after">[]): Counts {
  let counts = counted.get(key);
  if (!counts) {
    counts = total(steps.map(countLines));
    counted.set(key, counts);
  }
  return counts;
}

export const total = (all: readonly Counts[]): Counts => all.reduce<Counts>((sum, { added, removed }) => ({ added: sum.added + added, removed: sum.removed + removed }), { added: 0, removed: 0 });
export const countFile = (file: ChangedFile): Counts => countOnce(file, file.opaque ? [] : [{ before: file.base, after: file.last }]);
export const countTurnFile = (file: { steps: readonly Pick<FileStep, "before" | "after">[] }): Counts => countOnce(file, file.steps);

// ---- Accepting and rejecting ----

function tellLeft(what: string, left: readonly Left[]): void {
  if (!left.length) return;
  const shown = left.slice(0, 5).map(({ path, reason }) => `${basename(path)}: ${reason}`);
  notifications.warn(`${what} ${plural(left.length, "1 file left as it is.", "{0} files left as they are.")} ${shown.join(" ")}${left.length > shown.length ? " …" : ""}`);
}

async function attempt(work: Promise<unknown>): Promise<void> {
  await work.catch((error: unknown) => void notifications.error(errorMessage(error)));
}

export const accept = (thread: AgentSession, path: string, hunk?: Hunk): Promise<void> => attempt(thread.review.accept(path, hunk));
export const acceptAll = (thread: AgentSession): Promise<void> => attempt(thread.review.acceptAll());

export function reject(thread: AgentSession, path: string, hunk?: Hunk): Promise<void> {
  return attempt(
    thread.review.reject(path, hunk).then((step) => {
      // One hunk is seen to go, and can be undone in the editor.
      if (step && !hunk) tellRejected(thread, [step]);
    }),
  );
}

export function rejectAll(thread: AgentSession): Promise<void> {
  return attempt(
    thread.review.rejectAll().then(({ steps, left }) => {
      if (steps.length) tellRejected(thread, steps);
      tellLeft(t("Not everything was rejected."), left);
    }),
  );
}

function tellRejected(thread: AgentSession, steps: readonly FileStep[]): void {
  notifications.info(steps.length === 1 ? t("Rejected the changes in {0}.", basename(steps[0].path)) : plural(steps.length, "Rejected the changes in 1 file.", "Rejected the changes in {0} files."), {
    actions: [{ label: t("Undo"), run: () => attempt(thread.review.restore(steps).then(({ left }) => tellLeft(t("Not everything was brought back."), left))) }],
  });
}

const tellTurn = (what: string, { left }: TurnResult) => tellLeft(what, left);
export const undoTurn = (thread: AgentSession, turn: string): Promise<void> => attempt(thread.review.undoTurn(turn).then((result) => tellTurn(t("The turn was not undone everywhere."), result)));
export const redoTurn = (thread: AgentSession, turn: string): Promise<void> => attempt(thread.review.redoTurn(turn).then((result) => tellTurn(t("The turn was not done again everywhere."), result)));

/** The last turn that changed something and is not undone, or the last one that is. */
export function lastTurn(thread: AgentSession, undone: boolean): string | undefined {
  return [...thread.transcript.changes.turns.peek()].findLast(([id, turn]) => turn.files.length && !!turn.undone === undone && !thread.isGone(id))?.[0];
}

// ---- Going to changes ----

/** The 1-based line of the file to go to for a change. Where lines were only taken out, it is the one above. */
export const lineOf = (hunk: Hunk): number => hunk.modifiedStart + (hunk.modifiedLength || !hunk.modifiedStart ? 1 : 0);

export const REVIEW_PAGE_ID = "twominal.editor.agentReview";
const asked = signal<AgentSession | undefined>(undefined);
/** The threads with changes to review, the one the user works with first. */
export const threadsWithChanges = computed(() => {
  const shown = currentThread.value;
  const threads = agentHost().threads.value.filter((thread) => thread.transcript.changes.files.value.length);
  return shown && threads.includes(shown) ? [shown, ...threads.filter((thread) => thread !== shown)] : threads;
});
/** The thread on the review page: the one asked for, as long as it is there. */
export const reviewedThread = computed(() => {
  const thread = asked.value;
  return thread && agentHost().threads.value.includes(thread) ? thread : threadsWithChanges.value[0];
});

/** What the keyboard is on in the review page: a file, or one of its changes. */
export const pageFocus = signal<{ thread: AgentSession; path: string; hunk?: Hunk } | undefined>(undefined);

/** Set by the contribution, which knows the page. */
let pageInput: () => CustomInput;
export function setReviewPage(input: () => CustomInput): void {
  pageInput = input;
}

/** Opens the page that lists every changed file, with the keyboard on `path` if it is given. */
export function openReview(thread: AgentSession, path?: string): void {
  asked.value = thread;
  revealed.value = path === undefined ? undefined : { path };
  editors.openInput(pageInput(), { preview: false });
}
/** The file to go to on the page when it opens. */
export const revealed = signal<{ path: string } | undefined>(undefined);

/** Opens a changed file at one of its changes. */
export async function openChange(thread: AgentSession, path: string, which: "first" | "last" | Hunk = "first", preserveFocus = false): Promise<void> {
  const file = thread.transcript.changes.file(path);
  const current = file && (await presentText(path).catch(() => null));
  // There is nothing to open where a file was deleted.
  if (!file || current === null || current === undefined) return openReview(thread, path);
  const { hunks } = openChanges(file, current);
  const hunk = which === "first" ? hunks[0] : which === "last" ? hunks.at(-1) : which;
  const line = hunk && lineOf(hunk);
  const group = groupForFiles();
  await editors
    .openFile(path, { preview: true, preserveFocus, ...(group ? { group } : {}), ...(line === undefined ? {} : { selection: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 } }) })
    .catch((error: unknown) => notifications.error(t("Cannot open {0}: {1}", basename(path), errorMessage(error))));
}

/** The changed file after `path`, or before it; the list goes round. */
export function neighbour(thread: AgentSession, path: string, step: 1 | -1): string | undefined {
  const paths = thread.transcript.changes.files.peek().map((file) => file.path);
  const others = paths.filter((other) => other !== path);
  if (!others.length) return undefined;
  const at = paths.indexOf(path);
  return at < 0 ? others[0] : paths[(at + step + paths.length) % paths.length];
}
