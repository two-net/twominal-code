// File decorations: a letter and a colour for a path, shown in the explorer
// and on tabs (VS Code's decorations service). Git provides them now;
// Problems and extensions will too.

import { signal } from "@preact/signals";
import { registerSettings } from "../config/schema";

export interface FileDecoration {
  /** A short badge, e.g. "M". */
  letter?: string;
  /** A CSS colour, e.g. "var(--wb-git-modified)". */
  color?: string;
  tooltip?: string;
  strikethrough?: boolean;
  /** A folder that holds decorated files: shown with a dot. */
  bubble?: boolean;
}

export type DecorationProvider = (path: string, isFolder: boolean) => FileDecoration | undefined;

const providers: DecorationProvider[] = [];

/** Bumped when any decoration may have changed; read it to re-render. */
export const decorationsVersion = signal(0);

export function registerDecorationProvider(provider: DecorationProvider): () => void {
  providers.push(provider);
  decorationsChanged();
  return () => {
    const index = providers.indexOf(provider);
    if (index >= 0) providers.splice(index, 1);
    decorationsChanged();
  };
}

/** Safe inside an effect: it writes the version without subscribing to it. */
export function decorationsChanged(): void {
  decorationsVersion.value = decorationsVersion.peek() + 1;
}

/** The decoration to show for a path; reading it subscribes to changes. */
export function fileDecoration(path: string, isFolder = false): FileDecoration | undefined {
  void decorationsVersion.value;
  return merged(providers.flatMap((provider) => provider(path, isFolder) ?? []));
}

/** Several have something to say about a file: all badges, and the first colour. */
export function merged(all: readonly FileDecoration[]): FileDecoration | undefined {
  if (all.length < 2) return all[0];
  const join = (texts: readonly (string | undefined)[], between: string) => texts.filter(Boolean).join(between) || undefined;
  return {
    letter: join(all.map(({ letter }) => letter), ", "),
    tooltip: join(all.map(({ tooltip }) => tooltip), " • "),
    color: all.find(({ color }) => color)?.color,
    strikethrough: all.some(({ strikethrough }) => strikethrough),
    bubble: all.some(({ bubble }) => bubble),
  };
}

registerSettings([
  {
    key: "explorer.decorations.colors",
    type: "boolean",
    default: true,
    description: "Controls whether file decorations should use colors.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.decorations.badges",
    type: "boolean",
    default: true,
    description: "Controls whether file decorations should use badges.",
    category: "Features › Explorer",
  },
  {
    key: "workbench.editor.decorations.colors",
    type: "boolean",
    default: true,
    description: "Controls whether editor file decorations should use colors.",
    category: "Workbench › Editor Management",
  },
  {
    key: "workbench.editor.decorations.badges",
    type: "boolean",
    default: false,
    description: "Controls whether editor file decorations should use badges.",
    category: "Workbench › Editor Management",
  },
]);
