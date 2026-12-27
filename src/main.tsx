// Starts the workbench in this window. start.ts loads it, behind the splash screen.

import "./workbench/workbench.css";
import { render } from "preact";
import { t } from "./base/l10n";
import { windowContext } from "./platform/ipc";
import { setOS } from "./base/os";
import { allowAnimation } from "./base/motion";
import { splash } from "./splash";
import { join } from "./base/paths";
import { setProduct } from "./workbench/product";
import { startServices } from "./workbench/services";
import { monacoNotificationBridge, notifications } from "./workbench/notifications/notifications";
import { startGlobalContextKeys } from "./workbench/context";
import { startFocusKeys } from "./workbench/views/focus";
import { startClipboard } from "./workbench/clipboard";
import { startContextMenus } from "./workbench/ui/contextMenu";
import { startHovers } from "./workbench/ui/hover";
import { startListCommands } from "./workbench/ui/listCommands";
import { startKeepFocus } from "./workbench/ui/keepFocus";
import { startRowFocus } from "./workbench/ui/rowKeys";
import { startRowKinds } from "./workbench/ui/rowKind";
import { startNotifications } from "./workbench/notifications/notificationsContribution";
import { startWebviews } from "./workbench/webviews/webviewCommands";
import { startMenus } from "./workbench/menus";
import { configuration } from "./workbench/config/configuration";
import "./workbench/language/languageContribution";
import { startLayout } from "./workbench/layout/layoutContribution";
import { startCommandsQuickAccess } from "./workbench/quickinput/commandsQuickAccess";
import { startWindowCommands } from "./workbench/window/windowContribution";
import { startOutput } from "./workbench/output/outputContribution";
import { startProblems } from "./workbench/markers/markersContribution";
import { startAutomaticTasks, startTasks } from "./workbench/tasks/tasksContribution";
import { startSnippets } from "./workbench/snippets/snippets";
import { afterExtensionsStart, announceRecommendations, announceSafeMode, startExtensions } from "./workbench/extensions/extensionsContribution";
import { afterStartUpdates, startUpdates } from "./workbench/update/updateContribution";
import { loadExtensions } from "./workbench/extensions/extensionsService";
import { prepareExtensionHost, startExtensionHost } from "./workbench/extensions/host/hostService";
import { askForTrust, startTrust } from "./workbench/trust/trust";
import { startTrustViews } from "./workbench/trust/trustContribution";
import { mainLog, startMainLog } from "./workbench/output/output";
import { startExplorer } from "./workbench/explorer/explorerContribution";
import { registerDefaultKeybindings } from "./workbench/keybindings/defaults";
import { formattingKeys } from "./workbench/editor/formatting";
import defaultKeybindings from "./workbench/keybindings/defaultKeybindings.json";
import { harnessKeys } from "./workbench/agents/harness/harnessKeys";
import { startKeyboardDispatcher } from "./workbench/keybindings/dispatcher";
import { Workbench } from "./workbench/layout/Workbench";
import { h } from "preact";
import { setEditorSettings } from "./editor-core/settings";
import { startMonaco } from "./editor-core/monaco";
import { loadCodeFont } from "./editor-core/fonts";
import { startThemes } from "./workbench/themes/themesContribution";
import { startScreenReader } from "./workbench/accessibility/screenReader";
import { startMotion } from "./workbench/motion/motionContribution";
import { startFonts } from "./workbench/fonts/fontsContribution";
import { startWorkspace } from "./workbench/workspace";
import { startEditors } from "./workbench/editor/editorContribution";
import { startEditorStatus } from "./workbench/editor/editorStatus";
import { editors } from "./workbench/editor/editors";
import { monacoOverrides, startMonacoBridge } from "./workbench/editor/monacoBridge";
import { startEditorHistory } from "./workbench/editor/history";
import { startFilesQuickAccess } from "./workbench/quickinput/filesQuickAccess";
import { startEditorQuickAccess } from "./workbench/quickinput/editorQuickAccess";
import { startEditorsQuickAccess } from "./workbench/quickinput/editorsQuickAccess";
import { startViewQuickAccess } from "./workbench/quickinput/viewQuickAccess";
import { startFileIndex } from "./workbench/quickinput/fileIndex";
import { startSearch } from "./workbench/search/searchContribution";
import { startPreferences, startUserPreferences } from "./workbench/preferences/preferencesContribution";
import { loadWorkspaceState, restoreEditors, restoreLayout, restoreMemento, restoreSearchInputs, startSession } from "./workbench/session/session";
import { startAppState } from "./workbench/session/appState";
import { announceRecovery, openStartupFiles } from "./workbench/window/windowContribution";
import { startTerminal } from "./workbench/terminal/terminalContribution";
import { startAccounts } from "./workbench/accounts/accountsContribution";
import { startLinks } from "./workbench/links/links";
import { startComments } from "./workbench/comments/commentsContribution";
import { startTesting } from "./workbench/testing/testingContribution";
import { startJsonSchemas } from "./workbench/jsonSchemas";
import { startScm } from "./workbench/scm/scmContribution";
import { startNotebooks } from "./workbench/notebook/notebookContribution";
import { startPdf } from "./workbench/pdf/pdfContribution";
import { startVideo } from "./workbench/video/videoContribution";
import { startTimeline } from "./workbench/timeline/timelineContribution";
import { startDebug } from "./workbench/debug/debugContribution";
import { startImport } from "./workbench/import/importContribution";
import { startMenuKeys } from "./workbench/ui/menuKeys";
import { startSystemDrop } from "./workbench/ui/systemDrop";
import { startVim, vimReady } from "./workbench/vim/vimContribution";
import { loadAgents, startAgents } from "./workbench/agents/agentsContribution";
import { afterStartAgentUpdates } from "./workbench/agents/agentUpdates";

