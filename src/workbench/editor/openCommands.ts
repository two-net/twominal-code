// The commands with which extensions, and links in their texts, open things:
// `vscode.open`, `vscode.diff` and the others of VS Code's list of built-in
// commands (SRS EXT-6). Addresses come as the window's own objects, or as
// text in links and key bindings.

import { extractSelection } from "monaco-editor/platform/opener/common/opener";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { newWindow, openPaths, recentRemove } from "../../platform/ipc";
import { registerCommand, executeCommand } from "../commands";
import { ACTIVE, groupFor } from "../extensions/host/editors";
import { openTargetHere } from "../window/windowContribution";
import { changedFiles, changesInput, foldChanges, type ChangeOfFile } from "./ChangesPage";
import { editors, imageDiff, isImagePath, OWN_EDITOR, type DiffInput, type OpenOptions } from "./editors";
import type { GridNode, LayoutSpec } from "./grid";
import { openOutside } from "./monacoBridge";

const SEVERAL = "activeEditor == 'multiDiffEditor'";

/** A column, or what `showTextDocument` takes. */
type Where = number | { viewColumn?: number; preserveFocus?: boolean; preview?: boolean; selection?: monaco.IRange } | undefined | null;

function addressOf(given: unknown): monaco.Uri {
  if (typeof given === "string") return /^[a-z][a-z0-9+.-]+:/i.test(given) ? monaco.Uri.parse(given) : monaco.Uri.file(given);
  if (monaco.Uri.isUri(given)) return given;
  // In a link, an address is JSON.
  if (typeof given === "object" && given !== null && "scheme" in given) return monaco.Uri.from(given as monaco.UriComponents);
  throw new Error(t("This command needs the address of a file."));
}

function optionsOf(where: Where): OpenOptions {
  if (where !== undefined && where !== null && typeof where !== "number" && typeof where !== "object") throw new Error(t("Where to open it is a column or a set of options."));
  const { viewColumn, preserveFocus, preview, selection } = typeof where === "object" && where !== null ? where : { viewColumn: where ?? undefined };
  // Without a column, or with that of the active group, a locked one is passed over.
  return { group: viewColumn === undefined || viewColumn === ACTIVE ? undefined : groupFor(viewColumn), preserveFocus, preview, selection: monaco.Range.isIRange(selection) ? selection : undefined };
}

async function open(given: unknown, where?: Where): Promise<void> {
  const options = optionsOf(where);
  if (await openOutside(typeof given === "string" ? given : addressOf(given))) return;
  const { uri, selection } = extractSelection(addressOf(given));
  const range = selection && { startLineNumber: selection.startLineNumber, startColumn: selection.startColumn, endLineNumber: selection.endLineNumber ?? selection.startLineNumber, endColumn: selection.endColumn ?? selection.startColumn };
  await editors.openPlace(uri, { ...options, selection: options.selection ?? range });
}

let comparisons = 0;

/** Two files side by side. The right one can be changed, unless they are pictures. */
export async function openDiff(left: unknown, right: unknown, title?: string, where?: Where): Promise<void> {
  const [from, to] = [addressOf(left), addressOf(right)];
  const label = title || `${basename(from.path)} ↔ ${basename(to.path)}`;
  if (isImagePath(from.path) && isImagePath(to.path)) return void editors.openInput(imageDiff(from, to, label), optionsOf(where));
  const original = await textFiles.openResource(from);
  textFiles.acquire(original);
  let modified;
  try {
    modified = await textFiles.openResource(to);
  } catch (error) {
    textFiles.release(original);
    throw error;
  }
  const options = optionsOf(where);
  const id = `diff:${from.toString()}:${to.toString()}`;
  const existing = (options.group ?? editors.activeGroup.peek()).find(id);
  // Monaco shows one text only once in a comparison.
  const same = original.model === modified.model;
  const copy = same ? monaco.editor.createModel(original.model.getValue(), original.model.getLanguageId(), from.with({ scheme: "twominal-diff", query: String(++comparisons) })) : undefined;
  const input: DiffInput = {
    kind: "diff",
    id,
    label,
    original: copy ?? original.model,
    modified,
    dispose: () => {
      copy?.dispose();
      textFiles.release(original);
    },
  };
  editors.openInput(existing?.input ?? input, options);
  if (existing) input.dispose();
}

/** Several files in one editor: what each is called, what it was and what it is. */
function openSeveral(title: unknown, changes: readonly ChangeOfFile[]): void {
  editors.openInput(changesInput(typeof title === "string" && title ? title : t("Changes"), changes), { preview: false });
}
const maybeAddress = (given: unknown) => (given === undefined || given === null ? undefined : addressOf(given));

