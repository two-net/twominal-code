// Change bars in the editor gutter (VS Code's quick diff): each open file in
// the repository against its index version, kept current as you type.

import { effect } from "@preact/signals";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import type { TextFile } from "../../editor-core/textFile";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { dirtyChanges, isIgnored, type DirtyChange } from "./gitModel";
import type { Repository } from "./repository";
import { repositoryFor, scm } from "./scmService";

/** The changes last drawn in each file, in line order. */
const changesOf = new WeakMap<monaco.editor.ITextModel, readonly DirtyChange[]>();

/** The first line of the next change after `line`, or the previous one before it; undefined past the last. */
export function adjacentChange(model: monaco.editor.ITextModel, line: number, forward: boolean): number | undefined {
  const starts = (changesOf.get(model) ?? []).map((c) => Math.max(1, c.startLine));
  return forward ? starts.find((s) => s > line) : starts.findLast((s) => s < line);
}

class TrackedFile {
  private original: string | undefined;
  private originalKey: string | undefined;
  private decorations: string[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listener: monaco.IDisposable;
  private loading = 0;

  constructor(
    readonly file: TextFile,
    readonly repository: Repository,
    readonly rel: string,
  ) {
    this.listener = file.model.onDidChangeContent(() => this.schedule());
  }

  /** Reads the index version when the repository says it changed. */
  async sync(): Promise<void> {
    const key = this.repository.statusKey(this.rel);
    if (key === this.originalKey) return this.schedule(0);
    this.originalKey = key;
    const request = ++this.loading;
    const status = this.repository.groups.peek();
    const untracked = [...status.workingTree, ...status.untracked].some((r) => r.rel === this.rel && r.type === "UNTRACKED");
    const ignored = isIgnored(this.rel, this.repository.ignored.peek());
    const original = untracked || ignored ? undefined : await this.repository.show("", this.rel);
    if (request !== this.loading) return;
    this.original = original;
    this.schedule(0);
  }

  schedule(delay = 200): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.update(), delay);
  }

  update(): void {
    if (this.file.model.isDisposed()) return;
    const mode = settingValue<string>("scm.diffDecorations", "all");
    // Found even when they are not drawn: there are keys that go to them.
    const changes = this.original === undefined ? [] : dirtyChanges(this.original, this.file.model.getValue());
    changesOf.set(this.file.model, changes);
    this.decorations = this.file.model.deltaDecorations(this.decorations, mode === "none" ? [] : changes.map((c) => decoration(c, mode)));
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.listener.dispose();
    changesOf.delete(this.file.model);
    if (!this.file.model.isDisposed()) this.file.model.deltaDecorations(this.decorations, []);
  }
}

function decoration(change: DirtyChange, mode: string): monaco.editor.IModelDeltaDecoration {
  const line = Math.max(1, change.startLine);
  const gutter = mode === "all" || mode === "gutter";
  const overview = mode === "all" || mode === "overview";
  const minimap = mode === "all" || mode === "minimap";
  const className = change.kind === "deleted" ? (change.startLine === 0 ? "dirty-diff-deleted top" : "dirty-diff-deleted") : `dirty-diff-${change.kind}`;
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

export function startQuickDiff(): void {
  const tracked = new Map<TextFile, TrackedFile>();
  let refreshListeners: monaco.IDisposable[] = [];
  effect(() => {
    const repositories = scm.repositories.value;
    const files = textFiles.files.value;
    for (const l of refreshListeners) l.dispose();
    // Each repository's refresh updates the files it holds.
    refreshListeners = repositories.map((repository) =>
      repository.onDidRefresh(() => {
        for (const t of tracked.values()) if (t.repository === repository) void t.sync();
      }),
    );
    for (const [file, t] of tracked) {
      if (!files.includes(file) || !repositories.includes(t.repository) || (file.path && repositoryFor(file.path) !== t.repository)) {
        t.dispose();
        tracked.delete(file);
      }
    }
    for (const file of files) {
      if (tracked.has(file) || !file.path) continue;
      const repository = repositoryFor(file.path);
      if (!repository) continue;
      const rel = repository.rel(file.path);
      if (rel === undefined || rel === "" || rel.startsWith(".git/")) continue;
      const t = new TrackedFile(file, repository, rel);
      tracked.set(file, t);
      void t.sync();
    }
  });
  configuration.onDidChange((e) => {
    if (e.affects("scm.diffDecorations")) for (const t of tracked.values()) t.update();
    if (e.affects("scm.diffDecorationsGutterWidth") || e.affects("scm.diffDecorationsGutterVisibility")) applyGutterStyle();
  });
  applyGutterStyle();
}
