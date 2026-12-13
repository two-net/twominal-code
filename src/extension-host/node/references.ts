// Objects of extensions that the window gives back to them, such as the item
// of a tree whose menu was used. The window has only a name for such an
// object, and here the name becomes the object again.

type Find = (data: unknown) => unknown;
const kinds = new Map<string, Find>();

/** `find` gives the object for what the window knows of it. */
export function registerReference(kind: string, find: Find): void {
  kinds.set(kind, find);
}

/** Undefined if the object is gone. */
export const findReference = ([kind, data]: readonly [string, unknown]): unknown => kinds.get(kind)?.(data);
