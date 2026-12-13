// What the Timeline view shows: what has happened to a file or a folder, or
// in the whole workspace, newest first. It comes from several sources. Git
// is the app's own (gitTimeline.ts), and extensions have others (SRS EXT-6).
// Each of them gives a page at a time, and the view puts them together.

import { computed, effect, signal, untracked } from "@preact/signals";
import type { Disposable } from "../../base/event";
import { monaco } from "../../editor-core/monaco";
import { errorMessage, type GitFileCommit } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { configuration } from "../config/configuration";
import { editors, inputResource } from "../editor/editors";
import { mainLog } from "../output/output";
import type { GitResource } from "../scm/gitModel";
import type { Repository } from "../scm/repository";
import { workspaceMemento } from "../session/session";
import type { ItemIcon } from "../ui/FileIcon";
import type { HoverText } from "../ui/hover";
import { TreeModel } from "../ui/treeModel";
import { shownPanes } from "../views/paneRegistry";

export const VIEW = "timeline";

/** What every item has: its name within its source, and when it was. */
interface Entry {
  id: string;
  time: number;
}
export type SourceItem = Entry &
  (
    | { kind: "commit"; repository: Repository; commit: GitFileCommit }
    | { kind: "change"; repository: Repository; change: GitResource }
    | {
        /** Of an extension. */
        kind: "other";
        label: string;
        /** It has its name from this file, and shows its state too. */
        alike?: monaco.Uri;
        description?: string;
        tooltip?: HoverText;
        icon: ItemIcon;
        /** What the file was then. */
        resource?: monaco.Uri;
        /** The menu's `timelineItem`. */
        context?: string;
        spoken?: string;
        /** What commands of the menu get. */
        argument: unknown;
        open?(): Promise<void>;
      }
  );
export type TimelineItem = (SourceItem & { source: TimelineSource }) | { id: "more"; kind: "more" };

export interface TimelinePage {
  items: readonly SourceItem[];
  /** There are older ones: what `read` has to be given for them. */
  cursor?: string;
  /** Nobody needs the items any more. */
  release?(): void;
}
export interface TimelineRequest {
  cursor?: string;
  limit: number;
  /** The user wants to know what is new. */
  again: boolean;
}
export interface TimelineSource {
  readonly id: string;
  readonly label: string;
  /** The schemes of the addresses that it knows something about; "*" is any. Without them it is about the whole workspace. */
  readonly schemes?: readonly string[];
  /** Whether it knows something about folders, not only about files. */
  readonly folders?: boolean;
  /** Newest first. */
  read(of: monaco.Uri | undefined, request: TimelineRequest, token: monaco.CancellationToken): Promise<TimelinePage | undefined>;
}

export interface Timeline {
  /** Without it, it is that of the workspace. */
  resource: monaco.Uri | undefined;
  items: readonly TimelineItem[];
}

/** What the view shows, or why it shows nothing. */
export const timeline = signal<Timeline | undefined>(undefined);
export const reading = signal(0);
/** Whether another file in the editor gets its timeline shown, or the one that is there stays. */
export const following = signal(true);
/** The file or folder that it is for. */
export const target = signal<monaco.Uri | undefined>(undefined);
/** It is for the workspace instead. */
export const forWorkspace = signal(false);

// ---- Sources ----

export const sources = signal<readonly TimelineSource[]>([]);
/** An extension has one, and starts when the view is seen. */
export const awaitsTimeline = signal(false);
export const hasWorkspaceSource = computed(() => sources.value.some(({ schemes }) => !schemes));

export function addTimelineSource(source: TimelineSource): Disposable {
  sources.value = [...sources.peek(), source];
  return { dispose: () => void (sources.value = sources.peek().filter((one) => one !== source)) };
}

/** A file at a commit is no other file: whoever knows about any address is not asked about it. */
const isPast = (uri: monaco.Uri) => uri.scheme === "git";
const knows = ({ schemes }: TimelineSource, uri: monaco.Uri): boolean => !!schemes && (schemes.includes(uri.scheme) || (schemes.includes("*") && !isPast(uri)));

/** Whether anything could be known about this. */
export const hasTimeline = (uri: monaco.Uri, folder = false): boolean => sources.value.some((source) => knows(source, uri) && (!folder || !!source.folders));

