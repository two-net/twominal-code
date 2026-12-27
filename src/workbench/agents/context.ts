// What goes along with a message (SRS AP-3): files, folders, selections,
// symbols, terminal output and pictures. Each is kept as it was when the user
// added it, apart from files: the agent reads those itself, or gets the text in
// the editor if it is not saved.

import { signal, type Signal } from "@preact/signals";
import type { ContentPart } from "../../agent-host/protocol/types";
import type { AgentSession } from "../../agent-host/session";
import { fuzzyMatch } from "../../base/filters";
import { t } from "../../base/l10n";
import { timeText } from "../../base/mediaTime";
import { basename, dirname, extname, join } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, fileIndexQuery, readFile, stat } from "../../platform/ipc";
import { editors, inputFile, inputName, inputPath } from "../editor/editors";
import { recentlyOpened } from "../editor/history";
import { notifications } from "../notifications/notifications";
import { workspaceSymbols } from "../quickinput/editorQuickAccess";
import type { TerminalInstance } from "../terminal/terminalInstance";
import { activeTerminal } from "../terminal/terminalService";
import type { ItemIcon } from "../ui/FileIcon";
import { TYPES } from "../ui/pictures";
import { relativeLabel, workspaceFolders } from "../workspace";
import { pagesText } from "./agentText";
import { picture } from "./pictures";

/** 1-based and inclusive. */
export interface Lines {
  start: number;
  end: number;
}

export type Attachment =
  | { kind: "file" | "folder"; path: string }
  /** Part of a file, as it was. `name` is a symbol's. */
  | { kind: "part"; path: string; lines: Lines; text: string; name?: string }
  /** What is selected on pages of a PDF. */
  | { kind: "pages"; path: string; pages: Lines; text: string }
  /** What a video shows at a time, in seconds. */
  | { kind: "frame"; path: string; time: number; mimeType: string; data: string }
  /** What a terminal showed, a file that has no path here, or what another agent handed over. */
  | { kind: "text"; from: "terminal" | "file" | "handoff"; name: string; text: string }
  | { kind: "image"; name: string; mimeType: string; data: string };

/** Longer texts are not sent along: the agent can read a file itself. */
const TEXT_LIMIT = 1024 * 1024;
const TERMINAL_LINES = 200;

// ---- Of a thread ----

const attached = new Map<string, Signal<readonly Attachment[]>>();

/** What will go along with the next message of a thread. */
export function attachmentsOf(thread: Pick<AgentSession, "id">): Signal<readonly Attachment[]> {
  let list = attached.get(thread.id);
  if (!list) {
    list = signal([]);
    attached.set(thread.id, list);
  }
  return list;
}

export function forgetAttachments(keep: ReadonlySet<string>): void {
  for (const id of attached.keys()) if (!keep.has(id)) attached.delete(id);
}

export function attach(thread: Pick<AgentSession, "id">, items: readonly Attachment[]): void {
  const list = attachmentsOf(thread);
  const keys = new Set(list.peek().map(keyOf));
  const added = items.filter((item) => !keys.has(keyOf(item)) && keys.add(keyOf(item)));
  if (added.length) list.value = [...list.peek(), ...added];
}

export function keyOf(item: Attachment): string {
  switch (item.kind) {
    case "file":
    case "folder":
      return item.path;
    case "part":
      return `${item.path}#${item.lines.start}-${item.lines.end}:${item.text}`;
    case "pages":
      return `${item.path}#page=${item.pages.start}-${item.pages.end}:${item.text}`;
    case "frame":
      return `${item.path}#t=${item.time}:${item.data}`;
    default:
      return `${item.kind}:${item.name}:${item.kind === "image" ? item.data : item.text}`;
  }
}

const linesText = ({ start, end }: Lines) => (start === end ? `${start}` : `${start}–${end}`);

export function labelOf(item: Attachment): string {
  switch (item.kind) {
    case "file":
    case "folder":
      return basename(item.path);
    case "part":
      return `${item.name ?? basename(item.path)}:${linesText(item.lines)}`;
    case "pages":
      return `${basename(item.path)}, ${pagesText(item.pages)}`;
    case "frame":
      return `${basename(item.path)}, ${timeText(item.time)}`;
    default:
      return item.name;
  }
}

export function iconOf(item: Attachment): ItemIcon {
  switch (item.kind) {
    case "file":
    case "folder":
      return { path: item.path, kind: item.kind };
    case "part":
      return item.name ? "symbol-method" : "selection";
    case "pages":
      return "selection";
    case "text":
      return { terminal: "terminal", file: "file", handoff: "note" }[item.from];
    case "image":
    case "frame":
      return "file-media";
  }
}

// ---- For the agent ----

const uriOf = (path: string) => monaco.Uri.file(path).toString();

