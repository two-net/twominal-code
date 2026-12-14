// Finds out what an agent did to files (SRS AP-4). Agents write in three ways:
//
// - through this app, which then knows both texts (also with a tool that an
//   extension has for agents);
// - with tools of their own, which they ask for or tell about: the files are
//   read before the request is answered, and again when the tool call ends;
// - with commands, which say nothing of files: in a Git repository, the
//   working copy is compared with how it was before.
//
// What the user saves meanwhile, and what other threads write, is kept apart
// by `KnownTexts`: a change counts from the text a file was last known to have.

import { isEqualOrParent, join, relative } from "../base/paths";
import type { FileText } from "../base/lines";
import { comparableText, NotAFileError, NotComparableError, presentText, rereadText, type DiskText } from "../editor-core/workspaceEdit";
import { errorMessage, gitRoot, gitSnapshot, gitSnapshotChanges, gitSnapshotDrop, gitSnapshotShow, isPlatformError, stat, type GitSnapshot } from "../platform/ipc";
import type { ChangeLog, FileStep } from "./changes";

/** A file at one moment: its text, null if there was none, or a mark of a content that is not kept. */
export type Version = DiskText | null | { mark: string };

const crlfOf = (version: Version): boolean => version !== null && "crlf" in version && version.crlf;
const textOf = (version: Version): FileText | undefined => (version === null ? null : "text" in version ? version.text : undefined);

function same(a: Version, b: Version): boolean {
  if (a === null || b === null) return a === b;
  if ("text" in a && "text" in b) return a.text === b.text;
  return "mark" in a && "mark" in b && a.mark === b.mark;
}

/** What was last seen in each file, by whoever wrote it. All threads share it. */
export class KnownTexts {
  private readonly versions = new Map<string, { at: number; version: Version }>();
  private clock = 0;
  private turns = 0;

  now(): number {
    return this.clock;
  }

  /** Only what happens while a turn runs matters. */
  turnBegins(): void {
    this.turns++;
  }

  turnEnds(): void {
    if (--this.turns === 0) this.versions.clear();
  }

  note(path: string, version: Version): void {
    if (this.turns > 0) this.versions.set(path, { at: ++this.clock, version });
  }

  /** What was put into the file after the moment `at`, if it is known. */
  since(path: string, at: number): Version | undefined {
    const known = this.versions.get(path);
    return known && known.at > at ? known.version : undefined;
  }
}

/** One part of a file that a tool call says it replaces, or all of it. */
export interface ToldDiff {
  path: string;
  oldText: string | null;
  newText: string;
}

const plain = (text: string) => text.replace(/\r\n?/g, "\n");

/** The text before some diffs were made, if it can be told from them. Undefined if not. */
export function textBefore(after: FileText, diffs: readonly Pick<ToldDiff, "oldText" | "newText">[]): FileText | undefined {
  let text = after;
  for (const diff of [...diffs].reverse()) {
    const added = plain(diff.newText);
    if (text === null) return undefined;
    if (text === added) {
      text = diff.oldText === null ? null : plain(diff.oldText);
      continue;
    }
    const at = added ? text.indexOf(added) : -1;
    // A part is only known by what is in it.
    if (diff.oldText === null || at < 0 || text.indexOf(added, at + 1) >= 0) return undefined;
    text = text.slice(0, at) + plain(diff.oldText) + text.slice(at + added.length);
  }
  return text;
}

/** Past this many files of one command, such as a checkout of another branch, texts are not kept. */
const KEPT_FILES_LIMIT = 1000;
const READS_AT_ONCE = 8;
/** A prompt waits this long for a large working copy to be looked at. */
const BEGIN_LIMIT = 2000;
/** How long an agent may take to tell of an edit it has made. */
const MOMENT = 50;

interface Repository {
  root: string;
  store: string;
  /** The last look at it, and when that was. */
  last?: { snapshot: GitSnapshot; at: number };
}

export interface RecorderServices {
  /** The Git program, if there is one and the user wants it used. */
  git(): Promise<string | undefined>;
  roots(): readonly string[];
  log(line: string): void;
  /** Changes were found, the last one last. */
  found?(steps: readonly FileStep[]): void;
}

