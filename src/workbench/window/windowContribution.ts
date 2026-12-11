// Window commands: new, close, open folder; and the bridge that runs commands
// chosen from the native menu.

import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { closeWindow, newWindow, openPaths } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";

export function startWindowCommands(): void {
  registerCommand({
    id: "workbench.action.newWindow",
    title: "New Window",
    run: () => newWindow(),
  });
  registerCommand({
    id: "workbench.action.closeWindow",
    title: "Close Window",
    run: () => closeWindow(),
  });
  registerCommand({
    id: "workbench.action.files.openFolder",
    title: "Open Folder...",
    category: "File",
    run: async () => {
      const folder = await open({ directory: true, multiple: false, title: "Open Folder" });
      if (typeof folder === "string") await openPaths([folder]);
    },
  });

  // Menu items arrive as command ids for this window.
  void getCurrentWebviewWindow().listen<string>("menu-command", (event) => {
    void executeCommand(event.payload);
  });
}
