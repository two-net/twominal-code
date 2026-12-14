// What extensions change in the environment of terminals (SRS EXT-6), such as
// the virtual environment that a language's tools are in. The changes are kept
// for the workspace, as terminals are opened before the extensions run.

import { signal } from "@preact/signals";
import { t } from "../../base/l10n";
import { isEqualOrParent } from "../../base/paths";
import { os } from "../../base/os";
import type { EnvironmentChange } from "../../platform/ipc";

/** One change of one variable. */
export interface Mutator extends EnvironmentChange {
  /** Before the program starts. */
  atStart: boolean;
  /** Once the user's files have run, if the shell runs our script. */
  inShell: boolean;
  /** Only in terminals in this folder. */
  folder?: string;
}

/** The changes of one extension. */
export interface EnvironmentChanges {
  /** What they are for, as Markdown. */
  description?: string;
  mutators: Mutator[];
}

/** By the extensions' ids, in the order they came. */
export const environmentChanges = signal<ReadonlyMap<string, EnvironmentChanges>>(new Map());

export function setEnvironmentChanges(extension: string, changes: EnvironmentChanges | undefined): void {
  const next = new Map(environmentChanges.peek());
  if (changes?.mutators.length) next.set(extension, changes);
  else next.delete(extension);
  environmentChanges.value = next;
}

const escape = (value: string) => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
const SIGNS = { replace: "=", append: "+", prepend: "^" };
const isName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/** For a terminal that starts in `cwd`: the changes of its environment, and those that our script makes, as it reads them. */
export function changesFor(cwd: string | undefined, all: Iterable<EnvironmentChanges> = environmentChanges.peek().values()): { changes: EnvironmentChange[]; script: string } {
  const mutators = [...all].flatMap((one) => one.mutators).filter(({ folder }) => folder === undefined || (cwd !== undefined && isEqualOrParent(cwd, folder)));
  const lines = mutators.flatMap(({ name, kind, value, atStart, inShell }) => {
    if (!isName(name)) return [];
    if (inShell) return [`${SIGNS[kind]} ${name} ${escape(value)}`];
    // The system's files for login shells put other folders first again.
    return atStart && kind === "prepend" && name === "PATH" && os() === "macos" ? [t("~ PATH {0}", escape(value))] : [];
  });
  return { changes: mutators.filter(({ atStart }) => atStart).map(({ name, kind, value }) => ({ name, kind, value })), script: lines.join("\n") };
}
