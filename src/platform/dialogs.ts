// The system's dialogs for files and folders. What they give is spelled as the
// app spells paths (src/base/paths.ts).

import { open, save, type OpenDialogOptions, type SaveDialogOptions } from "@tauri-apps/plugin-dialog";
import { spelled } from "../base/paths";

export type { DialogFilter } from "@tauri-apps/plugin-dialog";

/** One file or folder; null if the dialog was cancelled. */
export async function chooseOne(options: Omit<OpenDialogOptions, "multiple">): Promise<string | null> {
  const path = await open({ ...options, multiple: false });
  return path && spelled(path);
}

/** Several files or folders; none if the dialog was cancelled. */
export async function chooseSeveral(options: Omit<OpenDialogOptions, "multiple">): Promise<string[]> {
  return ((await open({ ...options, multiple: true })) ?? []).map(spelled);
}

/** Where to save; null if the dialog was cancelled. */
export async function chooseTarget(options: SaveDialogOptions): Promise<string | null> {
  const path = await save(options);
  return path && spelled(path);
}
