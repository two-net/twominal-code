// Several changes in one editor (SRS EXT-6: `vscode.changes`): each file has
// a section with its difference, as high as it needs to be. Only those near
// the part in view have an editor.

import { signal, type Signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { diffEditorOptions, monaco } from "../../editor-core/monaco";
import type { TextFile } from "../../editor-core/textFile";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { folderOf, shown } from "../ui/paths";
import { rowKind } from "../ui/rowKind";
import { workspaceFolders } from "../workspace";
import type { CustomInput } from "./editors";

export interface ChangeOfFile {
  /** What it is called. */
  label: monaco.Uri;
  /** None: the file is new. */
  original?: monaco.Uri;
  /** None: it is gone. */
  modified?: monaco.Uri;
}

/** How far from the part in view an editor is made, and kept. */
const MARGIN = "600px 0px";
/** Until it is known how high one is, in px. */
const FIRST_HEIGHT = 120;
/** How high one can get. It scrolls in itself from there. */
const MAX_HEIGHT = 20_000;

/** The file whose header has the focus. */
export const changedFiles = rowKind<ChangeOfFile>("twominal.changedFileFocused");

/** Which files of a page are folded. */
const pagesFolded = new WeakMap<object, { count: number; folded: Signal<ReadonlySet<number>> }>();
export const isChangesPage = (input: object) => pagesFolded.has(input);
export function foldChanges(input: object, fold: boolean): void {
  const page = pagesFolded.get(input);
  if (page) page.folded.value = new Set(fold ? Array(page.count).keys() : []);
}

let pages = 0;
/** The tab with these changes. */
export function changesInput(title: string, changes: readonly ChangeOfFile[]): CustomInput {
  const folded = signal<ReadonlySet<number>>(new Set());
  const key = changes.map(({ label, original, modified }) => [label, original, modified].join(" ")).join("\n");
  const input: CustomInput = { kind: "custom", id: `changes:${title}:${key || ++pages}`, title, icon: "diff-multiple", type: "multiDiffEditor", render: () => <ChangesPage title={title} changes={changes} folded={folded} /> };
  pagesFolded.set(input, { count: changes.length, folded });
  return input;
}

function ChangesPage({ title, changes, folded }: { title: string; changes: readonly ChangeOfFile[]; folded: Signal<ReadonlySet<number>> }) {
  const shut = folded.value;
  const all = shut.size === changes.length;
  return (
    <div class="changes-page" tabIndex={0} data-autofocus aria-label={title}>
      <div class="changes-page-title">
        <span>{plural(changes.length, "1 file", "{0} files")}</span>
        <button class="action-button" title={all ? t("Expand All") : t("Collapse All")} aria-label={all ? t("Expand All") : t("Collapse All")} onClick={() => (folded.value = new Set(all ? [] : changes.keys()))}>
          <Codicon name={all ? "expand-all" : "collapse-all"} />
        </button>
      </div>
      {changes.map((change, i) => (
        <Section
          key={i}
          change={change}
          folded={shut.has(i)}
          toggle={() => {
            const now = new Set(folded.peek());
            if (!now.delete(i)) now.add(i);
            folded.value = now;
          }}
        />
      ))}
      {!changes.length && <div class="editor-placeholder">{t("No changes")}</div>}
    </div>
  );
}

function Section({ change, folded, toggle }: { change: ChangeOfFile; folded: boolean; toggle: () => void }) {
  const { label, original, modified } = change;
  const folder = folderOf(label.scheme === "file" ? label.fsPath : label.path, workspaceFolders.value);
  return (
    <section class="changes-file" aria-label={basename(label.path)}>
      <div
        ref={changedFiles.row(change)}
        class="changes-file-header"
        title={label.scheme === "file" ? shown(label.fsPath) : label.toString(true)}
        onClick={toggle}
      >
        {/* A click on it is one on the row. */}
        <button type="button" class="header-toggle" aria-expanded={!folded}>
          <Codicon name={folded ? "chevron-right" : "chevron-down"} />
          <FileIcon path={label.path} class="scm-file-icon" />
          <span class={modified ? undefined : "deleted"}>{basename(label.path)}</span>
          <span class="changes-file-folder">{[folder, !modified ? t("Deleted") : !original ? t("Added") : ""].filter(Boolean).join(" • ")}</span>
        </button>
        {modified && original && (
          <button class="action-button" title={t("Open Changes")} aria-label={t("Open Changes")} onClick={(e) => (e.stopPropagation(), void executeCommand("twominal.changes.openChanges", change))}>
            <Codicon name="git-compare" />
          </button>
        )}
        {modified && (
          <button class="action-button" title={t("Open File")} aria-label={t("Open File")} onClick={(e) => (e.stopPropagation(), void executeCommand("multiDiffEditor.goToFile", change))}>
            <Codicon name="go-to-file" />
          </button>
        )}
      </div>
      {!folded && <Difference load={loadFiles(original, modified)} of={`${original} ${modified}`} name={basename(label.path)} />}
    </section>
  );
}

/** The text at an address, and how to let go of it. Nothing at all is an empty text. */
async function textAt(uri: monaco.Uri | undefined, language: string | undefined): Promise<{ model: monaco.editor.ITextModel; release(): void }> {
  if (!uri) {
    const model = monaco.editor.createModel("", language);
    return { model, release: () => model.dispose() };
  }
  const file: TextFile = await textFiles.openResource(uri);
  textFiles.acquire(file);
  return { model: file.model, release: () => textFiles.release(file) };
}

/** Two texts to compare, until they are let go of. */
export interface Compared {
  original: monaco.editor.ITextModel;
  modified: monaco.editor.ITextModel;
  /** The file whose settings apply. */
  path?: string;
}
type Load = (hold: (release: () => void) => void) => Promise<Compared>;

const loadFiles = (original: monaco.Uri | undefined, modified: monaco.Uri | undefined): Load => async (hold) => {
  const after = await textAt(modified, undefined);
  hold(after.release);
  const before = await textAt(original, after.model.getLanguageId());
  hold(before.release);
  return { original: before.model, modified: after.model, path: modified?.scheme === "file" ? modified.fsPath : undefined };
};

/** The difference of two texts in a page of them, which scrolls. `of`: says when they are other ones. `name`: what they are of. */
export function Difference({ load, of, name }: { load: Load; of: string; name: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [height, setHeight] = useState(FIRST_HEIGHT);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), { root: host.current!.closest(".changes-page"), rootMargin: MARGIN });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let gone = false;
    const cleanups: (() => void)[] = [];
    void (async () => {
      const { original, modified, path } = await load((release) => cleanups.push(release));
      if (gone) return cleanUp();
      const options = (): monaco.editor.IDiffEditorOptions => ({
        ...diffEditorOptions({ resource: path }),
        hideUnchangedRegions: { enabled: true },
        readOnly: true,
        scrollBeyondLastLine: false,
        minimap: { enabled: false },
        // The page scrolls.
        scrollbar: { vertical: "hidden", alwaysConsumeMouseWheel: false },
      });
      const editor = monaco.editor.createDiffEditor(host.current!, { automaticLayout: true, fixedOverflowWidgets: true, renderOverviewRuler: false, originalAriaLabel: t("{0}, before", name), modifiedAriaLabel: t("{0}, after", name), ...options() });
      cleanups.unshift(() => editor.dispose());
      const both = [editor.getOriginalEditor(), editor.getModifiedEditor()];
      const measure = () => !gone && setHeight(Math.min(MAX_HEIGHT, Math.max(...both.map((one) => one.getContentHeight()))));
      for (const one of both) one.onDidContentSizeChange(measure);
      editor.setModel({ original, modified });
      const follow = configuration.onDidChange((e) => {
        if (e.affects("editor") || e.affects("diffEditor")) editor.updateOptions(options());
      });
      cleanups.push(() => follow.dispose());
    })().catch((problem: unknown) => {
      cleanUp();
      if (!gone) setError(errorMessage(problem));
    });
    function cleanUp(): void {
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
    return () => {
      gone = true;
      cleanUp();
    };
  }, [near, of]);

  if (error) return <div class="changes-file-error">{error}</div>;
  return <div ref={host} class="changes-file-body" style={{ height: `${height}px` }} />;
}