/** A file as it was when a tool call was heard of. `sure`: the call waited for it to be read. */
interface Seen {
  version: Version;
  at: number;
  sure: boolean;
}

/** What a tool call that is done says of itself. */
interface Told {
  files: readonly string[];
  diffs: readonly ToldDiff[];
}

export class ChangeRecorder {
  /** The files of tool calls before they ran. */
  private readonly seen = new Map<string, Map<string, Seen>>();
  /** Tool calls that are done and not looked at yet, in order. */
  private readonly waiting: Promise<Told>[] = [];
  private readonly reading = new Map<string, Promise<unknown>>();
  private repositories: Promise<Repository[]> | undefined;
  private git: string | undefined;
  /** The turn that runs, or ran last. */
  private turn: string | undefined;
  private running = false;
  private turnAt = 0;
  private begun: Promise<void> = Promise.resolve();
  private work: Promise<void> = Promise.resolve();
  private compareWaits = false;

  constructor(
    /** Unique among all threads that run. */
    private readonly id: string,
    private readonly changes: ChangeLog,
    private readonly known: KnownTexts,
    private readonly services: RecorderServices,
  ) {}

  /** Everything seen so far is recorded. */
  async settled(): Promise<void> {
    await this.begun;
    for (let work = this.work; ; work = this.work) {
      await work;
      if (work === this.work) return;
    }
  }

  /** One after the other: each step builds on the texts of the one before. */
  private queue(work: () => Promise<void>): Promise<void> {
    this.work = this.work.then(work).catch((error: unknown) => this.services.log(`Cannot see what changed: ${errorMessage(error)}`));
    return this.work;
  }

  // ---- Turns ----

