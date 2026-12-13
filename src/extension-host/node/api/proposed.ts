// API that is not stable yet (SRS EXT-12). Only the extensions that come with
// the app get it, as in VS Code, and only what they need of it: each
// proposal that their manifest names and that is known here.
//
// Installed ones get none. Some of them offer themselves for such a thing as
// they start, and would fail there and then although nothing else is missing.
// So they can: nobody asks them, as what they offer is not in this app.

import type * as vscode from "vscode";
import type { Extension } from "../extension";
import type { Api } from "../host";
import { ExtensionKind } from "./enums";
import { Uri } from "./basics";
import { Disposable, EventEmitter } from "./events";
import { VerboseHover } from "./verboseHover";
import type { ApiParts } from "./api";

/** What a proposal adds, by the namespace that it adds it to. "" is for what is in none. */
type Additions = { [N in keyof Api | ""]?: PropertyDescriptorMap };

/** Where the app says which JSON files its own schemas are for. */
const SCHEMA_REGISTRY = "vscode://schemas/registry.json";

/** The app, as if it were an extension: what it brings along for those that look at manifests. */
const app: vscode.Extension<unknown> = Object.freeze({
  id: "twominal.app",
  extensionUri: Uri.parse("vscode://app/"),
  extensionPath: "",
  isActive: true,
  packageJSON: { publisher: "twominal", name: "app", contributes: { jsonValidationRegistry: [{ url: SCHEMA_REGISTRY }] } },
  extensionKind: ExtensionKind.UI,
  exports: undefined,
  activate: async () => undefined,
});

/** For what never happens here. */
const never = { enumerable: true, value: new EventEmitter<never>().event };
/** Kinds of tabs that this app does not have, so that none is one. */
class TabInputTextMerge {}
class TabInputTextMultiDiff {}

const proposals: Record<string, (parts: ApiParts, extension: Extension) => Additions> = {
  // A hover that can say more or less about the same thing.
  editorHoverVerbosityLevel: () => ({ "": { VerboseHover: { enumerable: true, value: VerboseHover } } }),
  // Who registers such a provider has one for a single text as well, and that one is asked.
  multiDocumentHighlightProvider: () => ({ languages: { registerMultiDocumentHighlightProvider: { enumerable: true, value: () => new Disposable(() => undefined) } } }),
  workspaceTrust: (parts, extension) => {
    const isTrusted = (folder: vscode.Uri) => parts.workspace.isTrusted(folder);
    return {
      workspace: {
        requestWorkspaceTrust: { enumerable: true, value: (options?: { message?: string }) => parts.workspace.requestTrust(extension, options?.message) },
        isResourceTrusted: { enumerable: true, value: isTrusted },
        // Nobody is asked about a folder that they did not open themselves.
        requestResourceTrust: { enumerable: true, value: ({ uri }: { uri: vscode.Uri }) => isTrusted(uri) },
        onDidChangeWorkspaceTrustedFolders: never,
      },
    };
  },
  workspaceFolderLocations: () => ({ workspace: { onDidChangeWorkspaceFolderLocations: never } }),
  envIsConnectionMetered: () => ({ env: { isMeteredConnection: { enumerable: true, value: false }, onDidChangeMeteredConnection: never } }),
  scmValidation: () => ({ "": { SourceControlInputBoxValidationType: { enumerable: true, value: Object.freeze({ Error: 0, Warning: 1, Information: 2 }) } } }),
  tabInputTextMerge: () => ({ "": { TabInputTextMerge: { enumerable: true, value: TabInputTextMerge } } }),
  tabInputMultiDiff: () => ({ "": { TabInputTextMultiDiff: { enumerable: true, value: TabInputTextMultiDiff } } }),
  extensionsAny: (parts, extension) => {
    const { all } = Object.getOwnPropertyDescriptors(parts.extensions.api(extension));
    return { extensions: { allAcrossExtensionHosts: { enumerable: true, get: () => [...(all.get!() as vscode.Extension<unknown>[]), app] } } };
  },
};

/** Takes an offer that nobody will come back to. */
const unasked: PropertyDescriptor = { enumerable: true, value: () => new Disposable(() => undefined) };
const offers: Record<string, () => Additions> = {
  // Ports are not forwarded.
  portsAttributes: () => ({ workspace: { registerPortAttributesProvider: unasked } }),
  // Variables are shown as the debugger describes them.
  debugVisualization: () => ({ debug: { registerDebugVisualizationProvider: unasked, registerDebugVisualizationTreeProvider: unasked } }),
};

/** The API with what is proposed for it, for those that may use that. */
export function withProposed(api: Api, parts: ApiParts, extension: Extension): Api {
  const { builtin, id } = extension.data;
  const { proposals: names } = extension.manifest;
  if (!names.length) return api;
  // It may well do without. If not, this is why it fails.
  if (!builtin) console.info(`${id} asks for API that is not stable yet, which installed extensions do not get here: ${names.join(", ")}`);
  const result: Record<string, unknown> = { ...api };
  for (const name of names) {
    // "name@2" asks for a version of it.
    const known = name.split("@")[0]!;
    const additions = (builtin ? proposals[known]?.(parts, extension) : offers[known]?.()) ?? {};
    for (const [namespace, members] of Object.entries(additions)) {
      if (!namespace) {
        Object.defineProperties(result, members);
        continue;
      }
      // A copy with the same getters: the stable API is the same object for nobody else.
      result[namespace] = Object.create(Object(result[namespace]) as object, members as PropertyDescriptorMap);
    }
  }
  return Object.freeze(result) as unknown as Api;
}
