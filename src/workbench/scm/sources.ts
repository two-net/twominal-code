// Source control beside Git (SRS WB-9, EXT-6): each extension that has one
// adds a source, with its changes in groups and a message to write.

import { computed, effect, signal, type Signal } from "@preact/signals";
import type { Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { isEqualOrParent } from "../../base/paths";
import type { monaco } from "../../editor-core/monaco";
import type { MenuContext } from "../menus";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import type { ItemIcon } from "../ui/FileIcon";

export interface SourceChange {
  id: number;
  uri: monaco.Uri;
  icon?: ItemIcon;
  tooltip?: string;
  strikethrough?: boolean;
  faded?: boolean;
  context?: string;
  /** What commands of its menu are given. */
  argument: unknown;
}

export interface SourceGroup {
  handle: number;
  id: string;
  label: string;
  hideWhenEmpty: boolean;
  context?: string;
  argument: unknown;
  changes: readonly SourceChange[];
}

export interface SourceCommand {
  title: string;
  tooltip?: string;
}

/** What is said about a source, all at once. */
export interface SourceInfo {
  id: string;
  label: string;
  root?: monaco.Uri;
  count?: number;
  commitTemplate?: string;
  accept?: SourceCommand;
  status: readonly SourceCommand[];
  input: { placeholder: string; enabled: boolean; visible: boolean };
}

export interface ScmSource {
  /** One of its own among all sources. */
  key: string;
  info: Signal<SourceInfo>;
  message: Signal<string>;
  groups: Signal<readonly SourceGroup[]>;
  argument: unknown;
  setMessage(text: string): void;
  accept(): Promise<void>;
  runStatus(index: number): Promise<void>;
  open(group: SourceGroup, change: SourceChange): Promise<void>;
  /** Where a file is as it was before it was changed. Undefined if the source knows nothing of it. */
  original?(uri: monaco.Uri): Promise<monaco.Uri | undefined>;
}

export const sources = signal<readonly ScmSource[]>([]);
/** The one in use, if it is not Git: the active editor's, or the one whose message has the focus. */
export const activeSource = signal<ScmSource | undefined>(undefined);

export function addSource(source: ScmSource): Disposable {
  sources.value = [...sources.peek(), source];
  return {
    dispose: () => {
      sources.value = sources.peek().filter((one) => one !== source);
      if (activeSource.peek() === source) activeSource.value = undefined;
    },
  };
}

/** The source whose root is the innermost around a file. */
export function sourceFor(path: string): ScmSource | undefined {
  let best: { source: ScmSource; length: number } | undefined;
  for (const source of sources.peek()) {
    const root = source.info.peek().root;
    if (root?.scheme !== "file" || !isEqualOrParent(path, root.fsPath)) continue;
    if (!best || root.fsPath.length > best.length) best = { source, length: root.fsPath.length };
  }
  return best?.source;
}

export const changeCount = ({ info, groups }: ScmSource): number => info.value.count ?? groups.value.reduce((sum, { changes }) => sum + changes.length, 0);

/** For the badge of the view. */
export const sourcesCount = computed(() => sources.value.reduce((sum, source) => sum + changeCount(source), 0));

export const sourceContext = ({ info }: ScmSource): MenuContext => {
  const { id, root } = info.value;
  return { scmProvider: id, scmProviderRootUri: root?.toString() ?? "", scmProviderHasRootUri: !!root };
};

export const RUN_STATUS = "_scm.runStatusCommand";

/** The commands of the active source in the status bar. */
export function startSourceStatus(): void {
  let shown: string[] = [];
  effect(() => {
    const source = activeSource.value;
    const commands = source?.info.value.status ?? [];
    const now = commands.map((_, index) => `status.scm.${index}`);
    for (const id of shown) if (!now.includes(id)) removeStatusbarItem(id);
    shown = now;
    for (const [index, { title, tooltip }] of commands.entries()) {
      setStatusbarItem({ id: now[index]!, text: title, tooltip, name: t("Source Control"), command: RUN_STATUS, args: [source!.key, index], alignment: "left", priority: 1000 - index / 100 });
    }
  });
}
