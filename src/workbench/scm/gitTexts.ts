// What is at the addresses of files in Git (gitUris.ts).

import { t } from "../../base/l10n";
import type { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import { NOTHING, readGitUri } from "./gitUris";
import { repositoryFor } from "./scmService";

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
