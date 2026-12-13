// The API's addresses, positions and ranges as the window has them: Monaco's,
// which count lines and columns from one. On the way they count from zero.

import { monaco } from "../../editor-core/monaco";
import type { SharedTypes } from "../protocol/codec";

type Numbers = [number, number, number, number];

/** A snippet's text, so that it is not taken for plain text. */
export class Snippet {
  constructor(readonly snippet: string) {}
}

/** Something that the host has, which gets the object for it (node/references.ts). */
export class Reference {
  constructor(
    readonly kind: string,
    readonly data: unknown,
  ) {}
}

export const windowTypes: SharedTypes = {
  encode(value) {
    if (value instanceof monaco.Uri) return ["uri", [value.scheme, value.authority, value.path, value.query, value.fragment]];
    if (value instanceof monaco.Position) return ["position", [value.lineNumber - 1, value.column - 1]];
    if (value instanceof monaco.Selection) return ["selection", [value.selectionStartLineNumber - 1, value.selectionStartColumn - 1, value.positionLineNumber - 1, value.positionColumn - 1]];
    if (value instanceof monaco.Range) return ["range", [value.startLineNumber - 1, value.startColumn - 1, value.endLineNumber - 1, value.endColumn - 1]];
    if (value instanceof Reference) return ["reference", [value.kind, value.data]];
    if (value instanceof Snippet) return ["snippet", value.snippet];
    return undefined;
  },
  decode(type, data) {
    switch (type) {
      case "uri": {
        const [scheme, authority, path, query, fragment] = data as [string, string, string, string, string];
        return monaco.Uri.from({ scheme, authority, path, query, fragment });
      }
      case "position": {
        const [line, character] = data as [number, number];
        return new monaco.Position(line + 1, character + 1);
      }
      case "selection":
      case "range": {
        const [a, b, c, d] = (data as Numbers).map((n) => n + 1) as Numbers;
        return type === "range" ? new monaco.Range(a, b, c, d) : new monaco.Selection(a, b, c, d);
      }
      case "snippet":
        return new Snippet(data as string);
      case "color":
        return { id: data };
      // "location", "markdown" and "icon" are plain objects here.
      default:
        return data;
    }
  },
};
