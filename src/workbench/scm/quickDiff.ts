// Change bars in the editor gutter (VS Code's quick diff): each open file in
// the repository against its index version, kept current as you type. For a
// file outside of Git, an extension may know what it was.

import { effect, untracked } from "@preact/signals";
import { isEqualOrParent } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { textBytes } from "../../editor-core/textBytes";
import { textFiles } from "../../editor-core/textFiles";
import type { TextFile } from "../../editor-core/textFile";
import { errorMessage } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { mainLog } from "../output/output";
import { Comparison } from "./comparison";
import { isIgnored, type DirtyChange } from "./gitModel";
import type { Repository } from "./repository";
import { repositoryFor, scm } from "./scmService";
import { sources, type ScmSource } from "./sources";

/** The changes last drawn in each file, in line order. */
const changesOf = new WeakMap<monaco.editor.ITextModel, readonly DirtyChange[]>();

/** The first line of the next change after `line`, or the previous one before it; undefined past the last. */
export function adjacentChange(model: monaco.editor.ITextModel, line: number, forward: boolean): number | undefined {
  const starts = (changesOf.get(model) ?? []).map((c) => Math.max(1, c.startLine));
  return forward ? starts.find((s) => s > line) : starts.findLast((s) => s < line);
}

/** What a file was before its changes, as Git or an extension knows it. */
interface Baseline {
  /** The repository or the source that it is from. */
  readonly from: Repository | ScmSource;
  /** Another one: the text has to be read again. */
  key(): unknown;
  read(): Promise<string | undefined>;
  dispose?(): void;
}

function inRepository(repository: Repository, rel: string): Baseline {
  return {
    from: repository,
    key: () => repository.statusKey(rel),
    read: async () => {
      const status = repository.groups.peek();
      const untracked = [...status.workingTree, ...status.untracked].some((r) => r.rel === rel && r.type === "UNTRACKED");
      return untracked || isIgnored(rel, repository.ignored.peek()) ? undefined : repository.show("", rel);
    },
  };
}

/** An extension names a text, which may change while it is followed. */
function inSource(source: ScmSource, uri: monaco.Uri, changed: () => void): Baseline {
  let before: TextFile | undefined;
  let listener: monaco.IDisposable | undefined;
  const drop = () => {
    listener?.dispose();
    if (before) textFiles.release(before);
    before = listener = undefined;
  };
  let request = 0;
  return {
    from: source,
    key: () => source.groups.peek(),
    read: async () => {
      const mine = ++request;
      const address = await source.original?.(uri);
      const file = address && (await textFiles.openResource(address));
      if (mine !== request) return undefined;
      if (file !== before) {
        if (file) textFiles.acquire(file);
        drop();
        before = file;
        listener = file?.model.onDidChangeContent(changed);
      }
      return file?.model.getValue();
    },
    dispose: () => {
      request++;
      drop();
    },
  };
}

class TrackedFile {
  private hasOriginal = false;
  private readonly comparison = new Comparison();
  /** Counts the comparisons: only the last one is drawn. */
  private comparing = 0;
  private changes: readonly DirtyChange[] = [];
  private originalKey: unknown;
  private decorations: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listener: monaco.IDisposable;
  private readonly before: Baseline;
  private loading = 0;

  /** `find` gives what it was, and gets what to call when that has changed by itself. */
  constructor(
    readonly file: TextFile,
    find: (changed: () => void) => Baseline,
  ) {
    this.before = find(() => void this.read());
    this.listener = file.model.onDidChangeContent(() => this.schedule());
  }

  get from(): Repository | ScmSource {
    return this.before.from;
  }

  /** Reads the text from before when its source says that something changed. */
  async sync(): Promise<void> {
    const key = this.before.key();
    if (key === this.originalKey) return this.schedule(0);
    this.originalKey = key;
    await this.read();
  }

  private async read(): Promise<void> {
    const request = ++this.loading;
    const original = await this.before.read().catch((error: unknown) => {
      mainLog.warn(`Cannot tell what ${this.file.resource.toString(true)} was before its changes: ${errorMessage(error)}`);
      return undefined;
    });
    if (request !== this.loading) return;
    this.hasOriginal = original !== undefined;
    this.comparison.setOriginal(original);
    this.schedule(0);
  }

  schedule(delay = 200): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.compare(), delay);
  }

  private async compare(): Promise<void> {
    const { model } = this.file;
    if (model.isDisposed()) return;
    const request = ++this.comparing;
    const version = model.getVersionId();
    try {
      const changes = this.hasOriginal ? await this.comparison.changes(await textBytes(model)) : [];
      // After a change of the text, the next comparison is due already.
      if (request !== this.comparing || model.isDisposed() || model.getVersionId() !== version) return;
      this.changes = changes;
      this.draw();
    } catch (error) {
      mainLog.warn(`Cannot compare ${this.file.resource.toString(true)} with what it was: ${errorMessage(error)}`);
    }
  }

  draw(): void {
    if (this.file.model.isDisposed()) return;
    const { changes } = this;
    const mode = settingValue<string>("scm.diffDecorations", "all");
    // Known even when they are not drawn: there are keys that go to them.
    changesOf.set(this.file.model, changes);
    this.decorations = this.file.model.deltaDecorations(this.decorations, mode === "none" ? [] : changes.map((c) => decoration(c, mode)));
  }

  dispose(): void {
    this.loading++;
    this.comparing++;
    this.comparison.setOriginal(undefined);
    clearTimeout(this.timer);
    this.listener.dispose();
    this.before.dispose?.();
    changesOf.delete(this.file.model);
    if (!this.file.model.isDisposed()) this.file.model.deltaDecorations(this.decorations, []);
  }
}