  /** Call before the agent hears of the prompt. Resolves when it may, at the latest after a moment. */
  async begin(turn: string): Promise<void> {
    await this.settled();
    this.turn = turn;
    this.running = true;
    this.known.turnBegins();
    this.turnAt = this.known.now();
    this.begun = this.look();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.begun, new Promise<void>((resolve) => (timer = setTimeout(resolve, BEGIN_LIMIT)))]);
    clearTimeout(timer);
  }

  /** Resolves when the files may be changed. Await it before allowing anything. */
  async ready(): Promise<void> {
    await this.begun;
  }

  /** The turn is over. `acted` is whether the agent did anything but talk. */
  end(acted: boolean): void {
    if (!this.running) return;
    if (acted) this.compare();
    this.running = false;
    void this.queue(async () => {
      this.seen.clear();
      this.reading.clear();
      this.known.turnEnds();
    });
  }

  /** The agent has ended. The next begins anew. */
  close(): void {
    void this.queue(async () => {
      const repositories = (await this.repositories) ?? [];
      this.repositories = undefined;
      for (const { store } of repositories) await gitSnapshotDrop(store).catch(() => undefined);
    });
  }

  // ---- Files ----

  private async read(path: string): Promise<Version | undefined> {
    try {
      return await rereadText(path);
    } catch (error) {
      if (error instanceof NotAFileError) return undefined;
      const info = error instanceof NotComparableError ? await stat(path).catch(() => undefined) : undefined;
      return { mark: info ? `${info.size}-${info.mtime}` : "?" };
    }
  }

  /**
   * Reads the files of a tool call before it changes them. `asked`: it waits
   * for an answer, so this is sure to be in time. Else it may be too late.
   */
  before(toolCallId: string, files: Promise<readonly string[]>, asked: boolean): Promise<void> {
    const work = this.readBefore(toolCallId, files, asked);
    const reading = Promise.all([this.reading.get(toolCallId), work.catch(() => undefined)]);
    this.reading.set(toolCallId, reading);
    return work;
  }

  private async readBefore(toolCallId: string, named: Promise<readonly string[]>, asked: boolean): Promise<void> {
    const files = await named;
    if (asked) await this.settled();
    const call = this.seen.get(toolCallId) ?? new Map<string, Seen>();
    this.seen.set(toolCallId, call);
    await Promise.all(
      files.map(async (path) => {
        if (call.has(path) && !asked) return;
        const at = this.known.now();
        const version = await this.read(path);
        if (version !== undefined && (asked || !call.has(path))) call.set(path, { version, at, sure: asked });
      }),
    );
  }

  /** This app wrote a file for the agent. `before` has to be read when all is `settled`. */
  wrote(path: string, before: Version, after: FileText): void {
    const turn = this.turn;
    if (turn === undefined) return;
    const version = after === null ? null : { text: after, crlf: crlfOf(before) };
    this.known.note(path, version);
    this.add(turn, [stepOf(path, before, version)]);
  }

  /**
   * This app is about to change these files for the agent in a way of its own.
   * What this gives is to be called when that is done: it records what has
   * become of them, and gives the paths of those that are another now.
   */
  async watch(paths: readonly string[]): Promise<() => Promise<string[]>> {
    const turn = this.turn;
    await this.settled();
    const before = await Promise.all([...new Set(paths)].map(async (path) => ({ path, was: await this.present(path) })));
    return async () => {
      const steps: FileStep[] = [];
      for (const { path, was } of before) {
        const now = await this.present(path);
        // A folder: what is in it is found in the working copy.
        if (was === undefined || now === undefined || same(was, now)) continue;
        this.known.note(path, now);
        steps.push(stepOf(path, was, now));
      }
      if (turn !== undefined) this.add(turn, steps);
      return steps.map(({ path }) => path);
    };
  }

  /** As `read`, but with what the user has not saved: that is not the agent's doing. */
  private async present(path: string): Promise<Version | undefined> {
    const onDisk = await this.read(path);
    if (onDisk === undefined || (onDisk !== null && "mark" in onDisk)) return onDisk;
    const text = await presentText(path);
    return text === null ? null : { text, crlf: crlfOf(onDisk) };
  }

  /** A tool call is done. Its diffs help if nobody knew of it before. */
  ended(toolCallId: string, told: Promise<Told>): void {
    const turn = this.turn;
    if (turn === undefined) return;
    this.waiting.push(told.catch(() => ({ files: [], diffs: [] })));
    void this.queue(async () => {
      void this.waiting.shift();
      const { files, diffs } = await told;
      await this.begun;
      await this.reading.get(toolCallId);
      this.reading.delete(toolCallId);
      const call = this.seen.get(toolCallId);
      this.seen.delete(toolCallId);
      const steps: FileStep[] = [];
      for (const path of new Set([...files, ...(call?.keys() ?? [])])) {
        let after = await this.read(path);
        if (after === undefined) continue;
        const seen = call?.get(path);
        // Someone wrote it since, maybe this call through this app.
        const known = this.known.since(path, seen?.sure ? seen.at : this.turnAt);
        // An agent that does not ask may have made this change, and the next ones, before the file was read.
        let before = known ?? (seen?.sure ? seen.version : ((await this.lastLook(path)) ?? seen?.version));
        if (before === undefined || same(before, after)) {
          if (seen?.sure && known === undefined) continue;
          const mine = diffs.filter((diff) => diff.path === path);
          if (!mine.length || (known !== undefined && !this.missed(turn, path, mine))) continue;
          // The next edits can be in the file already: they are taken back together, as far as they are heard of.
          if (known === undefined) await new Promise((resolve) => setTimeout(resolve, MOMENT));
          const later = (await Promise.all(this.waiting)).flatMap((next) => next.diffs.filter((diff) => diff.path === path));
          if (later.length) after = (await this.read(path)) ?? after;
          const text: FileText | undefined = after === null || "text" in after ? (textBefore(after?.text ?? null, [...mine, ...later]) ?? textBefore(after?.text ?? null, mine)) : undefined;
          // Else the look at the working copy may find it.
          if (text === undefined) continue;
          before = text === null ? null : { text, crlf: crlfOf(after) };
        }
        if (same(before, after)) continue;
        this.known.note(path, after);
        steps.push(stepOf(path, before, after));
      }
      this.add(turn, steps);
    });
  }

  /** Whether what a tool call says it wrote was taken for what had been there before the turn. */
  private missed(turn: string, path: string, diffs: readonly ToldDiff[]): boolean {
    const first = this.changes.turns
      .peek()
      .get(turn)
      ?.files.find((file) => file.path === path)?.steps[0]?.before;
    return first !== undefined && first !== null && textBefore(first, diffs) !== undefined;
  }

  /** The file when its repository was last looked at, if it was in there. */
  private async lastLook(path: string): Promise<Version | undefined> {
    const around = ((await this.repositories) ?? []).filter(({ root, last }) => last && isEqualOrParent(path, root));
    const repository = around.sort((a, b) => b.root.length - a.root.length)[0];
    const inside = repository && relative(repository.root, path);
    if (!this.git || !repository?.last || !inside) return undefined;
    try {
      return comparableText(await gitSnapshotShow(this.git, repository.root, repository.store, repository.last.snapshot, inside), path);
    } catch (error) {
      if (error instanceof NotComparableError) return { mark: "before" };
      if (isPlatformError(error)) return undefined;
      throw error;
    }
  }

  /** Something ended that may have changed any file. */
  compare(): void {
    const turn = this.turn;
    if (turn === undefined || !this.running || this.compareWaits) return;
    this.compareWaits = true;
    void this.queue(async () => {
      this.compareWaits = false;
      await this.begun;
      for (const repository of (await this.repositories) ?? []) await this.compareRepository(turn, repository);
    });
  }

  private add(turn: string, steps: readonly FileStep[]): void {
    if (!steps.length) return;
    this.changes.record(turn, steps);
    this.services.found?.(steps);
  }

  // ---- The working copy ----

  /** How every repository is now, for `compare`. */
  private async look(): Promise<void> {
    try {
      this.git = await this.services.git();
      if (!this.git) return;
      this.repositories ??= this.find(this.git);
      await Promise.all(
        (await this.repositories).map(async (repository) => {
          delete repository.last;
          const at = this.known.now();
          repository.last = { snapshot: await gitSnapshot(this.git!, repository.root, repository.store), at };
        }),
      );
    } catch (error) {
      this.services.log(`What commands change in this turn cannot be seen: ${errorMessage(error)}`);
    }
  }

  private async find(git: string): Promise<Repository[]> {
    const roots = await Promise.all(this.services.roots().map((folder) => gitRoot(git, folder).catch(() => null)));
    return [...new Set(roots.filter((root) => root !== null))].map((root, index) => ({ root, store: `${this.id}-${index}` }));
  }

  private async compareRepository(turn: string, repository: Repository): Promise<void> {
    const { last, root, store } = repository;
    const git = this.git;
    if (!last || !git) return;
    const at = this.known.now();
    const snapshot = await gitSnapshot(git, root, store);
    const roots = this.services.roots();
    const found = (await gitSnapshotChanges(git, root, store, last.snapshot, snapshot))
      .map((change) => ({ ...change, file: join(root, change.path) }))
      .filter(({ file }) => roots.some((folder) => isEqualOrParent(file, folder)));
    repository.last = { snapshot, at };
    const steps: FileStep[] = [];
    let next = 0;
    const reader = async () => {
      while (next < found.length) {
        const index = next++;
        const { file, path, kind, kept } = found[index];
        const readable = kept && index < KEPT_FILES_LIMIT;
        const after = readable ? await this.read(file) : kind === "deleted" ? null : { mark: "?" };
        if (after === undefined) continue;
        const known = this.known.since(file, last.at);
        if (known !== undefined && (same(known, after) || !readable)) continue;
        const before = known ?? (kind === "added" ? null : readable ? await this.show(git, repository, last.snapshot, path, file) : { mark: "?" });
        if (known === undefined && same(before, after)) continue;
        this.known.note(file, after);
        steps.push(stepOf(file, before, after));
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, reader));
    this.add(turn, steps.sort((a, b) => (a.path < b.path ? -1 : 1)));
  }

  private async show(git: string, repository: Repository, snapshot: GitSnapshot, path: string, file: string): Promise<Version> {
    try {
      return comparableText(await gitSnapshotShow(git, repository.root, repository.store, snapshot, path), file);
    } catch (error) {
      if (!(error instanceof NotComparableError) && !isPlatformError(error)) throw error;
      return { mark: "before" };
    }
  }
}

function stepOf(path: string, before: Version, after: Version): FileStep {
  const [from, to] = [textOf(before), textOf(after)];
  if (from === undefined || to === undefined) return { path, before: null, after: null, opaque: true };
  return { path, before: from, after: to, crlf: crlfOf(before) };
}
