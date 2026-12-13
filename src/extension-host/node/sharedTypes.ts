// The API's positions, ranges and addresses on their way to the window and back.

import type { SharedTypes } from "../protocol/codec";
import { isUri, Location, MarkdownString, Position, Range, Selection, SnippetString, ThemeColor, ThemeIcon, Uri } from "./api/basics";
import { findReference } from "./references";

type Numbers = [number, number, number, number];
const numbers = (range: { start: { line: number; character: number }; end: { line: number; character: number } }): Numbers => [range.start.line, range.start.character, range.end.line, range.end.character];

export const sharedTypes: SharedTypes = {
  encode(value) {
    if (isUri(value)) return ["uri", [value.scheme, value.authority, value.path, value.query, value.fragment]];
    if (value instanceof Position) return ["position", [value.line, value.character]];
    if (value instanceof Selection) return ["selection", [value.anchor.line, value.anchor.character, value.active.line, value.active.character]];
    if (value instanceof Range) return ["range", numbers(value)];
    if (value instanceof Location) return ["location", { uri: value.uri, range: value.range }];
    if (value instanceof MarkdownString) return ["markdown", { ...value }];
    if (value instanceof SnippetString) return ["snippet", value.value];
    if (value instanceof ThemeColor) return ["color", value.id];
    if (value instanceof ThemeIcon) return ["icon", { id: value.id, color: value.color?.id }];
    return undefined;
  },
  decode(type, data) {
    switch (type) {
      case "uri": {
        const [scheme, authority, path, query, fragment] = data as [string, string, string, string, string];
        return Uri.from({ scheme, authority, path, query, fragment });
      }
      case "position":
        return new Position(...(data as [number, number]));
      case "selection":
        return new Selection(...(data as Numbers));
      case "range":
        return new Range(...(data as Numbers));
      case "location": {
        const { uri, range } = data as Location;
        return new Location(uri, range);
      }
      case "markdown":
        return Object.assign(new MarkdownString(), data);
      case "snippet":
        return new SnippetString(data as string);
      case "color":
        return new ThemeColor(data as string);
      case "icon": {
        const { id, color } = data as { id: string; color?: string };
        return new ThemeIcon(id, color === undefined ? undefined : new ThemeColor(color));
      }
      case "reference":
        return findReference(data as [string, unknown]);
      default:
        return data;
    }
  },
};
