// The editors that extensions have for files (custom editors, SRS EXT-5,
// EXT-9, and notebooks, EXT-15): what their manifests say, and which one a
// file opens in. The
// setting `workbench.editorAssociations` comes first, then the editors that
// an extension wants to be the usual ones for some names. All the others are
// in "Open With...".

import { effect, signal } from "@preact/signals";
import { DisposableStore, toDisposable, type Disposable } from "../../base/event";
import { matchGlob } from "../../base/glob";
import { t } from "../../base/l10n";
import { basename, extname } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { registerCommand } from "../commands";
import { activateGiven } from "../editor/editorArgs";
import { focusedPaths } from "../ui/focusedPaths";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { confirmSave } from "../editor/editorActions";
import { editors, inputDocument, inputResource, isDirty, isImagePath, OWN_EDITOR, typeOf, type EditorGroup } from "../editor/editors";
import { restoreMaximizedPanel } from "../layout/layout";
import { notebookTypes, type NotebookType } from "../notebook/notebooks";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { programsRun } from "./commandPoints";
import { contributionPoint, isObject, objects, text, type Contributor } from "./contributions";

const ASSOCIATIONS = "workbench.editorAssociations";

export interface ContributedEditor {
  /** The API's `viewType`. */
  type: string;
  name: string;
  extension: string;
  patterns: readonly string[];
  /** Names that it does not take, though a pattern fits. */
  excludes?: readonly string[];
  /** It is the app's editor for notebooks, and the extension reads and writes the files. */
  notebook?: boolean;
  /** "builtin" gives way to "default"; "option" is only there when asked for. */
  priority: "default" | "builtin" | "option";
}

const contributed = signal<readonly ContributedEditor[]>([]);
export const contributedEditor = (type: string): ContributedEditor | undefined => contributed.value.find((editor) => editor.type === type);

/** A pattern with a "/" is about the whole path, any other about the name. */
export function matchesFile(pattern: string, uri: monaco.Uri): boolean {
  return matchGlob(pattern.toLowerCase(), (pattern.includes("/") ? uri.path : basename(uri.path)).toLowerCase());
}

const associations = (): Record<string, unknown> => settingValue<Record<string, unknown>>(ASSOCIATIONS, {}) ?? {};
/** The editor that the user wants for a file. Of several patterns the longest counts. */
export function associatedType(uri: monaco.Uri, all = associations()): string | undefined {
  const [found] = Object.entries(all)
    .filter(([pattern, type]) => typeof type === "string" && matchesFile(pattern, uri))
    .sort(([a], [b]) => b.length - a.length);
  return found?.[1] as string | undefined;
}

/** Those that can open a file, the usual ones first. */
export function editorsFor(uri: monaco.Uri): ContributedEditor[] {
  const order = ["default", "builtin", "option"];
  const fits = (patterns: readonly string[] | undefined) => !!patterns?.some((pattern) => matchesFile(pattern, uri));
  return contributed.value.filter(({ patterns, excludes }) => fits(patterns) && !fits(excludes)).sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority));
}

/** The one that a file opens in, if it is not the app's own. */
export function usualEditor(uri: monaco.Uri): ContributedEditor | undefined {
  const wanted = associatedType(uri);
  if (wanted === OWN_EDITOR) return undefined;
  const [first] = editorsFor(uri);
  return (wanted && contributedEditor(wanted)) || (first && first.priority !== "option" ? first : undefined);
}

const patternFor = (uri: monaco.Uri) => (extname(uri.path) ? `*${extname(uri.path)}` : basename(uri.path));
async function associate(uri: monaco.Uri, type: string): Promise<void> {
  const user = (configuration.inspect(ASSOCIATIONS).user as Record<string, unknown> | undefined) ?? {};
  await configuration.update(ASSOCIATIONS, { ...user, [patternFor(uri)]: type });
}

