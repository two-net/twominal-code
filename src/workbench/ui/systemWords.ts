// What each system calls its own things, with the texts of VS Code where it has
// them, so that a language pack knows them.

import { plural, t } from "../../base/l10n";
import { isMac, isWindows } from "../../base/os";

export const revealTitle = (): string => (isMac() ? t("Reveal in Finder") : isWindows() ? t("Reveal in File Explorer") : t("Open Containing Folder"));
/** Only on Linux can the user do something about it. */
export const cannotPlay = (name: string): string =>
  isMac() || isWindows()
    ? t("{0} cannot be played. This system does not know its format, or the file is damaged.", name)
    : t("{0} cannot be played. The file is damaged, or the system lacks the GStreamer plugin for its format. For most videos it is in the package gstreamer1.0-libav, or gstreamer1-plugin-libav on Fedora.", name);
export const moveToTrash = (): string => (isWindows() ? t("Move to Recycle Bin") : t("Move to Trash"));
export const canRestore = (count: number): string =>
  isWindows()
    ? plural(count, "You can restore this file from the Recycle Bin.", "You can restore these files from the Recycle Bin.")
    : plural(count, "You can restore this file from the Trash.", "You can restore these files from the Trash.");
