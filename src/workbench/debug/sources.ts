// Where the source is that a debug adapter names (SRS WB-13): a file, an
// address that an extension has, or a text that only the adapter can give.
// Those have the scheme "debug:".

import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import { DEBUG_SCHEME, isAddress, placeOfSource } from "../../extension-host/protocol/debug";
import type { DebugSession } from "./debugSession";
import type { Source } from "./protocol";

/** What breakpoints and adapters call a place: a path, or the whole address of what is no file. */
export const placeUri = (path: string): monaco.Uri => (isAddress(path) ? monaco.Uri.parse(path) : monaco.Uri.file(path));
export const placeOf = (uri: monaco.Uri): string => (uri.scheme === "file" ? uri.fsPath || uri.path : uri.toString());

/** Sources that were named, as the adapter wants them back. */
const named = new Map<string, { session: DebugSession; source: Source }>();

/** Undefined: nothing can be opened. */
export function sourceUri(session: DebugSession, source: Source | undefined): monaco.Uri | undefined {
  const place = source && placeOfSource(source, session.id);
  if (!place) return undefined;
  if (place.query === undefined) return placeUri(place.path);
  const uri = monaco.Uri.from({ scheme: DEBUG_SCHEME, path: place.path, query: place.query });
  named.set(uri.toString(), { session, source });
  return uri;
}

/** The texts that only adapters have. `sessions`: those that run. */
export function startDebugSources(sessions: () => readonly DebugSession[]): void {
  resources.register(DEBUG_SCHEME, (uri) => {
    const read = async () => {
      const query = new URLSearchParams(uri.query);
      const known = named.get(uri.toString());
      const session = known?.session ?? sessions().find(({ id }) => id === query.get("session"));
      const source = known?.source ?? { path: uri.path, sourceReference: Number(query.get("ref")) };
      if (!session || session.ended.peek()) throw new Error(t("The debug session that has this source is over."));
      return new TextEncoder().encode(await session.source(source));
    };
    return {
      read: async () => {
        const bytes = await read();
        return { bytes, version: { mtime: 0, size: bytes.length }, readonly: true };
      },
      stat: async () => ({ mtime: 0, size: -1 }),
      write: () => Promise.reject(new Error(t("This source cannot be changed."))),
    };
  });
}
/** Its sources cannot be read any more. */
export function forgetSources(session: DebugSession): void {
  for (const [uri, one] of named) if (one.session === session) named.delete(uri);
}
