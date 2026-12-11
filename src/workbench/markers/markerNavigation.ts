// Going to problems: opening one from the Problems panel, and F8 / ⇧F8,
// which go through every file's problems in turn, as VS Code's "Go to Next
// Problem in Files" does.

import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { editors, inputPath } from "../editor/editors";
import { markerPath, readMarkers, type Marker } from "./markers";

interface MarkerController {
  showAtMarker(marker: Marker): void;
}

const rangeOf = (m: Marker): monaco.IRange => ({ startLineNumber: m.startLineNumber, startColumn: m.startColumn, endLineNumber: m.endLineNumber, endColumn: m.endColumn });

/** Opens a marker's file with the marker selected. */
export async function openMarker(marker: Marker, options: { preview?: boolean; preserveFocus?: boolean } = {}): Promise<void> {
  const selection = rangeOf(marker);
  if (marker.resource.scheme === "file") {
    await editors.openFile(markerPath(marker.resource), { ...options, selection });
    return;
  }
  // An untitled editor's problem.
  const file = textFiles.files.peek().find((f) => f.resource.toString() === marker.resource.toString());
  if (file) editors.openInput({ kind: "text", id: file.resource.toString(), file }, { ...options, selection });
}

/** Markers in navigation order: by file, then position. */
function ordered(): Marker[] {
  return readMarkers().sort((a, b) => {
    const pa = markerPath(a.resource);
    const pb = markerPath(b.resource);
    return pa.localeCompare(pb) || a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn;
  });
}

/** The next (or previous) marker after the cursor, across files, wrapping around. */
export function adjacentMarker(markers: readonly Marker[], path: string | undefined, position: { lineNumber: number; column: number } | undefined, forward: boolean): Marker | undefined {
  if (markers.length === 0) return undefined;
  const key = (m: Marker) => [markerPath(m.resource), m.startLineNumber, m.startColumn] as const;
  const compare = (a: readonly [string, number, number], b: readonly [string, number, number]) => a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2];
  const here = [path ?? "", position?.lineNumber ?? 0, position?.column ?? 0] as const;
  if (forward) return markers.find((m) => compare(key(m), here) > 0) ?? markers[0];
  return [...markers].reverse().find((m) => compare(key(m), here) < 0) ?? markers[markers.length - 1];
}

export async function goToProblem(forward: boolean): Promise<void> {
  const editor = editors.activeCodeEditor();
  const input = editors.activeInput;
  const path = input ? inputPath(input) : undefined;
  const marker = adjacentMarker(ordered(), path, editor?.getPosition() ?? undefined, forward);
  if (!marker) return;
  await openMarker(marker, { preview: true });
  const target = editors.activeCodeEditor();
  // Monaco's problem widget, as VS Code shows it.
  target?.getContribution<MarkerController & monaco.editor.IEditorContribution>("editor.contrib.markerController")?.showAtMarker(marker);
  target?.focus();
}
