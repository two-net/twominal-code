// Two Vim modes on one editor would both act on every key. When an extension
// that brings its own is enabled, the built-in one switches off and says so
// (SRS VIM-11). The setting stays as it is, so the built-in mode comes back
// when the extension is disabled.

import { t } from "../../base/l10n";
import { notifications } from "../notifications/notifications";
import { suspendedBy, vimWanted } from "./vimMode";

export interface EnabledExtension {
  /** `publisher.name`, in any case. */
  id: string;
  name: string;
}

/** The Visual Studio Marketplace's Vim modes, in lower case. */
const VIM_EXTENSIONS: ReadonlySet<string> = new Set(["vscodevim.vim", "asvetliakov.vscode-neovim", "74th.vimstyle", "auiworks.amvim"]);

export const isVimExtension = (id: string) => VIM_EXTENSIONS.has(id.toLowerCase());

export function suspendedMessage(extension: { name: string }): string {
  return t("Built-in Vim mode is off because the extension {0} is enabled. It comes back when you disable the extension.", extension.name);
}

/** The extension host calls this with everything that is enabled, at its start and on every change. */
export function enabledExtensionsChanged(extensions: readonly EnabledExtension[]): void {
  const before = suspendedBy.peek();
  const found = extensions.find((e) => isVimExtension(e.id));
  if (found?.id.toLowerCase() === before?.id.toLowerCase()) return;
  suspendedBy.value = found && { id: found.id, name: found.name };
  // Someone who never turned it on has lost nothing.
  if (!vimWanted.peek()) return;
  if (found) notifications.info(suspendedMessage(found));
  else notifications.info(t("Built-in Vim mode is on again."));
}
