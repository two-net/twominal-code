// What draws the outputs of notebooks and the rendered text in them (SRS
// EXT-15): renderers of extensions, which run in the notebook's page. An
// output has one thing in several forms, and this says which one is shown.

import { signal } from "@preact/signals";
import { matchGlob } from "../../base/glob";
import type { Output, OutputItem } from "../../extension-host/protocol/notebooks";
import { workspaceMemento } from "../session/session";

export interface Renderer {
  id: string;
  name: string;
  extension: string;
  /** It comes with the app. */
  builtin: boolean;
  /** The file of its program. */
  file: string;
  /** The renderer that it adds something to. It draws nothing itself. */
  extends: string | undefined;
  /** Patterns of the forms that it can draw. */
  mimeTypes: readonly string[];
  /** It talks to its extension. */
  messages: boolean;
}
export const renderers = signal<readonly Renderer[]>([]);

/** The renderers that were needed, for extensions that start with them. */
export const usedRenderers = signal<ReadonlySet<string>>(new Set());
export function rendererUsed(id: string): void {
  if (!usedRenderers.peek().has(id)) usedRenderers.value = new Set(usedRenderers.peek()).add(id);
}

/** The text between the cells. */
export const MARKDOWN = "text/markdown";
/** The page draws these itself if no extension does. */
const PLAIN = /^(?:text\/|image\/|application\/(?:vnd\.code\.notebook\.(?:stdout|stderr|error)|x\.notebook\.(?:stdout|stderr|stream)|json)$)/;
/** What can run programs, which it must not in a workspace that is not trusted. */
const ACTIVE = /^(?:text\/html|image\/svg\+xml|application\/javascript)$/;
/** The forms that every notebook has, the ones that show most first. What is not in here is made for a renderer of its own, and comes before. */
const ORDER = ["text/html", "application/javascript", "image/svg+xml", "text/latex", MARKDOWN, "image/png", "image/jpeg", "image/gif", "application/json", "text/plain"];

/** One way to show an output. */
export interface Form {
  item: OutputItem;
  /** Without one, the page draws it itself, as well as it can. */
  renderer: Renderer | undefined;
}

const CHOSEN_KEY = "notebook.renderers";
/** Which renderer the user wants for a form. */
const preferred = signal<Readonly<Record<string, string>>>({});
/** Forms that were chosen for single outputs, by their ids. They are not kept. */
const chosen = signal<ReadonlyMap<string, { mime: string; renderer: string | undefined }>>(new Map());

export function startRenderers(): void {
  preferred.value = workspaceMemento.get(CHOSEN_KEY) ?? {};
}

export const renderersFor = (mime: string): Renderer[] => renderers.value.filter((one) => !one.extends && one.mimeTypes.some((pattern) => pattern === mime || (/[*?{[]/.test(pattern) && matchGlob(pattern, mime))));

function rankOf({ item, renderer }: Form, order: readonly string[]): number {
  const { mime } = item;
  // What the user's setting names comes first, in its order.
  const wished = order.findIndex((pattern) => pattern === mime || matchGlob(pattern, mime));
  if (wished >= 0) return wished - order.length;
  const usual = ORDER.indexOf(mime);
  if (usual >= 0) return 1 + usual;
  return renderer ? 0 : ORDER.length + 1;
}

/** All ways to show an output, the best one first. */
export function formsOf(output: Output, { order, trusted }: { order: readonly string[]; trusted: boolean }): Form[] {
  const forms = output.items.flatMap((item): Form[] => {
    if (!trusted && ACTIVE.test(item.mime)) return [];
    const wanted = preferred.value[item.mime];
    // One that was installed for it comes before the app's own.
    const able = renderersFor(item.mime).sort((a, b) => Number(b.id === wanted) - Number(a.id === wanted) || Number(a.builtin) - Number(b.builtin));
    return able.length ? able.map((renderer) => ({ item, renderer })) : PLAIN.test(item.mime) ? [{ item, renderer: undefined }] : [];
  });
  return forms.map((form, i) => ({ form, i, rank: rankOf(form, order) })).sort((a, b) => a.rank - b.rank || a.i - b.i).map(({ form }) => form);
}

/** How an output is shown: as the user has chosen, or in the best way. */
export function formOf(output: Output, options: { order: readonly string[]; trusted: boolean }): Form | undefined {
  const forms = formsOf(output, options);
  const own = chosen.value.get(output.id);
  return (own && forms.find(({ item, renderer }) => item.mime === own.mime && renderer?.id === own.renderer)) ?? forms[0];
}

export function chooseForm(output: Output, { item, renderer }: Form): void {
  chosen.value = new Map(chosen.peek()).set(output.id, { mime: item.mime, renderer: renderer?.id });
  if (!renderer || renderersFor(item.mime).length < 2) return;
  preferred.value = { ...preferred.peek(), [item.mime]: renderer.id };
  workspaceMemento.set(CHOSEN_KEY, preferred.peek());
}
