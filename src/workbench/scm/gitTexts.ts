// Files as Git has them: "git:" addresses, in the form that VS Code's Git
// extension gives them, so that other extensions can name and open them.

import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import { repositoryFor } from "./scmService";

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

/** "HEAD~2", "v1.0^{}", "stash@{0}", a hash: but nothing that git would take for an option. */
const isRef = (ref: string) => ref === "" || /^[^-:\s][^:\s]*$/.test(ref);

async function read(uri: monaco.Uri): Promise<Uint8Array> {
  const { path, ref } = readGitUri(uri);
  if (ref === NOTHING) return new Uint8Array();
  const repository = repositoryFor(path);
  const rel = repository?.rel(path);
  if (!repository || rel === undefined) throw new Error(t("{0} is in no repository of this window.", path));
  if (!isRef(ref)) throw new Error(t('"{0}" names no commit.', ref));
  if (ref === "~") return repository.bytesAt("", rel).catch(() => repository.bytesAt("HEAD", rel));
  return repository.bytesAt(ref, rel);
}

export function startGitTexts(): void {
  resources.register("git", (uri) => ({
    read: async () => {
      const bytes = await read(uri);
      return { bytes, version: { mtime: 0, size: bytes.length }, readonly: true };
    },
    stat: async () => ({ mtime: 0, size: (await read(uri)).length }),
    write: () => Promise.reject(new Error(t("What is in Git cannot be changed in an editor."))),
  }));
}
