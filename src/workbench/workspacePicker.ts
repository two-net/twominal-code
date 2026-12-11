// Choosing among the workspace folders: the picker VS Code shows when a
// command needs one folder of several, and the "active" folder (that of the
// active editor).

import { dirname } from "../base/paths";
import { editors, inputPath } from "./editor/editors";
import { quickInput } from "./quickinput/quickinput";
import { tildify } from "./ui/paths";
import { folderOf, workspaceFolders, type WorkspaceFolder } from "./workspace";

/** One folder: the only one, or the one picked (undefined if cancelled). */
export async function pickWorkspaceFolder(placeholder: string): Promise<WorkspaceFolder | undefined> {
  const folders = workspaceFolders.peek();
  if (folders.length <= 1) return folders[0];
  const picked = await quickInput.pick(
    folders.map((f) => ({ label: f.name, description: tildify(dirname(f.path)), icon: "root-folder", folder: f })),
    { placeholder, matchOnDescription: true },
  );
  return picked?.folder;
}

/** The active editor's folder, else the first. */
export function activeWorkspaceFolder(): WorkspaceFolder | undefined {
  const input = editors.activeInput;
  const path = input ? inputPath(input) : undefined;
  return (path ? folderOf(path) : undefined) ?? workspaceFolders.peek()[0];
}
