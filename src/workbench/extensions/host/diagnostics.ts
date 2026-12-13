// Problems between the window and the extension host (SRS EXT-6): those of
// extensions go to the editors and the Problems view, and extensions hear of
// those that the window has found, such as a task's.

import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IMarkerService } from "monaco-editor/platform/markers/common/markers";
import { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { DiagnosticData, WindowLanguages } from "../../../extension-host/protocol/languages";
import { monacoUri } from "./documents";
import { diagnosticData, markerOf } from "./languageData";

export function diagnosticServices({ host, store }: HostRun): Pick<WindowLanguages, "onDiagnostics"> {
  const service = StandaloneServices.get(IMarkerService);
  /** The files of each of the host's collections. */
  const owners = new Map<string, Map<string, monaco.Uri>>();
  const clear = (owner: string) => {
    service.remove(owner, [...(owners.get(owner)?.values() ?? [])]);
    owners.delete(owner);
  };
  store.add({ dispose: () => [...owners.keys()].forEach(clear) });

  /** What the host was told last of each file, so that it does not hear of its own problems. */
  const told = new Map<string, string>();
  const tell = (uris: readonly monaco.Uri[]) => {
    const files: { uri: monaco.Uri; diagnostics: DiagnosticData[] }[] = [];
    for (const uri of uris) {
      const diagnostics = service.read({ resource: uri }).filter((marker) => !owners.has(marker.owner)).map(diagnosticData);
      const [key, text] = [uri.toString(), diagnostics.length ? JSON.stringify(diagnostics) : ""];
      if ((told.get(key) ?? "") === text) continue;
      if (text) told.set(key, text);
      else told.delete(key);
      files.push({ uri, diagnostics });
    }
    if (files.length) host.languages.onMarkers(files);
  };
  // The host takes nothing yet while its services are made.
  let ended = false;
  store.add({ dispose: () => void (ended = true) });
  queueMicrotask(() => {
    if (ended) return;
    tell([...new Map(service.read().map(({ resource }) => [resource.toString(), resource])).values()]);
    store.add(monaco.editor.onDidChangeMarkers((uris) => tell(uris)));
  });

  return {
    onDiagnostics: (owner, files) => {
      if (!files) return clear(owner);
      if (!owners.has(owner)) owners.set(owner, new Map());
      const own = owners.get(owner)!;
      for (const { uri: given, diagnostics } of files) {
        const uri = monacoUri(given);
        if (diagnostics.length) own.set(uri.toString(), uri);
        else own.delete(uri.toString());
        service.changeOne(owner, uri, diagnostics.map(markerOf));
      }
    },
  };
}