export function decoration(change: DirtyChange, mode: string): monaco.editor.IModelDeltaDecoration {
  const line = Math.max(1, change.startLine);
  const gutter = mode === "all" || mode === "gutter";
  const overview = mode === "all" || mode === "overview";
  const minimap = mode === "all" || mode === "minimap";
  const pattern = settingValue<Partial<Record<string, boolean>>>("scm.diffDecorationsGutterPattern", { modified: true })[change.kind];
  const className = change.kind === "deleted" ? (change.startLine === 0 ? "dirty-diff-deleted top" : "dirty-diff-deleted") : `dirty-diff-${change.kind}${pattern ? " dirty-diff-pattern" : ""}`;
  return {
    range: new monaco.Range(line, 1, Math.max(line, change.endLine), 1),
    options: {
      isWholeLine: change.kind !== "deleted",
      linesDecorationsClassName: gutter ? `dirty-diff-glyph ${className}` : undefined,
      overviewRuler: overview ? { color: { id: `editorOverviewRuler.${change.kind}Foreground` }, position: monaco.editor.OverviewRulerLane.Left } : undefined,
      minimap: minimap ? { color: { id: `minimapGutter.${change.kind}Background` }, position: monaco.editor.MinimapPosition.Gutter } : undefined,
    },
  };
}

/** `scm.diffDecorationsGutterWidth` and `scm.diffDecorationsGutterVisibility`, as CSS variables. */
function applyGutterStyle(): void {
  let width = settingValue<number>("scm.diffDecorationsGutterWidth", 3);
  if (!(width > 0 && width <= 5)) width = 3;
  const root = document.documentElement.style;
  root.setProperty("--wb-dirty-diff-width", `${width}px`);
  root.setProperty("--wb-dirty-diff-opacity", settingValue<string>("scm.diffDecorationsGutterVisibility", "always") === "hover" ? "0" : "1");
}

/** A source that can say what a file was: for the files under its root, or for all. */
const sourceOf = (uri: monaco.Uri): ScmSource | undefined =>
  sources.peek().find(({ info, original }) => {
    const { root } = info.peek();
    return original && uri.scheme === (root?.scheme ?? "file") && (!root || isEqualOrParent(uri.path, root.path));
  });

/** Git's, if the file is in a repository, else that of an extension. */
function baselineOf(file: TextFile): { from: Repository | ScmSource; find: (changed: () => void) => Baseline } | undefined {
  const repository = file.path && repositoryFor(file.path);
  if (repository) {
    const rel = repository.rel(file.path!);
    if (rel === undefined || rel === "" || rel.startsWith(".git/")) return undefined;
    return { from: repository, find: () => inRepository(repository, rel) };
  }
  const source = sourceOf(file.resource);
  return source && { from: source, find: (changed) => inSource(source, file.resource, changed) };
}

export function startQuickDiff(): void {
  const tracked = new Map<TextFile, TrackedFile>();
  let refreshListeners: monaco.IDisposable[] = [];
  const syncFrom = (from: Repository | ScmSource) => {
    for (const t of tracked.values()) if (t.from === from) void t.sync();
  };
  effect(() => {
    const repositories = scm.repositories.value;
    const files = textFiles.files.value;
    // Also when one of them has or has no longer something to compare with.
    for (const { info } of sources.value) void info.value;
    untracked(() => {
      for (const l of refreshListeners) l.dispose();
      // Each repository's refresh updates the files it holds.
      refreshListeners = repositories.map((repository) => repository.onDidRefresh(() => syncFrom(repository)));
      const now = new Map(files.map((file) => [file, baselineOf(file)]));
      for (const [file, t] of tracked) {
        if (now.get(file)?.from === t.from) continue;
        t.dispose();
        tracked.delete(file);
      }
      for (const [file, baseline] of now) {
        if (tracked.has(file) || !baseline) continue;
        const t = new TrackedFile(file, baseline.find);
        tracked.set(file, t);
        void t.sync();
      }
    });
  });
  // Its changes are others now, so what is compared may be as well.
  effect(() => {
    for (const source of sources.value) void source.groups.value;
    untracked(() => sources.peek().forEach(syncFrom));
  });
  configuration.onDidChange((e) => {
    if (e.affects("scm.diffDecorations")) for (const t of tracked.values()) t.schedule(0);
    if (e.affects("scm.diffDecorationsGutterWidth") || e.affects("scm.diffDecorationsGutterVisibility")) applyGutterStyle();
  });
  applyGutterStyle();
}
