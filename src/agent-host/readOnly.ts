// What an agent may do that is only asked something: read in the workspace.
// For inline assist and for extensions that ask an agent as a language model.

import { currentText } from "../editor-core/workspaceEdit";
import { resolveTargets, type Boundary, type Operation } from "./operations";

/** A file outside the workspace that may be read all the same. */
export type Also = (path: string) => Promise<boolean>;
const none: Also = async () => false;

/** It may not be read from here. */
export class NotInsideError extends Error {}

/** Whether reading in the workspace is all that it is. */
export async function onlyReads({ kind, command, targets }: Operation, also = none): Promise<boolean> {
  if (!["read", "search", "think"].includes(kind) || command !== undefined) return false;
  for (const target of targets) if (target.outside && !(await also(target.file))) return false;
  return true;
}

/** The text of a file, or some of its lines, as the editor has it. */
export async function readInside({ path, line, limit }: { path: string; line?: number; limit?: number }, boundary: Boundary, also = none): Promise<{ file: string; text: string }> {
  const [target] = await resolveTargets([path], boundary);
  if (!target) throw new Error("The path is empty.");
  if (target.outside && !(await also(path))) throw new NotInsideError("Only files of the workspace can be read from here.");
  const text = await currentText(target.file);
  if (line === undefined && limit === undefined) return { file: target.file, text };
  const start = Math.max(1, line ?? 1) - 1;
  return { file: target.file, text: text.split("\n").slice(start, limit === undefined ? undefined : start + limit).join("\n") };
}
