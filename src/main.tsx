// Starts the workbench in this window.

import "./styles.css";
import "./workbench/workbench.css";
import { render } from "preact";
import { windowContext } from "./platform/ipc";
import { setOS } from "./base/os";
import { join } from "./base/paths";
import { setProduct } from "./workbench/product";
import { startServices } from "./workbench/services";
import { monacoNotificationBridge, notifications } from "./workbench/notifications/notifications";
import { startGlobalContextKeys } from "./workbench/context";
import { configuration } from "./workbench/config/configuration";
import { startLayout } from "./workbench/layout/layoutContribution";
import { startCommandsQuickAccess } from "./workbench/quickinput/commandsQuickAccess";
import { startWindowCommands } from "./workbench/window/windowContribution";
import { startOutput } from "./workbench/output/outputContribution";
import { mainLog, startMainLog } from "./workbench/output/output";
import { startExplorer } from "./workbench/explorer/explorerContribution";
import { registerDefaultKeybindings } from "./workbench/keybindings/defaults";
import defaultKeybindings from "./workbench/keybindings/defaultKeybindings.json";
import { startKeyboardDispatcher } from "./workbench/keybindings/dispatcher";
import { editorAreaContent, Workbench } from "./workbench/layout/Workbench";
import { Welcome } from "./workbench/welcome/Welcome";
import { h } from "preact";
import { error as logError } from "@tauri-apps/plugin-log";

// Uncaught errors go to the app log (stderr and the log file) as well as the console.
window.addEventListener("error", (e) => void logError(`Uncaught: ${e.error?.stack ?? e.message}`));
window.addEventListener("unhandledrejection", (e) => void logError(`Unhandled rejection: ${e.reason?.stack ?? e.reason}`));

async function start(): Promise<void> {
  const context = await windowContext();
  setOS(context.os);
  setProduct(context);
  document.title = context.target ? `${context.target.name} — ${context.productName}` : context.productName;

  startServices(monacoNotificationBridge);
  startGlobalContextKeys();
  await startMainLog().catch((err) => console.error(err));
  await configuration
    .loadUser(join(context.paths.userDir, "settings.json"))
    .catch((err) => notifications.error(`Cannot read your settings: ${err?.message ?? err}`));

  startLayout();
  startCommandsQuickAccess();
  startWindowCommands();
  startOutput();
  startExplorer();
  registerDefaultKeybindings(defaultKeybindings);
  startKeyboardDispatcher();

  editorAreaContent.value = () => h(Welcome, {});
  render(h(Workbench, {}), document.getElementById("workbench")!);
  mainLog.info(`Window ${context.label} started`);
}

start().catch((err) => {
  console.error(err);
  void logError(`Window start failed: ${err?.stack ?? err}`);
  const root = document.getElementById("workbench")!;
  root.textContent = `Twominal Code could not start this window: ${err?.message ?? err}`;
  root.className = "fatal-error";
});
