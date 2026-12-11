// Problems (SRS WB-14): the markers of every file, from every source: the
// editor's language checks, task problem matchers, and later extensions.
// They live in Monaco's marker service, which keeps markers by file whether
// or not an editor has it open, so editors show a task's problems as soon as
// the file opens.

import { signal } from "@preact/signals";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IMarkerService } from "monaco-editor/platform/markers/common/markers";
import { monaco } from "../../editor-core/monaco";

export type Marker = monaco.editor.IMarker;
/** VS Code's id for the Problems view; its keybindings test `${id}.active`. */
export const PROBLEMS_VIEW_ID = "workbench.panel.markers.view";
export const MarkerSeverity = monaco.MarkerSeverity;

/** Bumped when any marker changes. */
export const markersVersion = signal(0);
export const markerCounts = signal({ errors: 0, warnings: 0, infos: 0 });

const service = () => StandaloneServices.get(IMarkerService);

/** Markers of files and untitled editors; not of the diff editor's `git:` sides. */
const SHOWN_SCHEMES = new Set(["file", "untitled"]);

export function resourceOf(path: string): monaco.Uri {
  return monaco.Uri.file(path);
}

/** The path a marker's resource stands for (an untitled editor's name). */
export function markerPath(uri: monaco.Uri): string {
  return uri.scheme === "file" ? uri.fsPath : uri.path;
}

/** Replaces `owner`'s markers of a file. */
export function setMarkers(owner: string, path: string, markers: monaco.editor.IMarkerData[]): void {
  service().changeOne(owner, resourceOf(path), markers);
}

/** Every marker shown in Problems, or `owner`'s, or one file's. */
export function readMarkers(filter: { owner?: string; path?: string } = {}): Marker[] {
  return service()
    .read({ owner: filter.owner, resource: filter.path ? resourceOf(filter.path) : undefined })
    .filter((m) => SHOWN_SCHEMES.has(m.resource.scheme));
}

/** The files `owner` has markers for. */
export function markedPaths(owner: string): string[] {
  return [...new Set(readMarkers({ owner }).map((m) => markerPath(m.resource)))];
}

export function startMarkers(): void {
  let scheduled = false;
  monaco.editor.onDidChangeMarkers(() => {
    // Changes come in bursts (a task's output, a validator's pass).
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const all = readMarkers();
      const count = (severity: monaco.MarkerSeverity) => all.filter((m) => m.severity === severity).length;
      markerCounts.value = { errors: count(MarkerSeverity.Error), warnings: count(MarkerSeverity.Warning), infos: count(MarkerSeverity.Info) };
      markersVersion.value = markersVersion.peek() + 1;
    });
  });
}