/** What was said already. */
const told = new Set<string>();
/** If several extensions want to be the usual editor for a file, the user can settle it. */
export function tellOfRivals(uri: monaco.Uri, chosen: ContributedEditor): void {
  const rivals = associatedType(uri) === undefined ? editorsFor(uri).filter((editor) => editor.priority === "default") : [];
  const pattern = patternFor(uri);
  if (rivals.length < 2 || told.has(pattern)) return;
  told.add(pattern);
  notifications.info(t("{0} are all default editors for '{1}'.", rivals.map(({ name }) => `“${name}”`).join(", "), pattern), {
    source: t("Extensions"),
    actions: [
      { label: t("Keep “{0}”", chosen.name), run: () => associate(uri, chosen.type) },
      { label: t("Choose..."), run: async () => void (await configureDefault(uri)) },
    ],
  });
}

interface EditorItem extends QuickPickItem {
  type?: string;
}

/** What there is to choose from for a file. */
function choices(uri: monaco.Uri, current?: string): EditorItem[] {
  const usual = usualEditor(uri)?.type ?? OWN_EDITOR;
  const note = (type: string) => (type === current ? (type === usual ? t("Active and Default") : t("Active")) : type === usual ? t("Default") : "");
  const associated = associatedType(uri);
  const known = new Map([...editorsFor(uri), ...(associated ? [contributedEditor(associated)] : [])].flatMap((editor) => (editor ? [[editor.type, editor.name]] : [])));
  return [...known, [OWN_EDITOR, isImagePath(uri.path) ? t("Image Preview") : t("Text Editor")]].map(([type, label]) => ({ label: label!, type, description: note(type!) || undefined }));
}

/** Asks for the editor that such files open in from now on. */
async function configureDefault(uri: monaco.Uri): Promise<string | undefined> {
  const wanted = await quickInput.pick(choices(uri), { placeholder: t("Select new default editor for '{0}'", patternFor(uri)) });
  if (wanted) await associate(uri, wanted.type!);
  return wanted?.type;
}

/** Asks for an editor. Undefined if the user wants none. */
async function pickType(uri: monaco.Uri, current: string | undefined): Promise<string | undefined> {
  const items = choices(uri, current);
  const configure: EditorItem = { label: t("Configure default editor for '{0}'...", patternFor(uri)), separator: "" };
  const chosen = await quickInput.pick([...items, configure], { placeholder: t("Select editor for '{0}'", basename(uri.path)), activeItem: items.find(({ type }) => type === current) ?? items[0] });
  return chosen === undefined || chosen.type ? chosen?.type : configureDefault(uri);
}

/** Shows the active editor's file in another kind of editor, in the same tab. */
async function reopenWith(type?: string): Promise<void> {
  const group = editors.activeGroup.peek();
  const entry = group.active.peek();
  const uri = entry && inputResource(entry.input);
  if (!entry || !uri || entry.input.kind === "diff") return;
  const current = typeOf(entry.input);
  const wanted = type ?? (await pickType(uri, current));
  if (wanted === undefined || wanted === current) return;
  // Another editor may read the file instead of taking over what was changed.
  const document = inputDocument(entry.input);
  if (document && isDirty(entry.input) && !(await confirmSave([document]))) return;
  const input = uri.scheme === "file" ? await editors.inputFor(uri.fsPath, { type: wanted }) : undefined;
  if (input) editors.replace(group, entry, input);
  else await editors.openResource(uri, { group, type: wanted, preview: false });
  editors.focusGroup(group);
}

async function openWith(given: unknown, group?: EditorGroup): Promise<void> {
  const uri = typeof given === "string" ? monaco.Uri.file(given) : (given as monaco.Uri);
  const type = await pickType(uri, undefined);
  if (type === undefined) return;
  restoreMaximizedPanel();
  await editors.openPlace(uri, { type, group, preview: false });
}

