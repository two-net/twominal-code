// What extensions show in the bar under a cell (SRS EXT-15).

import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { monaco } from "../../editor-core/monaco";
import { errorMessage } from "../../platform/ipc";
import { mainLog } from "../output/output";
import type { Notebook } from "./notebookFile";
import type { Cell } from "./notebookModel";

export interface CellStatusItem {
  /** With `$(icon)` in it. */
  text: string;
  right: boolean;
  priority: number;
  tooltip: string | undefined;
  label: string | undefined;
  run: (() => unknown) | undefined;
}
export interface StatusProvider {
  id: number;
  type: string;
  /** Goes up when it has something new to say. */
  version: number;
  /** `release`: nobody needs the items any more. */
  items(notebook: Notebook, cell: Cell, token: monaco.CancellationToken): Promise<{ items: CellStatusItem[]; release(): void }>;
}
export const statusProviders = signal<readonly StatusProvider[]>([]);

/** Extensions are asked again this long after the last change of a cell. */
const DELAY = 200;

/** The items for a cell, kept up to date. */
export function useStatusItems(notebook: Notebook, cell: Cell): readonly CellStatusItem[] {
  const [found, setFound] = useState<readonly CellStatusItem[]>([]);
  const providers = statusProviders.value.filter(({ type }) => type === notebook.type || type === "*");
  const versions = providers.map(({ id, version }) => `${id}:${version}`).join();
  const [texts, setTexts] = useState(0);
  useEffect(() => {
    if (!versions) return;
    const registration = cell.model.onDidChangeContent(() => setTexts((n) => n + 1));
    return () => registration.dispose();
  }, [cell, versions]);
  useEffect(() => {
    if (!providers.length) return setFound([]);
    const source = new monaco.CancellationTokenSource();
    const { token } = source;
    const kept: (() => void)[] = [];
    const timer = setTimeout(() => {
      void Promise.all(
        providers.map(async (provider) => {
          try {
            const { items, release } = await provider.items(notebook, cell, token);
            if (token.isCancellationRequested) release();
            else kept.push(release);
            return items;
          } catch (error) {
            if (!token.isCancellationRequested) mainLog.warn(`An extension could not say what is in the bar of a cell: ${errorMessage(error)}`);
            return [];
          }
        }),
      ).then((all) => token.isCancellationRequested || setFound(all.flat().sort((a, b) => b.priority - a.priority)));
    }, texts ? DELAY : 0);
    return () => {
      clearTimeout(timer);
      source.dispose(true);
      kept.forEach((release) => release());
    };
  }, [cell, versions, texts, cell.outputs.value, cell.metadata.value, cell.summary.value, cell.language.value]);
  return found;
}
