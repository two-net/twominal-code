// What was copied or dragged, kept while extensions look at it: a file's
// content is read when an extension asks for it.

import { createFileDataTransferItem, createStringDataTransferItem, VSDataTransfer } from "monaco-editor/base/common/dataTransfer";
import { t } from "../../../base/l10n";
import { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { TransferData } from "../../../extension-host/protocol/languages";
import { RESOURCES_DRAG_TYPE } from "../../editor/Tabs";
import { canPlace, pathsOfDrop } from "../../ui/systemDrop";

export class Transfers {
  private readonly open = new Map<number, (() => Promise<Uint8Array>)[]>();
  private last = 0;

  async add(transfer: VSDataTransfer): Promise<TransferData> {
    const id = ++this.last;
    const files: (() => Promise<Uint8Array>)[] = [];
    const items: TransferData["items"] = [];
    for (const [type, item] of transfer) {
      const file = item.asFile();
      files.push(() => (file ? file.data() : Promise.reject(new Error(t("This is not a file.")))));
      items.push(file ? { type, file: { name: file.name, uri: file.uri } } : { type, text: await item.asString() });
    }
    this.open.set(id, files);
    return { id, items };
  }
  read(id: number, index: number): Promise<Uint8Array> {
    return this.open.get(id)?.[index]?.() ?? Promise.reject(new Error(t("What was pasted or dropped is gone.")));
  }
  release(id: number): void {
    this.open.delete(id);
  }
}

const ofRun = new WeakMap<HostRun, Transfers>();
export function transfersOf(run: HostRun): Transfers {
  let found = ofRun.get(run);
  if (!found) ofRun.set(run, (found = new Transfers()));
  return found;
}

/** The addresses of files, in the form that is usual for them. */
const uriList = (paths: readonly string[]) => paths.map((path) => monaco.Uri.file(path).toString()).join("\r\n");

/** The kinds of data in a drag, by the names that extensions have for them. */
export const typesOf = (data: DataTransfer | null): string[] => (data ? [...data.types].map((type) => (type === "Files" ? "files" : type === RESOURCES_DRAG_TYPE ? "text/uri-list" : type.toLowerCase())) : []);

/** Reads what is dropped. That has to be done at once, so it is not a promise. */
export function readDrop(data: DataTransfer | null): VSDataTransfer {
  const transfer = new VSDataTransfer();
  if (!data) return transfer;
  for (const type of data.types) {
    if (type === "Files") continue;
    // The web view keeps it to itself where files are.
    if (type === "text/uri-list" && canPlace(data)) {
      transfer.replace(type, createStringDataTransferItem(pathsOfDrop(data).then(uriList)));
      continue;
    }
    const text = data.getData(type);
    if (type === RESOURCES_DRAG_TYPE) transfer.replace("text/uri-list", createStringDataTransferItem(uriList(JSON.parse(text) as string[])));
    else if (!transfer.has(type)) transfer.append(type, createStringDataTransferItem(text));
  }
  for (const file of data.files) transfer.append(file.type || "application/octet-stream", createFileDataTransferItem(file.name, undefined, async () => new Uint8Array(await file.arrayBuffer())));
  return transfer;
}