export function registerEditorPoints(): void {
  const add = (extension: Contributor, entry: ContributedEditor): Disposable | undefined => {
    if (contributed.peek().some((other) => other.type === entry.type)) {
      extension.warn(`There is an editor ${entry.type} already.`);
      return undefined;
    }
    contributed.value = [...contributed.peek(), entry];
    return toDisposable(() => (contributed.value = contributed.peek().filter((one) => one !== entry)));
  };
  contributionPoint("notebooks", (extension, value) => {
    const store = new DisposableStore();
    if (!programsRun()) return store;
    for (const notebook of objects(value)) {
      const type = text(notebook.type);
      // A pattern alone, or with what it leaves out.
      const selectors = Array.isArray(notebook.selector) ? notebook.selector : [];
      const patterns = selectors.flatMap((one: unknown) => text(one) ?? text(isObject(one) ? one.filenamePattern : undefined) ?? []);
      const excludes = objects(notebook.selector).flatMap((one) => text(one.excludeFileNamePattern) ?? []);
      if (!type) {
        extension.warn("A type of notebook needs a type.");
        continue;
      }
      const name = text(notebook.displayName) ?? type;
      const added = add(extension, { type, name, extension: extension.id, patterns, excludes, notebook: true, priority: text(notebook.priority) === "option" ? "option" : "default" });
      if (!added) continue;
      store.add(added);
      const entry: NotebookType = { type, name, extension: extension.id, patterns, excludes };
      notebookTypes.value = [...notebookTypes.peek(), entry];
      store.add(toDisposable(() => (notebookTypes.value = notebookTypes.peek().filter((one) => one !== entry))));
    }
    return store;
  });
  contributionPoint("customEditors", (extension, value) => {
    const store = new DisposableStore();
    if (!programsRun()) return store;
    for (const editor of objects(value)) {
      const type = text(editor.viewType);
      const patterns = objects(editor.selector).flatMap(({ filenamePattern }) => text(filenamePattern) ?? []);
      if (!type || !patterns.length) {
        extension.warn("An editor for files needs a viewType and a selector with a filenamePattern.");
        continue;
      }
      // Newer manifests say it for each kind of place.
      const asked = text(editor.priority) ?? text(objects(editor.priority)[0]?.textEditor);
      const priority = asked === "option" || asked === "explicit" ? "option" : asked === "builtin" && extension.builtin ? "builtin" : "default";
      const added = add(extension, { type, name: text(editor.displayName) ?? type, extension: extension.id, patterns, priority });
      if (added) store.add(added);
    }
    return store;
  });
}

export function startEditorPoints(): void {
  registerSettings([
    {
      key: ASSOCIATIONS,
      type: "object",
      default: {},
      json: { additionalProperties: { type: "string" } },
      description: t('Which editor opens which files, by pattern, for example `"*.hex": "hexEditor.hexedit"`. What is set here comes before what editors ask for themselves.'),
      category: t("Workbench › Editor Management"),
    },
  ]);
  registerCommand({ id: "workbench.action.reopenWithEditor", title: t("Reopen Editor With..."), category: t("View"), run: (...args: unknown[]) => {
    activateGiven(args);
    return reopenWith(args.find((arg) => typeof arg === "string"));
  } });
  // The name that extensions use.
  registerCommand({ id: "reopenActiveEditorWith", title: t("Reopen Editor With"), f1: false, run: (type: unknown) => reopenWith(typeof type === "string" ? type : undefined) });
  registerCommand({ id: "workbench.action.reopenTextEditor", title: t("Reopen Editor with Text Editor"), category: t("View"), run: () => reopenWith(OWN_EDITOR) });
  registerCommand({ id: "explorer.openWith", title: t("Open With..."), category: t("File"), precondition: "filesExplorerFocus && !explorerResourceIsFolder", run: (given: unknown) => openWith(given ?? focusedPaths()[0]) });
  // Extensions offer their own buttons for switching with it.
  const available = createContextKey("activeEditorAvailableEditorIds", "");
  effect(() => {
    const entry = editors.activeEntry.value;
    const uri = entry && inputResource(entry.input);
    available.set(uri ? [...editorsFor(uri).map(({ type }) => type), OWN_EDITOR].join(",") : "");
  });
}
