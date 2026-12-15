// Two Vim modes on one editor would both act on every key. When an extension
// that brings its own is enabled, the built-in one switches off and says so
// (SRS VIM-11). The setting stays as it is, so the built-in mode comes back
// when the extension is disabled.

import { t } from "../../base/l10n";
import { configuration } from "../config/configuration";
import { notifications } from "../notifications/notifications";
import { suspendedBy, VIM_ENABLED, vimWanted } from "./vimMode";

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

/** The extension host has said what the window starts with. */
let started = false;

/** The extension host calls this with everything that is enabled, at its start and on every change. */
export function enabledExtensionsChanged(extensions: readonly EnabledExtension[]): void {
  const atStart = !started;
  started = true;
  const before = suspendedBy.peek();
  const found = extensions.find((e) => isVimExtension(e.id));
  if (found?.id.toLowerCase() === before?.id.toLowerCase()) return;
  suspendedBy.value = found && { id: found.id, name: found.name };
  // Someone who turned it off has lost nothing.
  if (!vimWanted.peek()) return;
  // Vim mode is on by default (A3), so the extension's own is what most chose,
  // and they were told when they enabled it. Only someone who turned the
  // built-in one on is told again at each start.
  if (atStart && configuration.inspect(VIM_ENABLED).user !== true) return;
  if (found) notifications.info(suspendedMessage(found));
  else notifications.info(t("Built-in Vim mode is on again."));
}
