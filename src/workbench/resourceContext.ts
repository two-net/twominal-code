// The context keys that say which file a menu or an editor is about.

import { basename, dirname, extname } from "../base/paths";
import { languageFor } from "../editor-core/languages";
import { monaco } from "../editor-core/monaco";

export interface ResourceContext extends Record<string, unknown> {
  resource: string;
  resourceScheme: string;
  resourceFilename: string;
  resourceExtname: string;
  resourceDirname: string;
  resourcePath: string;
  resourceLangId: string;
  resourceSet: boolean;
  isFileSystemResource: boolean;
}

/** For a file by its path, or anything with an address. `language`: where it is known. */
export function resourceContext(resource: string | monaco.Uri | undefined, language?: string): ResourceContext {
  const uri = typeof resource === "string" ? monaco.Uri.file(resource) : resource;
  const path = typeof resource === "string" ? resource : (uri?.fsPath ?? "");
  return {
    resource: uri?.toString() ?? "",
    resourceScheme: uri?.scheme ?? "",
    resourceFilename: path && basename(path),
    resourceExtname: path && extname(path),
    resourceDirname: path && dirname(path),
    resourcePath: path,
    resourceLangId: language ?? (path ? (languageFor(path) ?? "plaintext") : ""),
    resourceSet: !!uri,
    isFileSystemResource: uri?.scheme === "file",
  };
}
