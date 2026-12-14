// What each system calls its own things, with the texts of VS Code, so that a
// language pack knows them.

import { plural, t } from "../../base/l10n";
import { isMac, isWindows } from "../../base/os";

export const revealTitle = (): string => (isMac() ? t("Reveal in Finder") : isWindows() ? t("Reveal in File Explorer") : t("Open Containing Folder"));
export const moveToTrash = (): string => (isWindows() ? t("Move to Recycle Bin") : t("Move to Trash"));
export const canRestore = (count: number): string =>
  isWindows()
    ? plural(count, "You can restore this file from the Recycle Bin.", "You can restore these files from the Recycle Bin.")
    : plural(count, "You can restore this file from the Trash.", "You can restore these files from the Trash.");
