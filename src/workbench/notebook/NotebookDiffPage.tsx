// The difference of two versions of a notebook (SRS EXT-15): what is
// different about each cell, in place of the difference of the files. Both
// are read by the extension for such files, from the texts that are compared.

import { computed, effect, signal, untracked } from "@preact/signals";
import { useEffect, useMemo, useState } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { languageName } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import type { CellContent, NotebookContent, Output } from "../../extension-host/protocol/notebooks";
import { errorMessage } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { Difference } from "../editor/ChangesPage";
import { diffView, editors, type DiffInput } from "../editor/editors";
import { editorsFor } from "../extensions/editorPoints";
import { registerMenuItems } from "../menus";
import { Codicon } from "../ui/labels";
import { compareCells, isChanged, textOfMetadata, type CellChange } from "./notebookDiff";
import { notebookHost } from "./notebookFile";
import { imageOf, outputText } from "./outputActions";

const CATEGORY = t("Features › Notebook");
/** Changes of a text come together, as when a file is read again. */
const DELAY = 100;

/** Comparisons that are shown as texts, by their tabs. */
const asTexts = signal<ReadonlySet<string>>(new Set());
/** The type of notebook that both sides are. */
const typeOf = (input: DiffInput): string | undefined => editorsFor(input.modified.resource).find(({ notebook }) => notebook)?.type;

/** The type of the notebooks, if a comparison goes cell by cell. */
export function comparesCells(input: DiffInput): string | undefined {
  return asTexts.value.has(input.id) ? undefined : typeOf(input);
}

export function startNotebookDiff(): void {
  registerSettings([
    { key: "notebook.diff.ignoreOutputs", type: "boolean", default: false, description: t("Whether comparisons of notebooks leave out what is different in the outputs."), category: CATEGORY },
    { key: "notebook.diff.ignoreMetadata", type: "boolean", default: false, description: t("Whether comparisons of notebooks leave out what is different in the metadata of cells."), category: CATEGORY },
  ]);
  diffView.value = (input) => {
    const type = comparesCells(input);
    return type !== undefined ? <NotebookDiff key={input.id} input={input} type={type} /> : undefined;
  };
  const active = computed(() => {
    const input = editors.activeEntry.value?.input;
    return input?.kind === "diff" && typeOf(input) !== undefined ? input : undefined;
  });
  const key = createContextKey<string | undefined>("notebookDiff", undefined);
  effect(() => {
    const shown = active.value && (asTexts.value.has(active.value.id) ? "text" : "cells");
    untracked(() => key.set(shown));
  });
  const show = (asText: boolean) => () => {
    const input = active.peek();
    if (!input) return;
    const next = new Set(asTexts.peek());
    if (asText) next.add(input.id);
    else next.delete(input.id);
    asTexts.value = next;
  };
  registerCommand({ id: "notebook.diff.switchToText", title: t("Compare as Texts"), category: t("Notebook"), icon: "file-code", precondition: "notebookDiff == 'cells'", run: show(true) });
  registerCommand({ id: "notebook.diff.switchToNotebook", title: t("Compare Cell by Cell"), category: t("Notebook"), icon: "notebook", precondition: "notebookDiff == 'text'", run: show(false) });
  registerMenuItems("editor/title", [
    { command: "notebook.diff.switchToText", when: "notebookDiff == 'cells'", group: "navigation", order: 100 },
    { command: "notebook.diff.switchToNotebook", when: "notebookDiff == 'text'", group: "navigation", order: 100 },
  ]);
}

type Read = { changes: CellChange[] } | { problem: string };

function NotebookDiff({ input, type }: { input: DiffInput; type: string }) {
  const [read, setRead] = useState<Read>();
  useEffect(() => {
    let turn = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sides = [input.original, input.modifiedModel ?? input.modified.model];
    const compare = async () => {
      const now = ++turn;
      try {
        const host = await notebookHost();
        const [before, after] = (await Promise.all(sides.map((model) => readText(host, type, model.getValue())))) as [NotebookContent, NotebookContent];
        if (now === turn) setRead({ changes: compareCells(before.cells, after.cells) });
      } catch (error) {
        if (now === turn) setRead({ problem: errorMessage(error) });
      }
    };
    void compare();
    const listeners = sides.map((model) =>
      model.onDidChangeContent(() => {
        clearTimeout(timer);
        timer = setTimeout(() => void compare(), DELAY);
      }),
    );
    return () => {
      turn = -1;
      clearTimeout(timer);
      for (const one of listeners) one.dispose();
    };
  }, [input, type]);

  if (!read) return <div class="notebook-message" role="status"><Codicon name="loading~spin" /> {t("Comparing the notebooks...")}</div>;
  if ("problem" in read) {
    return (
      <div class="notebook-message" role="alert">
        <p>{t("The notebooks cannot be compared cell by cell: {0}", read.problem)}</p>
        <button type="button" class="button" onClick={() => (asTexts.value = new Set(asTexts.peek()).add(input.id))}>{t("Compare as Texts")}</button>
      </div>
    );
  }
  return <Cells changes={read.changes} path={input.modified.path} />;
}

const readText = (host: Awaited<ReturnType<typeof notebookHost>>, type: string, text: string): Promise<NotebookContent> =>
  // A file that is not there yet has no cells.
  text ? host.read(type, new TextEncoder().encode(text)) : Promise.resolve({ cells: [] });

