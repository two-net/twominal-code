// What is only drawn, and can be had as text: see `readAsText.ts`.

export interface Readable {
  /** The title of the editor. */
  name: string;
  text: string;
  /** The newest is at the end: the cursor goes there. */
  fromEnd?: boolean;
}

const sources: (() => Readable | undefined)[] = [];

/** Adds something that can be read as text. `find` says what there is now, if it is what the user is at. */
export function registerReadable(find: () => Readable | undefined): void {
  sources.push(find);
}

export function findReadable(): Readable | undefined {
  for (const find of sources) {
    const found = find();
    if (found) return found;
  }
  return undefined;
}
