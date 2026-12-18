// Which repositories the Changes view shows, as in VS Code: with more than
// one, the Repositories view lists them all and a click there picks one. A
// ⌘ or Ctrl click adds another while "scm.repositories.selectionMode" is
// "multiple". Until something is picked, "multiple" shows them all and
// "single" the active one.

import { computed, signal } from "@preact/signals";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import type { Repository } from "./repository";
import { scm } from "./scmService";
import { activeSource, sources, type ScmSource } from "./sources";

/** A repository of Git, or the source control of an extension. */
export type Provider = { key: string; repository: Repository; source?: undefined } | { key: string; source: ScmSource; repository?: undefined };

export const providers = computed<readonly Provider[]>(() => [
  ...(scm.state.value === "ready" ? scm.repositories.value : []).map((repository) => ({ key: repository.root, repository })),
  ...sources.value.map((source) => ({ key: source.key, source })),
]);

/** What was picked, newest last. */
const picked = signal<readonly string[]>([]);

export const selectionMode = computed(() => {
  void configuration.version.value;
  return settingValue<string>("scm.repositories.selectionMode", "multiple") === "single" ? "single" : "multiple";
});

/** The providers that the Changes view shows, in the order of the Repositories view. */
export const visibleProviders = computed<readonly Provider[]>(() => {
  const all = providers.value;
  const chosen = picked.value.filter((key) => all.some((p) => p.key === key));
  if (selectionMode.value === "single") {
    const key = chosen.at(-1) ?? activeKey() ?? all[0]?.key;
    return all.filter((p) => p.key === key);
  }
  return chosen.length ? all.filter((p) => chosen.includes(p.key)) : all;
});

function activeKey(): string | undefined {
  return activeSource.value?.key ?? scm.repository.value?.root;
}

export const isVisible = (key: string): boolean => visibleProviders.value.some((p) => p.key === key);

/** Picks one: the only one shown, or (`add`, with several allowed) one more, or one less. */
export function selectProvider(key: string, options: { add?: boolean } = {}): void {
  const provider = providers.peek().find((p) => p.key === key);
  if (!provider) return;
  if (options.add && selectionMode.peek() === "multiple") {
    const shown = visibleProviders.peek().map((p) => p.key);
    const next = shown.includes(key) ? shown.filter((k) => k !== key) : [...shown, key];
    // One is always shown.
    if (next.length) picked.value = next;
  } else {
    picked.value = [key];
  }
  // It is the one that commands act on.
  if (provider.repository) {
    scm.repository.value = provider.repository;
    activeSource.value = undefined;
  } else {
    activeSource.value = provider.source;
  }
}

/** For tests: back to nothing picked. */
export function resetSelection(): void {
  picked.value = [];
}
