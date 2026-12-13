// Creating, renaming, copying and deleting files for the user or an edit.
// Who takes part hears of it before and after: a language extension changes
// the imports of a file that is moved (SRS EXT-6). Open editors follow.

import { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import type { TextFile } from "../../editor-core/textFile";
import { movedUri, textFiles } from "../../editor-core/textFiles";
import type { Disposable } from "../../base/event";
import { copy, errorMessage, mkdir } from "../../platform/ipc";
import { editors, inputDocument } from "../editor/editors";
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

/** Files that only extensions or an undo had open. Nobody would see that they are not there any more. */
function letGo(files: readonly TextFile[]): void {
  const shown = new Set(editors.groups.peek().flatMap((group) => group.editors.peek().map(({ input }) => inputDocument(input))));
  for (const file of files) if (!shown.has(file)) textFiles.drop(file);
}

export interface NewFile {
  uri: monaco.Uri;
  contents?: Uint8Array;
  overwrite?: boolean;
}

/** Makes files on the disk, or where an extension has some, with the folders around them. */
export function createFiles(files: readonly NewFile[]): Promise<void> {
  return operate(
    "create",
    files.map(({ uri }) => ({ to: uri })),
    async () => {
      for (const { uri, contents = new Uint8Array(), overwrite = false } of files) {
        await (await resources.tree(uri)).create(uri, contents, overwrite);
        // Open already, it has another text now. What was typed stays if there was no file to overwrite.
        const open = textFiles.byUri(uri.toString());
        await (overwrite ? open?.revert() : open?.diskChanged("changed"));
      }
    },
  );
}

export const createFile = (path: string, contents?: Uint8Array, options: { overwrite?: boolean } = {}): Promise<void> => createFiles([{ uri: at(path), contents, ...options }]);

export const createFolder = (path: string): Promise<void> => operate("create", [{ to: at(path) }], () => mkdir(path, true));

export interface Move {
  from: monaco.Uri;
  to: monaco.Uri;
  overwrite?: boolean;
}

/**
 * Renames or moves files and folders, making folders on the way. Open
 * editors go along, with their unsaved changes. Gives the open texts that
 * took the place of others.
 */
export async function moveFiles(moves: readonly Move[]): Promise<Map<TextFile, TextFile>> {
  const followed = new Map<TextFile, TextFile>();
  await operate(
    "rename",
    moves.map(({ from, to }) => ({ from, to })),
    async () => {
      for (const { from, to, overwrite = false } of moves) {
        await (await resources.tree(from)).move(from, to, overwrite);
        const moved = await textFiles.moved(from, to);
        for (const [old, next] of moved) {
          editors.replaceFile(old, next);
          for (const [first, last] of followed) if (last === old) followed.set(first, next);
          followed.set(old, next);
        }
        await editors.follow((input) => input.resource && movedUri(input.resource, from, to), false);
        letGo([...moved.keys()]);
      }
    },
  );
  return followed;
}

export const moveFile = async (from: string, to: string, overwrite = false): Promise<void> => void (await moveFiles([{ from: at(from), to: at(to), overwrite }]));

export const copyFile = (from: string, to: string, overwrite = false): Promise<void> => operate("create", [{ to: at(to) }], () => copy(from, to, overwrite));

/** Deletes what it can, and gives those that it could not. */
export async function deleteResources(uris: readonly monaco.Uri[], trash: boolean): Promise<{ uri: monaco.Uri; error: unknown }[]> {
  const failures: { uri: monaco.Uri; error: unknown }[] = [];
  await operate(
    "delete",
    uris.map((uri) => ({ from: uri })),
    async () => {
      for (const uri of uris) await resources.tree(uri).then((tree) => tree.remove(uri, trash)).catch((error: unknown) => failures.push({ uri, error }));
    },
  );
  const gone = uris.filter((uri) => !failures.some((failure) => failure.uri === uri));
  textFiles.diskChanged(gone.flatMap((uri) => (uri.scheme === "file" ? [{ kind: "deleted", path: uri.fsPath }] : [])));
  const open = textFiles.files.peek().filter((file) => gone.some((uri) => movedUri(file.resource, uri, uri)));
  for (const file of open) await file.diskChanged("deleted");
  letGo(open.filter((file) => !file.dirty.peek()));
  return failures;
}

export const deleteFiles = async (paths: readonly string[], trash: boolean): Promise<{ path: string; error: unknown }[]> =>
  (await deleteResources(paths.map(at), trash)).map(({ uri, error }) => ({ path: paths.find((path) => at(path).toString() === uri.toString())!, error }));
