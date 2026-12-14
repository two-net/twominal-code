// Importing from VS Code (SRS WB-15): finds the VS Code, Insiders and
// VSCodium user folders on this machine and brings the chosen files into
// ours. Nothing in VS Code's folder is changed.

import { signal } from "@preact/signals";
import { plural, t } from "../../base/l10n";
import { basename, join } from "../../base/paths";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { errorMessage, readTextFile, vscodeImportSources, type ImportSource } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { EMPTY_KEYBINDINGS_FILE } from "../keybindings/keybindingsFile";
import { applyUserKeybindings, keybindingsFilePath } from "../keybindings/userKeybindings";
import { mainLog } from "../output/output";
import { product } from "../product";
import { mergeKeybindingsFile, mergeObjectFile, type MergeResult } from "./merge";

export type ImportItem = "settings" | "keybindings" | "snippets";

export interface ImportReport {
  item: ImportItem;
  label: string;
  /** What happened, in a sentence; or why it failed. */
  text: string;
  failed: boolean;
}

/** Undefined until looked for. */
export const importSources = signal<readonly ImportSource[] | undefined>(undefined);

export async function findImportSources(): Promise<readonly ImportSource[]> {
  const sources = await vscodeImportSources().catch((err) => {
    mainLog.error(`Cannot look for VS Code's settings: ${errorMessage(err)}`);
    return [];
  });
  importSources.value = sources;
  return sources;
}

/** What happened to so many of them. */
type Words = Record<"copied" | "added" | "kept", (count: number) => string>;
const SETTINGS: Words = {
  copied: (count) => plural(count, "Copied (1 setting).", "Copied ({0} settings)."),
  added: (count) => plural(count, "Added 1 setting.", "Added {0} settings."),
  kept: (count) => plural(count, "1 setting you already had was kept as it was.", "{0} settings you already had were kept as they were."),
};
const SHORTCUTS: Words = {
  copied: (count) => plural(count, "Copied (1 keyboard shortcut).", "Copied ({0} keyboard shortcuts)."),
  added: (count) => plural(count, "Added 1 keyboard shortcut.", "Added {0} keyboard shortcuts."),
  kept: (count) => plural(count, "1 keyboard shortcut you already had was kept as it was.", "{0} keyboard shortcuts you already had were kept as they were."),
};

function describe(result: MergeResult, words: Words): string {
  if (result.copied) return words.copied(result.added);
  return [result.added ? words.added(result.added) : t("Nothing new to add."), ...(result.kept ? [words.kept(result.kept)] : [])].join(" ");
}

async function mergeInto(target: string, source: string, merge: (ours: string | undefined, theirs: string) => MergeResult): Promise<MergeResult> {
  const theirs = await readTextFile(source);
  if (theirs === undefined) throw new Error(t("{0} is gone.", source));
  const ours = await readTextFile(target);
  const result = merge(ours, theirs);
  if (result.text !== ours) await writeFileThroughEditor(target, result.text);
  return result;
}

async function importSettings(source: ImportSource): Promise<string> {
  const target = join(product.paths.userDir, "settings.json");
  const result = await mergeInto(target, source.settings!, (ours, theirs) => mergeObjectFile(ours, theirs, "settings.json"));
  await configuration.reload("user");
  return describe(result, SETTINGS);
}

async function importKeybindings(source: ImportSource): Promise<string> {
  const target = keybindingsFilePath();
  const result = await mergeInto(target, source.keybindings!, (ours, theirs) => mergeKeybindingsFile(ours, theirs, EMPTY_KEYBINDINGS_FILE));
  applyUserKeybindings((await readTextFile(target)) ?? "");
  return describe(result, SHORTCUTS);
}

async function importSnippets(source: ImportSource): Promise<string> {
  const dir = join(product.paths.userDir, "snippets");
  let files = 0;
  let added = 0;
  let kept = 0;
  const failures: string[] = [];
  for (const file of source.snippets) {
    const name = basename(file);
    try {
      const result = await mergeInto(join(dir, name), file, (ours, theirs) => mergeObjectFile(ours, theirs, name));
      files++;
      added += result.added;
      kept += result.kept;
    } catch (err) {
      failures.push(`${name}: ${errorMessage(err)}`);
    }
  }
  if (failures.length && !files) throw new Error(failures.join(" "));
  const parts = [added ? t("Added {0} from {1}.", plural(added, "1 snippet", "{0} snippets"), plural(files, "1 file", "{0} files")) : t("Nothing new to add.")];
  if (kept) parts.push(plural(kept, "1 snippet with a name you already use was left out.", "{0} snippets with names you already use were left out."));
  if (failures.length) parts.push(t("Not imported: {0}", failures.join(" ")));
  return parts.join(" ");
}

const LABELS: Record<ImportItem, string> = { settings: t("Settings"), keybindings: t("Keyboard Shortcuts"), snippets: t("Snippets") };
const IMPORTERS: Record<ImportItem, (source: ImportSource) => Promise<string>> = {
  settings: importSettings,
  keybindings: importKeybindings,
  snippets: importSnippets,
};

/** What `source` has of each item, for the choices; zero means nothing. */
export function itemCount(source: ImportSource, item: ImportItem): number {
  if (item === "settings") return source.settings ? 1 : 0;
  if (item === "keybindings") return source.keybindings ? 1 : 0;
  return source.snippets.length;
}

/** Imports the chosen items, one after another; one that fails does not stop the rest. */
export async function importFrom(source: ImportSource, items: readonly ImportItem[]): Promise<ImportReport[]> {
  const reports: ImportReport[] = [];
  for (const item of items) {
    if (!itemCount(source, item)) continue;
    try {
      reports.push({ item, label: LABELS[item], text: await IMPORTERS[item](source), failed: false });
    } catch (err) {
      reports.push({ item, label: LABELS[item], text: errorMessage(err), failed: true });
    }
  }
  mainLog.info(`Imported from ${source.name}: ${reports.map((r) => `${r.label}: ${r.text}`).join(" | ")}`);
  return reports;
}