startSystemDrop();
startMenuKeys();

/** Resolves once the window takes input; throws if it cannot start. */
export async function start(): Promise<void> {
  splash.stage(t("Reading your settings"));
  // The rest of the start does not wait for it; what is drawn does.
  const codeFont = loadCodeFont().catch((err) => mainLog.error(`Cannot load the code font: ${err?.message ?? err}`));
  const context = await windowContext();
  setOS(context.os);
  setProduct(context);

  startServices({ notificationService: monacoNotificationBridge, ...monacoOverrides });
  startGlobalContextKeys();
  startMenus();
  startFocusKeys();
  startListCommands();
  startRowKinds();
  startRowFocus();
  startKeepFocus();
  startContextMenus();
  startHovers();
  await startMainLog().catch((err) => console.error(err));
  setEditorSettings(configuration);
  await configuration
    .loadUser(join(context.paths.userDir, "settings.json"))
    .catch((err) => notifications.error(t("Cannot read your settings: {0}", err?.message ?? err)));
  splash.stage(t("Opening the workspace"));
  // What the user trusts decides which of the workspace's settings count.
  await startTrust();
  await startWorkspace();
  startMonaco(() => editors.activeCodeEditor() ?? null);
  startMonacoBridge();
  startClipboard();
  startJsonSchemas();
  startScreenReader();
  startMotion();
  startThemes();
  splash.stage(t("Restoring the session"));
  const [saved] = await Promise.all([loadWorkspaceState(), startAppState(context.label).catch((err) => mainLog.error(`Cannot read what is kept for every window: ${err?.message ?? err}`))]);
  restoreMemento(saved);

  startTrustViews();
  startLayout();
  startNotifications();
  startCommandsQuickAccess();
  startWindowCommands();
  startOutput();
  startProblems();
  startEditors();
  startEditorStatus();
  startWebviews();
  startExplorer();
  restoreSearchInputs(saved);
  startSearch();
  startEditorHistory();
  startFileIndex();
  startFilesQuickAccess();
  startEditorQuickAccess();
  startEditorsQuickAccess();
  startViewQuickAccess();
  startPreferences();
  startSnippets();
  startTerminal();
  startTasks();
  startDebug();
  startScm();
  startTimeline();
  startNotebooks();
  startPdf();
  startVideo();
  startTesting();
  startComments();
  startAccounts();
  startExtensions();
  startUpdates();
  startAgents();
  startVim();
  // Key bindings, layout and editors are restored after this: they can be an
  // extension's. Safe mode does not wait for extensions (SRS EXT-14, SPL-7).
  if (!context.safeMode) {
    splash.stage(t("Loading extensions"));
    prepareExtensionHost();
    await loadExtensions();
    splash.stage(t("Restoring the session"));
  }
  registerDefaultKeybindings([...defaultKeybindings, ...harnessKeys, ...formattingKeys]);
  await startUserPreferences();
  startKeyboardDispatcher();

  await codeFont;
  startFonts();
  restoreLayout(saved);
  render(h(Workbench, {}), document.getElementById("workbench")!);
  await vimReady();
  await restoreEditors(saved);
  startSession();
  // What was restored is drawn before the next frame, and is not a change. The
  // splash screen fades from that frame on, so this comes first.
  requestAnimationFrame(allowAnimation);
  splash.ready();
  mainLog.info(`Window ${context.label} started${splash.timing()}`);
  // Only in the build that `npm run perf` makes (SRS 5.1).
  if (import.meta.env.VITE_PERF) {
    const readyAt = Date.now();
    requestAnimationFrame(() => setTimeout(() => void import("./perf/measure").then(({ measure }) => measure({ readyAt, drawnAt: Date.now() }))));
  }

  if (context.recovered) announceRecovery();
  afterStart(context.filesToOpen).catch((err) => {
    mainLog.error(`After the start: ${err?.message ?? err}\n${err?.stack ?? ""}`);
    notifications.error(t("Something went wrong while starting: {0}", err?.message ?? err));
  });
}

/** What the window can be used without. */
async function afterStart(filesToOpen: readonly string[]): Promise<void> {
  announceSafeMode();
  startExtensionHost();
  void loadAgents();
  await openStartupFiles(filesToOpen);
  void askForTrust().then(startAutomaticTasks);
  void startLinks().catch((err) => mainLog.error(`Links to the app do not arrive: ${err?.message ?? err}`));
  void announceRecommendations();
  void afterExtensionsStart();
  afterStartUpdates();
  afterStartAgentUpdates();
  startImport();
}
