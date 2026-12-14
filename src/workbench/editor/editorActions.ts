// What the user does to editors that involves asking them: closing unsaved
// files, saving (with conflicts and Save As), reverting and comparing.

import { message, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { plural, t } from "../../base/l10n";
import { backups } from "../../editor-core/backups";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { SaveConflictError, type TextFile } from "../../editor-core/textFile";
import { encode } from "../../editor-core/encoding";
import { basename, dirname, join } from "../../base/paths";
import { errorMessage, isPlatformError, stat, writeFile } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { workspaceFolder } from "../workspace";
import { isText, NewerOnDiskError, unsaved, type OtherDocument, type Unsaved } from "./documents";
import { editors, type DiffInput, type EditorEntry, type EditorGroup } from "./editors";

/** Closes editors, asking about unsaved files. Resolves false if cancelled. */
export function closeEntries(group: EditorGroup, entries: readonly EditorEntry[]): Promise<boolean> {
  return editors.close(group, entries, confirmSave);
}

/**
 * Asks whether to save `files` before they close. Save writes them (Save As
 * for untitled ones); Don't Save drops the changes. False means cancel.
 */
export async function confirmSave(files: readonly Unsaved[]): Promise<boolean> {
  if (files.length === 0) return true;
  const text =
    files.length === 1
      ? t("Do you want to save the changes you made to {0}?", files[0].name.value)
      : `${plural(files.length, "Do you want to save the changes to the following file?", "Do you want to save the changes to the following {0} files?")}\n\n${files.map((f) => f.name.value).join("\n")}`;
  const answer = await message(`${text}\n\n${t("Your changes will be lost if you don't save them.")}`, {
    title: product.name,
    kind: "warning",
    buttons: { yes: plural(files.length, "Save", "Save All"), no: "Don't Save", cancel: t("Cancel") },
  });
  if (answer === t("Cancel") || answer === "Cancel") return false;
  // Don't Save: the files close with their changes dropped.
  if (answer === t("Don't Save") || answer === "No") return true;
  for (const file of files) {
    if (!(await saveFile(file))) return false;
  }
  return true;
}

/**
 * Saves a file, asking for a name if it is untitled. Errors are shown;
 * resolves true when the file was saved.
 */
export async function saveFile(file: Unsaved, options: { skipParticipants?: boolean } = {}): Promise<boolean> {
  if (!isText(file)) return saveOther(file);
  if (file.isUntitled) {
    const planned = file.plannedPath;
    const isFree = planned !== undefined && (await stat(planned).then(() => false, (error) => isPlatformError(error, "ENOENT")));
    return (await (isFree ? saveTo(file, planned) : saveAs(file))) !== undefined;
  }
  try {
    await file.save({ skipParticipants: options.skipParticipants, always: true });
    return true;
  } catch (err) {
    showSaveError(file, err);
    return false;
  }
}

/** The same for a document of an extension. */
async function saveOther(document: OtherDocument): Promise<boolean> {
  if (document.isUntitled) return saveOtherAs(document);
  if (!document.dirty.peek()) return true;
  try {
    await document.save();
    return true;
  } catch (err) {
    const again = (run: () => Promise<void>) => () => run().catch((error: unknown) => notifications.error(t("Failed to save '{0}': {1}", document.name.value, errorMessage(error))));
    const actions =
      err instanceof NewerOnDiskError
        ? [
            { label: t("Overwrite"), run: again(() => document.save({ overwrite: true })) },
            { label: t("Revert"), run: again(() => document.revert()) },
          ]
        : [{ label: t("Save As..."), run: () => saveOtherAs(document) }];
    notifications.error(t("Failed to save '{0}': {1}", document.name.value, errorMessage(err)), { actions });
    return false;
  }
}

async function saveOtherAs(document: OtherDocument): Promise<boolean> {
  const folder = workspaceFolder() ?? product.paths.homeDir ?? undefined;
  const name = document.name.value;
  const target = await saveDialog({ title: t("Save As"), defaultPath: document.path ?? (document.resource.path.startsWith("/") ? document.resource.fsPath : folder ? join(folder, name) : name) });
  if (!target) return false;
  if (target === document.path) return saveOther(document);
  try {
    await document.saveAs(target);
    await editors.follow((input) => (input.document === document ? monaco.Uri.file(target) : undefined), true);
    return true;
  } catch (err) {
    notifications.error(t("Failed to save '{0}': {1}", basename(target), errorMessage(err)));
    return false;
  }
}

/** "Save As...", whatever it is. */
export const saveUnder = async (one: Unsaved): Promise<unknown> => (isText(one) ? saveAs(one) : saveOtherAs(one));

/** Reports a failed save, offering to compare or overwrite on a conflict. */
export function showSaveError(file: TextFile, err: unknown): void {
  if (err instanceof SaveConflictError) {
    notifications.error(
      t("Failed to save '{0}': The content of the file is newer. Please compare your version with the file contents or overwrite the content of the file with your changes.", file.name.value),
      {
        actions: [
          { label: t("Compare"), run: () => compareWithSaved(file, true) },
          {
            label: t("Overwrite"),
            run: async () => {
              try {
                await file.save({ overwrite: true });
              } catch (again) {
                showSaveError(file, again);
              }
            },
          },
        ],
      },
    );
    return;
  }
  notifications.error(t("Failed to save '{0}': {1}", file.name.value, errorMessage(err)), {
    actions: file.isUntitled ? [] : [{ label: t("Save As..."), run: () => saveAs(file) }],
  });
}

/** Asks for a path and saves `file` there. Editors switch to the new file. */
export async function saveAs(file: TextFile): Promise<TextFile | undefined> {
  const folder = workspaceFolder() ?? product.paths.homeDir ?? undefined;
  const defaultPath = file.path ?? file.plannedPath ?? (folder ? join(folder, suggestedName(file)) : suggestedName(file));
  const target = await saveDialog({ title: t("Save As"), defaultPath });
  return target ? saveTo(file, target) : undefined;
}

/** Saves `file` to a path. Editors switch to the file there. */
export async function saveTo(file: TextFile, target: string): Promise<TextFile | undefined> {
  if (target === file.path) return (await saveFile(file)) ? file : undefined;
  try {
    const open = textFiles.get(target);
    if (open) {
      // Saving over an open file: it takes this text.
      open.model.setValue(file.model.getValue());
      await open.save({ overwrite: true });
    } else {
      // Writing can end in the middle.
      await backups.ensure(file);
      await writeFile(target, await encode(file.model.getValue(), file.encoding.value, false), { mkdirp: true, sync: true });
    }
    const saved = open ?? (await textFiles.open(target));
    if (file.isUntitled && saved.model.getLanguageId() === "plaintext") {
      monaco.editor.setModelLanguage(saved.model, file.model.getLanguageId());
    }
    if (file.dirty.value) await file.revert().catch(() => undefined);
    editors.replaceFile(file, saved);
    await editors.follow((input) => (input.document === file ? saved.resource : undefined), true);
    // Its text is in the other one now, also for whoever still holds it.
    if (file.isUntitled) textFiles.drop(file);
    return saved;
  } catch (err) {
    notifications.error(t("Failed to save '{0}': {1}", basename(target), errorMessage(err)));
    return undefined;
  }
}

/** An untitled file's suggested name: its first line, if short and plain. */
function suggestedName(file: TextFile): string {
  if (!file.isUntitled) return file.name.value;
  const firstLine = file.model.getLineContent(1).trim().slice(0, 40).replace(/[\\/:*?"<>|]/g, "");
  return firstLine && /^[\w .-]+$/.test(firstLine) ? firstLine : file.name.value;
}

/** Saves all that has changes; untitled files each ask for a name. */
export async function saveAll(): Promise<void> {
  for (const file of unsaved.value) {
    await saveFile(file);
  }
}

let diffCount = 0;

/**
 * Opens a diff of the file on disk (left) against the editor's text (right).
 * With `conflict`, the labels describe a save conflict, as in VS Code.
 */
export async function compareWithSaved(file: TextFile, conflict = false): Promise<void> {
  if (!file.path) return;
  let text: string;
  try {
    text = await file.diskText();
  } catch (err) {
    notifications.error(t("Cannot read '{0}': {1}", file.name.value, errorMessage(err)));
    return;
  }
  const uri = monaco.Uri.from({ scheme: "twominal-saved", path: file.path, query: String(++diffCount) });
  const original = monaco.editor.createModel(text, file.model.getLanguageId(), uri);
  const name = file.name.value;
  const input: DiffInput = {
    kind: "diff",
    id: `diff:saved:${file.path}`,
    label: conflict ? t("{0} (in file) ↔ (in {1})", name, product.name) : t("{0} (on disk) ↔ {0}", name),
    original,
    modified: file,
    dispose: () => original.dispose(),
  };
  editors.openInput(input, { preview: false });
}

/** Discards unsaved changes in `file`, reading it again from disk. */
export async function revertFile(file: Unsaved): Promise<void> {
  try {
    await file.revert();
  } catch (err) {
    notifications.error(t("Failed to revert '{0}': {1}", file.name.value, errorMessage(err)));
  }
}

/** The folder a new file's dialog starts in: the active file's, or the workspace. */
export function dialogFolder(): string | undefined {
  const active = editors.activeInput;
  const path = active && "path" in active ? (active.path as string) : active?.kind === "text" ? active.file.path : undefined;
  if (path) return dirname(path);
  return workspaceFolder() ?? product.paths.homeDir ?? undefined;
}