function Cells({ changes, path }: { changes: readonly CellChange[]; path: string | undefined }) {
  void configuration.version.value;
  const without = { outputs: settingValue("notebook.diff.ignoreOutputs", false), metadata: settingValue("notebook.diff.ignoreMetadata", false) };
  const seen = changes.map((change) => ({ ...change, outputs: change.outputs && !without.outputs, metadata: change.metadata && !without.metadata }));
  const changed = seen.filter(isChanged).length;
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const parts = [];
  for (let i = 0; i < seen.length; i++) {
    if (isChanged(seen[i]!)) {
      parts.push(<Cell key={i} change={seen[i]!} path={path} />);
      continue;
    }
    const start = i;
    while (i + 1 < seen.length && !isChanged(seen[i + 1]!)) i++;
    const open = opened.has(start);
    const count = i - start + 1;
    parts.push(
      <button key={`same${start}`} type="button" class="notebook-diff-same" aria-expanded={open} onClick={() => {
        const next = new Set(opened);
        if (!next.delete(start)) next.add(start);
        setOpened(next);
      }}>
        <Codicon name={open ? "chevron-down" : "chevron-right"} /> {plural(count, "1 cell is the same", "{0} cells are the same")}
      </button>,
    );
    if (open) for (let k = start; k <= i; k++) parts.push(<Cell key={k} change={seen[k]!} path={path} />);
  }
  return (
    <div class="changes-page notebook-diff" role="region" tabIndex={0} data-autofocus aria-label={t("Difference of the notebooks")}>
      <div class="changes-page-title">
        <span>{changed ? plural(seen.length, "{1} of 1 cell is different", "{1} of {0} cells are different", changed) : t("The cells are the same")}</span>
      </div>
      {parts}
    </div>
  );
}

const numberOf = ({ before, after }: CellChange) => (before && after && before.index !== after.index ? t("Cell {0} → {1}", before.index + 1, after.index + 1) : t("Cell {0}", (after ?? before)!.index + 1));

function Cell({ change, path }: { change: CellChange; path: string | undefined }) {
  const [folded, setFolded] = useState(false);
  const [metadata, setMetadata] = useState(false);
  const { before, after } = change;
  const { cell } = (after ?? before)!;
  const state = !before ? t("Added") : !after ? t("Deleted") : "";
  const outputs = [before?.cell.outputs ?? [], after?.cell.outputs ?? []] as const;
  return (
    <section class="changes-file" aria-label={numberOf(change)}>
      <button type="button" class="changes-file-header" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        <Codicon name={folded ? "chevron-right" : "chevron-down"} />
        <span class={after ? undefined : "deleted"}>{numberOf(change)}</span>
        <span class="changes-file-folder">{[languageName(cell.language), state].filter(Boolean).join(" • ")}</span>
      </button>
      {!folded && (
        <>
          <Texts name={numberOf(change)} before={before?.cell.text} after={after?.cell.text} languages={[before?.cell.language, after?.cell.language]} path={path} />
          {change.outputs && <Outputs name={`${numberOf(change)}, outputs`} before={outputs[0]} after={outputs[1]} path={path} />}
          {change.metadata && (
            <>
              <button type="button" class="notebook-diff-part" aria-expanded={metadata} onClick={() => setMetadata(!metadata)}>
                <Codicon name={metadata ? "chevron-down" : "chevron-right"} /> {t("Metadata")}
              </button>
              {metadata && <Texts name={`${numberOf(change)}, metadata`} before={metadataText(before?.cell)} after={metadataText(after?.cell)} languages={["json", "json"]} path={path} />}
            </>
          )}
        </>
      )}
    </section>
  );
}
const metadataText = (cell: CellContent | undefined) => cell && textOfMetadata(cell);

function Texts({ name, before = "", after = "", languages: [from, to], path }: { name: string; before?: string; after?: string; languages: readonly [string | undefined, string | undefined]; path: string | undefined }) {
  return (
    <Difference
      name={name}
      of={JSON.stringify([before, after, from, to])}
      load={async (hold) => {
        const [original, modified] = [monaco.editor.createModel(before, from ?? to), monaco.editor.createModel(after, to ?? from)];
        hold(() => (original.dispose(), modified.dispose()));
        return { original, modified, path };
      }}
    />
  );
}

/** Pictures side by side, and the rest as texts. */
function Outputs({ name, before, after, path }: { name: string; before: readonly Output[]; after: readonly Output[]; path: string | undefined }) {
  const textOf = (outputs: readonly Output[]) => outputs.map((output) => outputText(output) ?? `<${output.items.map(({ mime }) => mime).join(", ")}>`).join("\n");
  const pictures = [before, after].map((outputs) => outputs.flatMap((output) => imageOf(output) ?? []));
  return (
    <>
      <div class="notebook-diff-part">{t("Outputs")}</div>
      <Texts name={name} before={textOf(before)} after={textOf(after)} languages={["plaintext", "plaintext"]} path={path} />
      {pictures.some(({ length }) => length) && (
        <div class="notebook-diff-pictures">
          {pictures.map((items, side) => (
            <div key={side} role="group" aria-label={side ? t("After") : t("Before")}>
              {items.map(({ mime, data }, i) => <Picture key={i} mime={mime} data={data} />)}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
function Picture({ mime, data }: { mime: string; data: Uint8Array }) {
  const address = useMemo(() => URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime })), [mime, data]);
  useEffect(() => () => URL.revokeObjectURL(address), [address]);
  return <img src={address} alt="" />;
}