const HIDDEN_KEY = "timeline.hiddenSources";
/** Sources that the user does not want to see, by their ids. */
export const hiddenSources = signal<readonly string[]>([]);
export function toggleSource(id: string): void {
  const hidden = hiddenSources.peek();
  hiddenSources.value = hidden.includes(id) ? hidden.filter((one) => one !== id) : [...hidden, id];
  workspaceMemento.set(HIDDEN_KEY, hiddenSources.peek());
}

/** Those that are asked now. */
const asked = (): TimelineSource[] => {
  const uri = target.peek();
  const shown = sources.peek().filter(({ id }) => !hiddenSources.peek().includes(id));
  return shown.filter((source) => (forWorkspace.peek() ? !source.schemes : !!uri && knows(source, uri)));
};

// ---- Putting them together ----

/** What a source has said so far. */
interface Page {
  items: readonly SourceItem[];
  cursor: string | undefined;
  /** How many it was asked for. */
  limit: number;
  release(): void;
}
const pages = new Map<TimelineSource, Page>();

/**
 * All of them by time. Each source keeps its own order. Where one with more to
 * come has nothing left, it ends: what comes next is not known yet. `waiting`
 * are the sources that it ends for.
 */
export function mergePages(all: ReadonlyMap<TimelineSource, Pick<Page, "items" | "cursor">>): { items: TimelineItem[]; waiting: TimelineSource[] } {
  const lists = [...all].map(([source, page]) => ({ source, page, at: 0 }));
  const items: TimelineItem[] = [];
  for (;;) {
    const waiting = lists.filter(({ page, at }) => at === page.items.length && page.cursor !== undefined).map(({ source }) => source);
    if (waiting.length) return { items, waiting };
    let next: (typeof lists)[number] | undefined;
    for (const list of lists) if (list.at < list.page.items.length && (!next || list.page.items[list.at]!.time > next.page.items[next.at]!.time)) next = list;
    if (!next) return { items, waiting: [] };
    items.push({ ...next.page.items[next.at++]!, source: next.source });
  }
}

const pageSize = () => Math.max(1, settingValue<number>("timeline.pageSize", 50));
const keyOf = (item: TimelineItem) => (item.kind === "more" ? item.id : `${item.source.schemes ? "" : "workspace "}${item.source.id} ${item.id}`);
export const model = new TreeModel<TimelineItem>({ children: async (parent) => (parent ? [] : (timeline.peek()?.items ?? [])), idOf: keyOf, stateOf: () => "leaf" });

/** The sources whose older items the last row would read. */
let waiting: TimelineSource[] = [];
/** What is being asked. Only the last question to a source counts. */
const questions = new Map<TimelineSource, monaco.CancellationTokenSource>();
function cancel(source: TimelineSource): void {
  questions.get(source)?.cancel();
  questions.delete(source);
}
/** Counts what the view was about. */
let subject = 0;

async function show(): Promise<void> {
  // By the order of the sources, not of their answers: that decides between two of the same time.
  const merged = mergePages(new Map(asked().flatMap((source) => (pages.has(source) ? [[source, pages.get(source)!] as const] : []))));
  waiting = merged.waiting;
  timeline.value = forWorkspace.peek() || target.peek() ? { resource: forWorkspace.peek() ? undefined : target.peek(), items: waiting.length ? [...merged.items, { id: "more", kind: "more" }] : merged.items } : undefined;
  await model.refresh();
}

/** Asks one source and shows what it says: a slow one holds up nobody else, and if one fails, the others still count. */
async function ask(source: TimelineSource, request: TimelineRequest): Promise<void> {
  cancel(source);
  const question = new monaco.CancellationTokenSource();
  questions.set(source, question);
  let page: TimelinePage | undefined;
  reading.value++;
  try {
    page = await source.read(forWorkspace.peek() ? undefined : target.peek(), request, question.token);
  } catch (error) {
    if (!question.token.isCancellationRequested) mainLog.warn(`Cannot read the timeline of ${source.label}: ${errorMessage(error)}`);
  } finally {
    reading.value--;
  }
  if (questions.get(source) !== question) {
    page?.release?.();
    return;
  }
  questions.delete(source);
  question.dispose();
  const before = pages.get(source);
  const { items = [], cursor } = page ?? {};
  if (request.cursor === undefined || !before) {
    pages.set(source, { items, cursor, limit: request.limit, release: () => page?.release?.() });
    await show();
    before?.release();
    return;
  }
  // What has come since moves the older ones down, so some are there already.
  const known = new Set(before.items.map(({ id }) => id));
  const release = () => {
    before.release();
    page?.release?.();
  };
  pages.set(source, { items: [...before.items, ...items.filter(({ id }) => !known.has(id))], cursor, limit: before.limit + request.limit, release });
  await show();
}

