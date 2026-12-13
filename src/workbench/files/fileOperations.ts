// Creating, renaming, copying and deleting files for the user or an edit.
// Who takes part hears of it before and after: a language extension changes
// the imports of a file that is moved (SRS EXT-6). Open editors follow.

import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import type { Disposable } from "../../base/event";
import { dirname, isEqualOrParent, join, relative } from "../../base/paths";
import { copy, deletePath, errorMessage, mkdir, rename, writeFile } from "../../platform/ipc";
import { editors, inputPath } from "../editor/editors";
import { mainLog } from "../output/output";

export type FileOperation = "create" | "delete" | "rename";
/** A file before and after: one that is made has no `from`, one that is deleted no `to`. */
export interface OperatedFile {
  from?: monaco.Uri;
  to?: monaco.Uri;
}

export interface FileOperationParticipant {
  /** Changes what has to change with it. The operation waits. */
  before(operation: FileOperation, files: OperatedFile[]): Promise<void>;
  after(operation: FileOperation, files: OperatedFile[]): void;
}

const participants = new Set<FileOperationParticipant>();
export function registerFileOperationParticipant(participant: FileOperationParticipant): Disposable {
  participants.add(participant);
  return { dispose: () => void participants.delete(participant) };
}

async function operate(operation: FileOperation, files: OperatedFile[], work: () => Promise<void>): Promise<void> {
  for (const participant of participants) {
    // What cannot take part does not keep the user from their files.
    await participant.before(operation, files).catch((error: unknown) => mainLog.warn(`Before files were ${operation}d: ${errorMessage(error)}`));
  }
  await work();
  for (const participant of participants) participant.after(operation, files);
}

const at = (path: string) => monaco.Uri.file(path);

export function createFile(path: string, contents = new Uint8Array(), options: { overwrite?: boolean } = {}): Promise<void> {
  return operate("create", [{ to: at(path) }], async () => {
    await writeFile(path, contents, { mkdirp: true, noOverwrite: !options.overwrite });
    // Open already, it has another text now.
    await textFiles.get(path)?.diskChanged("changed");
  });
}

export const createFolder = (path: string): Promise<void> => operate("create", [{ to: at(path) }], () => mkdir(path, true));

/** Renames or moves, making folders on the way. Open editors go along, with their unsaved changes. */
export function moveFile(from: string, to: string, overwrite = false): Promise<void> {
  return operate("rename", [{ from: at(from), to: at(to) }], async () => {
    if (dirname(to) !== dirname(from)) await mkdir(dirname(to), true);
    await rename(from, to, overwrite);
    for (const [old, moved] of await textFiles.moved(from, to)) editors.replaceFile(old, moved);
    await editors.follow((input) => {
      const path = inputPath(input);
      const inside = path !== undefined && isEqualOrParent(path, from) ? relative(from, path) : undefined;
      return inside === undefined ? undefined : at(inside ? join(to, inside) : to);
    }, false);
  });
}

export const copyFile = (from: string, to: string, overwrite = false): Promise<void> => operate("create", [{ to: at(to) }], () => copy(from, to, overwrite));

/** Deletes what it can, and gives those that it could not. */
export async function deleteFiles(paths: readonly string[], trash: boolean): Promise<{ path: string; error: unknown }[]> {
  const failures: { path: string; error: unknown }[] = [];
  await operate(
    "delete",
    paths.map((path) => ({ from: at(path) })),
    async () => {
      for (const path of paths) await deletePath(path, trash).catch((error: unknown) => failures.push({ path, error }));
    },
  );
  const gone = paths.filter((path) => !failures.some((failure) => failure.path === path));
  textFiles.diskChanged(gone.map((path) => ({ kind: "deleted", path })));
  return failures;
}
