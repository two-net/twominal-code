// Importing from VS Code (SRS WB-15): finds the VS Code, Insiders and
// VSCodium user folders on this machine and brings the chosen files into
// ours. Nothing in VS Code's folder is changed.

import { signal } from "@preact/signals";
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function describe(result: MergeResult, noun: string, keptNoun = noun): string {
  if (result.copied) return `Copied (${plural(result.added, noun)}).`;
  const parts = [result.added ? `Added ${plural(result.added, noun)}.` : `Nothing new to add.`];
  if (result.kept) parts.push(`${plural(result.kept, keptNoun)} you already had ${result.kept === 1 ? "was" : "were"} kept as ${result.kept === 1 ? "it was" : "they were"}.`);
  return parts.join(" ");
}

async function mergeInto(target: string, source: string, merge: (ours: string | undefined, theirs: string) => MergeResult): Promise<MergeResult> {
  const theirs = await readTextFile(source);
  if (theirs === undefined) throw new Error(`${source} is gone.`);
  const ours = await readTextFile(target);
  const result = merge(ours, theirs);
  if (result.text !== ours) await writeFileThroughEditor(target, result.text);
  return result;
}

async function importSettings(source: ImportSource): Promise<string> {
  const target = join(product.paths.userDir, "settings.json");
  const result = await mergeInto(target, source.settings!, (ours, theirs) => mergeObjectFile(ours, theirs, "settings.json"));
  await configuration.reload("user");
  return describe(result, "setting");
}

async function importKeybindings(source: ImportSource): Promise<string> {
  const target = keybindingsFilePath();
  const result = await mergeInto(target, source.keybindings!, (ours, theirs) => mergeKeybindingsFile(ours, theirs, EMPTY_KEYBINDINGS_FILE));
  applyUserKeybindings((await readTextFile(target)) ?? "");
  return describe(result, "keyboard shortcut");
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
  const parts = [added ? `Added ${plural(added, "snippet")} from ${plural(files, "file")}.` : "Nothing new to add."];
  if (kept) parts.push(`${plural(kept, "snippet")} with names you already use ${kept === 1 ? "was" : "were"} left out.`);
  if (failures.length) parts.push(`Not imported: ${failures.join(" ")}`);
  return parts.join(" ");
}

const LABELS: Record<ImportItem, string> = { settings: "Settings", keybindings: "Keyboard Shortcuts", snippets: "Snippets" };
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