/** The API's form of a layout: 0 is side by side, 1 is stacked, and it alternates on the way in. */
interface EditorLayout {
  orientation?: number;
  groups: { size?: number; groups?: EditorLayout["groups"] }[];
}
export function specOf({ orientation = 0, groups }: EditorLayout): LayoutSpec {
  return {
    orientation: orientation === 1 ? "column" : "row",
    groups: groups.map(({ size, groups: inner }) => ({ ...(size !== undefined && { size }), ...(inner?.length && specOf({ orientation: orientation === 1 ? 0 : 1, groups: inner })) })),
  };
}
export function layoutOf<G>(root: GridNode<G>): EditorLayout {
  const inner = (node: GridNode<G>): EditorLayout["groups"] => (node.type === "leaf" ? [{}] : node.children.map(({ node: child, size }) => ({ size, ...(child.type === "branch" && { groups: inner(child) }) })));
  return { orientation: root.type === "branch" && root.orientation === "column" ? 1 : 0, groups: inner(root) };
}

export function startOpenCommands(): void {
  // Lists of commands leave these out: without arguments they do nothing.
  const add = (id: string, title: string, run: (...args: any[]) => unknown) => registerCommand({ id, title, f1: false, run });
  add("vscode.open", t("Open"), open);
  add("vscode.openWith", t("Open With"), async (given: unknown, view: unknown, where?: Where) => {
    const uri = addressOf(given);
    const type = view === undefined || view === null ? OWN_EDITOR : String(view);
    const options = { ...optionsOf(where), type };
    if (uri.scheme === "file") await editors.openFile(uri.fsPath, { ...options, forceText: type === OWN_EDITOR });
    else await editors.openResource(uri, options);
  });
  add("vscode.diff", t("Compare"), (left, right, title, where) => openDiff(left, right, typeof title === "string" ? title : undefined, where));
  add("vscode.changes", t("Show Changes"), (title: unknown, changes: unknown) => {
    if (!Array.isArray(changes)) throw new Error(t("This command needs a list of changes."));
    openSeveral(title, (changes as unknown[][]).map(([label, original, modified]) => ({ label: addressOf(label), original: maybeAddress(original), modified: maybeAddress(modified) })));
  });
  add("_workbench.openMultiDiffEditor", t("Show Changes"), ({ title, resources = [] }: { title?: string; resources?: { originalUri?: unknown; modifiedUri?: unknown }[] }) =>
    openSeveral(title, resources.map(({ originalUri, modifiedUri }) => ({ label: addressOf(modifiedUri ?? originalUri), original: maybeAddress(originalUri), modified: maybeAddress(modifiedUri) }))),
  );
  // Of the page with several changes.
  for (const [id, title, fold] of [["collapseAll", t("Collapse All Diffs"), true], ["expandAll", t("Expand All Diffs"), false]] as const) {
    registerCommand({ id: `multiDiffEditor.${id}`, title, precondition: SEVERAL, run: () => foldChanges(editors.activeEntry.peek()?.input ?? {}, fold) });
  }
  registerCommand({ id: "multiDiffEditor.goToFile", title: t("Open File"), category: t("Changes"), precondition: "twominal.changedFileFocused", run: changedFiles.on(({ label, modified }) => editors.openPlace(modified ?? label, { preview: false })) });
  registerCommand({ id: "twominal.changes.openChanges", title: t("Open Changes"), category: t("Changes"), precondition: "twominal.changedFileFocused", run: changedFiles.on(({ original, modified }) => original && modified && openDiff(original, modified, undefined, { preview: false })) });
  add("vscode.openFolder", t("Open Folder"), async (given?: unknown, options?: boolean | { forceNewWindow?: boolean }) => {
    if (given === undefined || given === null) return executeCommand("workbench.action.files.openFolder");
    const path = addressOf(given).fsPath;
    // The window may load again, which ends the extension that asks.
    if (options === true || (typeof options === "object" && options?.forceNewWindow)) await openPaths([path]);
    else await openTargetHere(path);
  });
  add("vscode.newWindow", t("New Window"), () => newWindow());
  add("vscode.removeFromRecentlyOpened", t("Remove From Recently Opened"), (given) => recentRemove(addressOf(given).fsPath));
  add("vscode.setEditorLayout", t("Set Editor Layout"), (layout: EditorLayout) => {
    if (!layout?.groups?.length) throw new Error(t("A layout needs groups."));
    editors.setLayout(specOf(layout));
  });
  add("vscode.getEditorLayout", t("Get Editor Layout"), () => layoutOf(editors.root.peek()));
  add("revealInExplorer", t("Reveal in Explorer View"), (given?: unknown) => executeCommand("workbench.files.action.showActiveFileInExplorer", given === undefined ? undefined : addressOf(given).fsPath));
  add("workbench.action.openEditorAtIndex", t("Open Editor at Index"), (index: unknown) => {
    const group = editors.activeGroup.peek();
    const entry = typeof index === "number" ? group.editors.peek()[index] : undefined;
    if (entry) group.activate(entry);
  });
}
