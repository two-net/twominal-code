// What was copied or dragged, on its way to an extension.

import type * as vscode from "vscode";
import type { TransferData } from "../protocol/languages";
import { DataTransfer, DataTransferItem } from "./api/objects";
import type { Host } from "./host";

/** The bytes of a file come when they are asked for. */
export const toTransfer = (host: Host, { id, items }: TransferData): DataTransfer =>
  new DataTransfer(
    items.map(({ type, text, file }, index) => {
      const content = file && { name: file.name, uri: file.uri as vscode.Uri | undefined, data: () => host.window.languages.transferred(id, index) };
      return [type, new DataTransferItem(text ?? "", content)] as const;
    }),
  );
