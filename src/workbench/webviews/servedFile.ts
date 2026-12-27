// A file on the disk as an address that the window can load a part of at a
// time, as a video needs it: it can have several gigabytes. The server for the
// pages of extensions gives it out (webview_server.rs), under a token of its own.

import { monaco } from "../../editor-core/monaco";
import type { Version } from "../../editor-core/resources";
import { pageOrigin, pagePath } from "../../extension-host/protocol/webviews";
import { webviewPort, webviewRemove, webviewSet } from "../../platform/ipc";
import { newToken } from "./webview";

export interface ServedFile {
  /** Where the page is that may look into it. */
  readonly page: string;
  /** Where one version of it is, so that nothing of another one is taken for it. */
  address(version: Version): string;
  /** From now on it is not there any more. */
  dispose(): void;
}

/** Gives out one file and a page, and nothing beside them. `owner`: whose port it is, as `publisher.name`. */
export async function serveFile(owner: string, path: string, page: { html: string; policy: string }): Promise<ServedFile> {
  const token = newToken();
  const [port] = await Promise.all([webviewPort(owner), webviewSet(token, { extension: owner, ...page, roots: [path] })]);
  const place = pageOrigin(port) + pagePath(token, monaco.Uri.file(path).path).split("/").map(encodeURIComponent).join("/");
  return {
    page: `${pageOrigin(port)}/${token}/page`,
    address: ({ mtime, size }) => `${place}?${mtime}-${size}`,
    dispose: () => void webviewRemove(token).catch(() => undefined),
  };
}