/** `place` is where the file is for the agent, if it has a worktree of its own. */
export function partOf(item: Attachment, place = "path" in item ? item.path : ""): ContentPart {
  switch (item.kind) {
    case "file": {
      const file = textFiles.get(item.path);
      // What is on disk is not what the user sees.
      if (file?.dirty.peek()) return { type: "resource", uri: uriOf(place), text: file.model.getValue(monaco.editor.EndOfLinePreference.LF) };
      return { type: "link", uri: uriOf(place), name: basename(item.path) };
    }
    case "folder":
      return { type: "link", uri: `${uriOf(place)}/`, name: `${basename(item.path)}/` };
    case "part":
      return { type: "resource", uri: `${uriOf(place)}#L${item.lines.start}-L${item.lines.end}`, text: item.text };
    case "pages": {
      const { start, end } = item.pages;
      return { type: "resource", uri: `${uriOf(place)}#page=${start === end ? start : `${start}-${end}`}`, text: item.text };
    }
    case "text":
      return { type: "resource", uri: `${item.from === "terminal" ? "terminal" : "attachment"}:///${encodeURIComponent(item.name)}`, text: item.text };
    case "image":
    case "frame":
      return { type: "image", mimeType: item.mimeType, data: item.data };
  }
}

/** A picture cannot say what it is of, so with one from a video goes where that is. */
export function partsOf(item: Attachment, place?: string): ContentPart[] {
  if (item.kind !== "frame") return [partOf(item, place)];
  // Cut off, not rounded: the next picture could begin there.
  const time = Math.floor(item.time * 1000) / 1000;
  return [partOf(item), { type: "link", uri: `${uriOf(place ?? item.path)}#t=${time}`, name: t("{0} at {1}", basename(item.path), timeText(item.time)) }];
}

// ---- Where it comes from ----

/** What is selected in the active editor. */
export function selectionAttachment(): Attachment | undefined {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  const input = editors.activeInput;
  if (input?.kind === "custom" && input.selection) {
    const [selected, path] = [input.selection(), inputPath(input)];
    if (!selected?.text.trim()) return undefined;
    return path === undefined ? { kind: "text", from: "file", name: inputName(input), text: selected.text } : { kind: "pages", path, ...selected };
  }
  if (!model || !input || !selection || selection.isEmpty()) return undefined;
  const text = model.getValueInRange(selection, monaco.editor.EndOfLinePreference.LF);
  const path = inputPath(input);
  // A selection that ends at the start of a line does not have that line.
  const end = selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber ? selection.endLineNumber - 1 : selection.endLineNumber;
  return path === undefined ? { kind: "text", from: "file", name: inputName(input), text } : { kind: "part", path, lines: { start: selection.startLineNumber, end }, text };
}

/** What the video in the active editor shows. */
export async function frameAttachment(): Promise<Attachment | undefined> {
  const input = editors.activeInput;
  const path = input && inputPath(input);
  if (input?.kind !== "custom" || path === undefined) return undefined;
  const shown = await input.frame?.();
  return shown && { kind: "frame", path, time: shown.time, ...(await picture(shown.picture)) };
}

/** The file in the active editor; the text of one that was never saved. */
export function activeFileAttachment(): Attachment | undefined {
  const input = editors.activeInput;
  if (!input) return undefined;
  const path = inputPath(input);
  if (path !== undefined) return { kind: "file", path };
  const file = inputFile(input);
  return file && { kind: "text", from: "file", name: inputName(input), text: file.model.getValue(monaco.editor.EndOfLinePreference.LF) };
}

/** What is selected in a terminal, or the last it showed. */
export function terminalAttachment(instance: TerminalInstance | undefined = activeTerminal.peek()): Attachment | undefined {
  if (!instance) return undefined;
  const { xterm } = instance;
  const text = xterm.hasSelection() ? xterm.getSelection() : lastLines(xterm.buffer.active);
  return text.trim() ? { kind: "text", from: "terminal", name: instance.title.peek(), text } : undefined;
}

