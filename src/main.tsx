// Starts the workbench in this window.

import "./styles.css";
import "./workbench/workbench.css";
import { render } from "preact";
import { windowContext } from "./platform/ipc";
import { setOS } from "./base/os";
import { allowAnimation } from "./base/motion";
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
import { startProblems } from "./workbench/markers/markersContribution";
import { startAutomaticTasks, startTasks } from "./workbench/tasks/tasksContribution";
import { startSnippets } from "./workbench/snippets/snippets";
import { announceRecommendations, startExtensions } from "./workbench/extensions/extensionsContribution";
import { mainLog, startMainLog } from "./workbench/output/output";
import { startExplorer } from "./workbench/explorer/explorerContribution";
import { registerDefaultKeybindings } from "./workbench/keybindings/defaults";
import defaultKeybindings from "./workbench/keybindings/defaultKeybindings.json";
import { startKeyboardDispatcher } from "./workbench/keybindings/dispatcher";
import { Workbench } from "./workbench/layout/Workbench";
import { h } from "preact";
import { setEditorSettings } from "./editor-core/settings";
import { startMonaco } from "./editor-core/monaco";
import { loadCodeFont } from "./editor-core/fonts";
import { startThemes } from "./workbench/themes/themesContribution";
import { startMotion } from "./workbench/motion/motionContribution";
import { startFonts } from "./workbench/fonts/fontsContribution";
import { startWorkspace } from "./workbench/workspace";
import { startEditors } from "./workbench/editor/editorContribution";
import { startEditorStatus } from "./workbench/editor/editorStatus";
import { editors } from "./workbench/editor/editors";
import { startEditorHistory } from "./workbench/editor/history";
import { startFilesQuickAccess } from "./workbench/quickinput/filesQuickAccess";
import { startEditorQuickAccess } from "./workbench/quickinput/editorQuickAccess";
import { startEditorsQuickAccess } from "./workbench/quickinput/editorsQuickAccess";
import { startFileIndex } from "./workbench/quickinput/fileIndex";
import { startSearch } from "./workbench/search/searchContribution";
import { startPreferences, startUserPreferences } from "./workbench/preferences/preferencesContribution";
import { loadWorkspaceState, restoreEditors, restoreLayout, restoreMemento, restoreSearchInputs, startSession } from "./workbench/session/session";
import { openStartupFiles } from "./workbench/window/windowContribution";
import { startTerminal } from "./workbench/terminal/terminalContribution";
import { startScm } from "./workbench/scm/scmContribution";
import { startDebug } from "./workbench/debug/debugContribution";
import { startImport } from "./workbench/import/importContribution";
import { error as logError } from "@tauri-apps/plugin-log";

// Files dragged in from Finder are not opened yet. Refuse them where no view
// accepts them, or WebKit would load the file in place of the workbench.
window.addEventListener("dragover", (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "none";
});
window.addEventListener("drop", (e) => {
  if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
});

// Uncaught errors go to the app log (stderr and the log file) as well as the console.
window.addEventListener("error", (e) => void logError(`Uncaught: ${e.error?.stack ?? e.message}`));
window.addEventListener("unhandledrejection", (e) => {
  // A cancellation is not an error, as in VS Code. Monaco's WebKit clipboard
  // workaround cancels the previous pending write on every click.
  if (e.reason?.name === "Canceled") {
    e.preventDefault();
    return;
  }
  void logError(`Unhandled rejection: ${e.reason?.stack ?? e.reason}`);
});

async function start(): Promise<void> {
  // The rest of the start does not wait for it; what is drawn does.
  const codeFont = loadCodeFont().catch((err) => mainLog.error(`Cannot load the code font: ${err?.message ?? err}`));
  const context = await windowContext();
  setOS(context.os);
  setProduct(context);

  startServices(monacoNotificationBridge);
  startGlobalContextKeys();
  await startMainLog().catch((err) => console.error(err));
  setEditorSettings(configuration);
  await configuration
    .loadUser(join(context.paths.userDir, "settings.json"))
    .catch((err) => notifications.error(`Cannot read your settings: ${err?.message ?? err}`));
  await startWorkspace();
  startMonaco(() => editors.activeCodeEditor() ?? null);
  startMotion();
  startThemes();
  const saved = await loadWorkspaceState();
  restoreMemento(saved);

  startLayout();
  startCommandsQuickAccess();
  startWindowCommands();
  startOutput();
  startProblems();
  startEditors();
  startEditorStatus();
  startExplorer();
  restoreSearchInputs(saved);
  startSearch();
  startEditorHistory();
  startFileIndex();
  startFilesQuickAccess();
  startEditorQuickAccess();
  startEditorsQuickAccess();
  startPreferences();
  startSnippets();
  startTerminal();
  startTasks();
  startDebug();
  startScm();
  startExtensions();
  registerDefaultKeybindings(defaultKeybindings);
  await startUserPreferences();
  startKeyboardDispatcher();

  await codeFont;
  startFonts();
  restoreLayout(saved);
  render(h(Workbench, {}), document.getElementById("workbench")!);
  mainLog.info(`Window ${context.label} started`);
  await restoreEditors(saved);
  // What was restored is drawn before the next frame, and is not a change.
  requestAnimationFrame(allowAnimation);
  startSession();
  await openStartupFiles(context.filesToOpen);
  startAutomaticTasks();
  void announceRecommendations();
  startImport();
}

start().catch((err) => {
  console.error(err);
  // WebKit's stack leaves out the message.
  void logError(`Window start failed: ${err?.message ?? err}\n${err?.stack ?? ""}`);
  const root = document.getElementById("workbench")!;
  root.textContent = `Twominal Code could not start this window: ${err?.message ?? err}`;
  root.className = "fatal-error";
});
