// Files as Git has them: "git:" addresses, in the form that VS Code's Git
// extension gives them, so that other extensions can name and open them.

import { monaco } from "../../editor-core/monaco";

/** Git's name for a folder without files: what was there before something was added. */
export const NOTHING = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** A file at a commit. "" is the index, and "~" what the file on disk is compared with. */
export const gitUri = (path: string, ref: string): monaco.Uri => {
  const uri = monaco.Uri.file(path);
  return uri.with({ scheme: "git", query: JSON.stringify({ path: uri.fsPath, ref }) });
};

export function readGitUri(uri: monaco.Uri): { path: string; ref: string } {
  let data: { path?: unknown; ref?: unknown } = {};
  try {
    data = JSON.parse(uri.query) as typeof data;
  } catch {
    // Without a query it is the last commit.
  }
  return { path: typeof data.path === "string" ? data.path : uri.fsPath, ref: typeof data.ref === "string" ? data.ref : "HEAD" };
}