function lastLines(buffer: TerminalInstance["xterm"]["buffer"]["active"]): string {
  const lines: string[] = [];
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(!buffer.getLine(row + 1)?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return lines.slice(-TERMINAL_LINES).join("\n");
}

export async function pathAttachments(paths: readonly string[]): Promise<Attachment[]> {
  const found = await Promise.all(
    paths.map(async (path): Promise<Attachment | undefined> => {
      const info = await stat(path).catch(() => undefined);
      return info && { kind: info.kind === "directory" ? "folder" : "file", path };
    }),
  );
  return found.filter((item) => item !== undefined);
}

export const isPicture = ({ type }: File): boolean => type.startsWith("image/") && type !== "image/svg+xml";

/** The pictures among files, for where the page gets only their paths (Linux). */
export async function picturesAt(paths: readonly string[]): Promise<File[]> {
  const found = await Promise.all(
    paths.map(async (path) => {
      const type = TYPES[extname(path).toLowerCase()];
      const bytes = type && (await readFile(path).catch(() => undefined));
      return bytes ? new File([bytes as BlobPart], basename(path), { type }) : undefined;
    }),
  );
  return found.filter((file) => file !== undefined).filter(isPicture);
}

/** Pictures and texts that were dropped or pasted. The system says only what is in them, not where they are. */
export async function droppedAttachments(files: readonly File[]): Promise<Attachment[]> {
  const items: Attachment[] = [];
  for (const file of files) {
    try {
      if (isPicture(file)) {
        items.push({ kind: "image", name: file.name || t("Picture"), ...(await picture(file)) });
        continue;
      }
      if (file.size > TEXT_LIMIT) throw new Error(t("it is larger than 1 MB. Copy it into the project to let the agent read it."));
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.includes(0)) throw new Error(t("it is neither text nor a picture."));
      items.push({ kind: "text", from: "file", name: file.name, text: new TextDecoder().decode(bytes) });
    } catch (error) {
      notifications.warn(file.name ? t("Cannot add {0}: {1}", file.name, errorMessage(error)) : t("Cannot add the picture: {0}", errorMessage(error)));
    }
  }
  return items;
}

// ---- Mentions ----

export interface Mention {
  attachment: Attachment;
  label: string;
  description: string;
  icon: ItemIcon;
}

const FILES = 20;
const SHOWN = 30;

function mentionOf(path: string, kind: "file" | "folder" = "file"): Mention {
  const around = dirname(path);
  const top = workspaceFolders.peek().some((folder) => folder.path === around);
  return { attachment: { kind, path }, label: basename(path), description: top ? "" : relativeLabel(around), icon: { path, kind } };
}

/** What `@` can mean, best first. */
export async function findMentions(query: string): Promise<Mention[]> {
  const found: { mention: Mention; score: number }[] = [];
  const add = (mention: Mention, name: string, weight = 0) => {
    const match = query ? fuzzyMatch(query, name) : { score: 0 };
    if (match) found.push({ mention, score: match.score + weight });
  };
  const selection = selectionAttachment();
  if (selection) add({ attachment: selection, label: t("Selection"), description: labelOf(selection), icon: "selection" }, "selection");
  const terminal = terminalAttachment();
  if (terminal) add({ attachment: terminal, label: t("Terminal"), description: activeTerminal.peek()?.hasSelection.peek() ? t("What is selected in it") : t("Its last output"), icon: "terminal" }, "terminal");

  if (!query) {
    const open = editors.groups.peek().flatMap((group) => group.mru.map((entry) => inputPath(entry.input)));
    const paths = new Set([...open, ...recentlyOpened.peek()].filter((path) => path !== undefined));
    return [...found.map(({ mention }) => mention), ...[...paths].slice(0, FILES).map((path) => mentionOf(path))];
  }

  const folders = workspaceFolders.peek();
  const [indexed, symbols] = await Promise.all([
    Promise.all(folders.map((folder) => fileIndexQuery(folder.path, query, FILES).then(({ matches }) => matches.map((match) => ({ root: folder.path, path: match.path })), () => []))),
    workspaceSymbols(query).catch(() => []),
  ]);
  const inside = new Set<string>();
  for (const { root, path } of indexed.flat()) {
    const file = join(root, path);
    add(mentionOf(file), basename(file), 1);
    // The index has only files, so folders are found on the way to them.
    for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
      const folder = path.slice(0, end);
      const full = join(root, folder);
      if (inside.has(full)) break;
      inside.add(full);
      add(mentionOf(full, "folder"), basename(full), 1);
    }
    // Found by its folders: the name alone does not match.
    if (!fuzzyMatch(query, basename(file))) found.push({ mention: mentionOf(file), score: -1 });
  }
  for (const symbol of symbols.slice(0, SHOWN)) {
    const path = symbol.uri.scheme === "file" ? symbol.uri.fsPath : undefined;
    const model = path === undefined ? undefined : textFiles.get(path)?.model;
    if (path === undefined || !model) continue;
    const { startLineNumber: start, endLineNumber: end } = symbol.extent ?? symbol.range;
    const text = model.getValueInRange(new monaco.Range(start, 1, end, model.getLineMaxColumn(end)), monaco.editor.EndOfLinePreference.LF);
    add({ attachment: { kind: "part", path, lines: { start, end }, text, name: symbol.name }, label: symbol.name, description: relativeLabel(path), icon: symbol.icon }, symbol.name);
  }
  return found
    .sort((a, b) => b.score - a.score)
    .slice(0, SHOWN)
    .map(({ mention }) => mention);
}
