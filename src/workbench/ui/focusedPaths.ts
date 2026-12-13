// The files that the focused row of a view is about, whichever view it is:
// "Copy Path" in the Explorer means the selected files, not the one in the
// editor.

const sources: (() => readonly string[])[] = [];

/** `paths` says which files are meant while the focus is in the view, and none otherwise. */
export function addFocusedPaths(paths: () => readonly string[]): void {
  sources.push(paths);
}

export function focusedPaths(): readonly string[] {
  for (const paths of sources) {
    const found = paths();
    if (found.length) return found;
  }
  return [];
}
