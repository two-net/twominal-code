// `launch` and `tasks` as settings (SRS EXT-6). Extensions read and change
// them with `getConfiguration`, but they are in files of their own:
// `.vscode/launch.json` and `.vscode/tasks.json` of a folder, and the parts
// of a workspace file that have these names.

import { signal } from "@preact/signals";
import { applyEdits, modify, parse } from "jsonc-parser";
import { t } from "../../../base/l10n";
import { isEqualOrParent, join } from "../../../base/paths";
import { isObject, type SettingsContents, type SettingsLayers } from "../../../base/settingsModel";
import { writeFileThroughEditor } from "../../../editor-core/workspaceEdit";
import { readTextFile } from "../../../platform/ipc";
import { configuration, type ConfigTarget } from "../../config/configuration";
import { formattingOf } from "../../tasks/taskService";
import { onDidFilesChange, workbenchState, workspaceData, workspaceFile, workspaceFolders } from "../../workspace";

const SECTIONS = ["launch", "tasks"] as const;
type Section = (typeof SECTIONS)[number];
type Sections = Partial<Record<Section, Record<string, unknown>>>;

/** What the files of each folder say. */
export const ofFolders = signal<ReadonlyMap<string, Sections>>(new Map());

const fileOf = (folder: string, section: Section) => join(folder, ".vscode", `${section}.json`);
const contentOf = (text: string | null | undefined): Record<string, unknown> | undefined => {
  const value: unknown = text ? parse(text, [], { allowTrailingComma: true }) : undefined;
  return isObject(value) ? value : undefined;
};

function set(folder: string, section: Section, value: Record<string, unknown> | undefined): void {
  const { [section]: before, ...others } = ofFolders.peek().get(folder) ?? {};
  if (before === undefined && value === undefined) return;
  ofFolders.value = new Map(ofFolders.peek()).set(folder, value ? { ...others, [section]: value } : others);
}
const read = async (folder: string, section: Section) => set(folder, section, contentOf(await readTextFile(fileOf(folder, section)).catch(() => undefined)));

let following = false;
/** Reads the files, and again whenever they change. */
export async function loadFileSettings(): Promise<void> {
  if (!following) {
    following = true;
    onDidFilesChange((changes) => {
      for (const { path: folder } of workspaceFolders.peek()) {
        for (const section of SECTIONS) if (changes.some(({ path }) => isEqualOrParent(fileOf(folder, section), path))) void read(folder, section);
      }
    });
  }
  await Promise.all(workspaceFolders.peek().flatMap(({ path }) => SECTIONS.map((section) => read(path, section))));
}

const DEFAULTS = { launch: { configurations: [], compounds: [] } };

/** The same contents again for the same ones, so that only layers that changed are sent. */
const known = new WeakMap<SettingsContents, { sections: Sections; contents: SettingsContents }>();
function withSections(contents: SettingsContents, sections: Sections | undefined): SettingsContents {
  if (!sections || !Object.keys(sections).length) return contents;
  const before = known.get(contents);
  if (before?.sections === sections) return before.contents;
  const added = { ...contents, values: { ...contents.values, ...sections } };
  known.set(contents, { sections, contents: added });
  return added;
}

let knownFolders: { from: SettingsLayers["folders"]; files: ReadonlyMap<string, Sections>; folders: SettingsLayers["folders"] } | undefined;
let ofWorkspace: { from: Record<string, unknown>; sections: Sections } | undefined;

/** The layers with what the files say. With one folder, its files are the workspace's. */
export function withFiles(layers: SettingsLayers): SettingsLayers {
  const files = ofFolders.peek();
  const defaults = withSections(layers.defaults, DEFAULTS);
  if (workbenchState() !== "workspace") return { ...layers, defaults, workspace: withSections(layers.workspace, files.get(workspaceFolders.peek()[0]?.path ?? "")) };
  const data = workspaceData.peek();
  if (ofWorkspace?.from !== data) ofWorkspace = { from: data, sections: Object.fromEntries(SECTIONS.flatMap((section) => (isObject(data[section]) ? [[section, data[section]]] : []))) };
  if (knownFolders?.from !== layers.folders || knownFolders.files !== files) knownFolders = { from: layers.folders, files, folders: layers.folders.map(({ folder, contents }) => ({ folder, contents: withSections(contents, files.get(folder)) })) };
  return { ...layers, defaults, workspace: withSections(layers.workspace, ofWorkspace.sections), folders: knownFolders.folders };
}

const sectionOf = (key: string): Section | undefined => SECTIONS.find((section) => key === section || key.startsWith(`${section}.`));
/** Whether a setting is in a file of its own, unless it is the user's. */
export const isInFile = (key: string, target: ConfigTarget): boolean => target !== "user" && sectionOf(key) !== undefined;

/** The text of a file with a value at a place in it. Without a place, the value is all of it. */
function edited(text: string, path: readonly string[], value: unknown): string {
  const formattingOptions = formattingOf(text);
  if (!path.length) return `${JSON.stringify(value ?? {}, null, "\t")}\n`;
  return applyEdits(text, modify(text, [...path], value, { formattingOptions }));
}

let last: Promise<unknown> = Promise.resolve();
/** Writes one into its file. One after the other: each starts from what the one before has written. */
export function updateInFile(key: string, value: unknown, target: ConfigTarget, folder: string | undefined): Promise<void> {
  const section = sectionOf(key)!;
  const path = key.split(".").slice(1);
  const write = async () => {
    const file = workspaceFile();
    if (file && target === "workspace") {
      const text = edited((await readTextFile(file)) || "{}", [section, ...path], value);
      await writeFileThroughEditor(file, text);
      workspaceData.value = contentOf(text) ?? {};
      // Its settings are written from the text that is known.
      await configuration.reload("workspace");
      return;
    }
    const where = folder ?? workspaceFolders.peek()[0]?.path;
    if (!where) throw new Error(t("There is no folder for '{0}'.", key));
    const text = edited((await readTextFile(fileOf(where, section)).catch(() => undefined)) || "{}", path, value);
    await writeFileThroughEditor(fileOf(where, section), text);
    set(where, section, contentOf(text));
  };
  const done = last.then(write);
  last = done.catch(() => undefined);
  return done;
}