/** Asks about something else than before. */
async function start(): Promise<void> {
  const own = ++subject;
  [...questions.keys()].forEach(cancel);
  const before = [...pages.values()];
  pages.clear();
  await Promise.all(asked().map((source) => ask(source, { limit: pageSize(), again: false })));
  // What was there before stays until there is something else.
  if (own === subject && !pages.size) await show();
  for (const page of before) page.release();
}

/** Asks about the same again. As much is read as is there, so that nothing goes away under the user. */
async function update(which: readonly TimelineSource[], again = false): Promise<void> {
  await Promise.all(which.map((source) => {
    const page = pages.get(source);
    return ask(source, { limit: Math.max(pageSize(), page?.limit ?? 0, page?.items.filter(({ kind }) => kind !== "change").length ?? 0), again });
  }));
}

/** Other sources than before are there, or are to be seen. */
async function followSources(): Promise<void> {
  const all = asked();
  const gone = [...pages].filter(([source]) => !all.includes(source));
  for (const source of questions.keys()) if (!all.includes(source)) cancel(source);
  for (const [source] of gone) pages.delete(source);
  if (gone.length) await show();
  for (const [, page] of gone) page.release();
  await update(all.filter((source) => !pages.has(source) && !questions.has(source)));
}

export const refresh = (): Promise<void> => update(asked(), true);

/** Reads older ones, and goes to the first of them. */
export async function readMore(): Promise<void> {
  const own = subject;
  const shown = (timeline.peek()?.items.length ?? 1) - 1;
  await Promise.all(waiting.map((source) => ask(source, { cursor: pages.get(source)?.cursor, limit: pageSize(), again: false })));
  if (own === subject) model.focus(model.rows()[shown]);
}

const visible = computed(() => shownPanes.value.has(VIEW));

/** A source has something new, about these or about all. */
export function sourceChanged(source: TimelineSource, uris?: readonly monaco.Uri[]): void {
  if (!visible.peek() || !asked().includes(source)) return;
  const uri = target.peek()?.toString();
  if (forWorkspace.peek() || !uris || uris.some((one) => one.toString() === uri)) void update([source]);
}

// ---- What it is for ----

const activeResource = (): monaco.Uri | undefined => {
  const input = editors.activeEntry.value?.input;
  const uri = input && inputResource(input);
  if (!uri || uri.scheme === "file") return uri;
  return !isPast(uri) && sources.value.some((source) => knows(source, uri)) ? uri : undefined;
};

/** The same address again is no reason to start over. */
function aim(uri: monaco.Uri): void {
  if (uri.toString() !== target.peek()?.toString()) target.value = uri;
}

/** Shows the timeline of a file, also while another one is in the editor. */
export function showTimeline(uri: monaco.Uri): void {
  forWorkspace.value = false;
  following.value = uri.toString() === activeResource()?.toString();
  aim(uri);
}

export function followTimeline(): void {
  hiddenSources.value = workspaceMemento.get<string[]>(HIDDEN_KEY) ?? [];
  effect(() => {
    const uri = activeResource();
    // A page that is no file leaves what is there.
    if (following.value && uri) aim(uri);
  });
  effect(() => {
    if (!hasWorkspaceSource.value) forWorkspace.value = false;
  });
  // Only what is on the screen is read.
  effect(() => {
    void [target.value, forWorkspace.value, configuration.version.value];
    if (visible.value) untracked(() => void start());
  });
  effect(() => {
    void [sources.value, hiddenSources.value];
    if (visible.peek()) untracked(() => void followSources());
  });
}
