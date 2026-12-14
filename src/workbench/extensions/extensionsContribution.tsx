// The Extensions view, its settings and its commands (SRS EXT-2, EXT-14,
// WB-12). The extensions themselves are in src/extension-host.

import { openUrl } from "@tauri-apps/plugin-opener";
import { plural, t } from "../../base/l10n";
import { onExtensionsChanged } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import { workspaceMemento } from "../session/session";
import { openViewContainer, registerViewContainer } from "../views/views";
import { ExtensionPage } from "./ExtensionPage";
import { registerExtensionActions } from "./extensionCommands";
import { setExtensionPage } from "./extensionPages";
import { AUTO_CHECK_SETTING, AUTO_UPDATE_SETTING, UNTRUSTED_SETTING, checkDaily, checkForUpdates, extensionCatalog, installFromVsix, loadExtensions, updateAll } from "./extensionsService";
import { ExtensionsView, ExtensionsViewActions, filterBy, focusExtensionSearch, searchExtensions, showExtensionFilters } from "./ExtensionsView";
import { startEditorPoints } from "./editorPoints";
import { manageModelAccess } from "./host/ai";
import { restartExtensions } from "./host/hostService";
import { openRunningExtensions } from "./host/RunningExtensions";
import { configureRecommendations, recommendations, refreshRecommendations, watchRecommendations } from "./recommendations";

export const EXTENSIONS_ID = "workbench.view.extensions";
const NOTIFIED_KEY = "extensions.recommendationsNotified";
const CATEGORY = t("Extensions");

function show(query: string): void {
  openViewContainer(EXTENSIONS_ID, true);
  searchExtensions(query, true);
}

export function startExtensions(): void {
  startEditorPoints();
  registerSettings([
    {
      key: "extensions.ignoreRecommendations",
      type: "boolean",
      default: false,
      description: t("When enabled, the notification for extension recommendations will not be shown."),
      category: t("Features › Extensions"),
    },
    {
      key: AUTO_CHECK_SETTING,
      type: "boolean",
      default: true,
      description: t("When enabled, the registry is asked once a day whether there are newer versions of the installed extensions."),
      category: t("Features › Extensions"),
    },
    {
      key: AUTO_UPDATE_SETTING,
      type: "boolean",
      default: false,
      description: t("When enabled, updates that the daily check finds are installed. Otherwise the Extensions view shows them."),
      category: t("Features › Extensions"),
    },
    {
      key: UNTRUSTED_SETTING,
      type: "object",
      default: {},
      description: t('Whether extensions run in folders that you have not trusted, by extension id, against what their authors say: `{ "publisher.name": { "supported": true } }`. `supported` is true, false or "limited".'),
      scope: "application",
      category: t("Features › Extensions"),
    },
    {
      key: "twominal.extensions.registry",
      type: "string",
      default: "https://open-vsx.org",
      description: t("The registry that extensions are installed from: any with the API of Open VSX. Only your user settings count. Microsoft's Marketplace cannot be used, because its terms allow only Microsoft's own products."),
      scope: "application",
      category: t("Features › Extensions"),
    },
    // Known, so that a file from VS Code says what becomes of them. See host/telemetrySettings.ts.
    ...[
      { key: "telemetry.telemetryLevel", type: "string", default: "off" } as const,
      { key: "telemetry.enableTelemetry", type: "boolean", default: false } as const,
      { key: "telemetry.enableCrashReporter", type: "boolean", default: false } as const,
    ].map((setting) => ({ ...setting, hidden: true, description: t("Twominal Code has no telemetry. It tells extensions that it is off, whatever is set here."), category: t("Features › Extensions") })),
  ]);
  setExtensionPage((id) => <ExtensionPage id={id} />);
  registerViewContainer({
    id: EXTENSIONS_ID,
    title: t("Extensions"),
    icon: "extensions",
    order: 4,
    render: () => <ExtensionsView />,
    actions: () => <ExtensionsViewActions />,
    badge: () => extensionCatalog.entries.value.filter((entry) => entry.update).length,
    badgeLabel: (count) => (plural(count, "1 extension has an update", "{0} extensions have updates")),
  });
  const commands: [id: string, title: string, run: (...args: never[]) => unknown][] = [
    ["showRecommendedExtensions", t("Show Recommended Extensions"), () => show("@recommended ")],
    ["showInstalledExtensions", t("Show Installed Extensions"), () => show("@installed ")],
    ["showEnabledExtensions", t("Show Enabled Extensions"), () => show("@enabled ")],
    ["showDisabledExtensions", t("Show Disabled Extensions"), () => show("@disabled ")],
    ["listBuiltInExtensions", t("Show Built-in Extensions"), () => show("@builtin ")],
    ["listOutdatedExtensions", t("Show Extensions with Updates"), () => show("@updates ")],
    ["showPopularExtensions", t("Show Popular Extensions"), () => show("@popular ")],
    ["installExtensions", t("Install Extensions"), () => (show(""), requestAnimationFrame(focusExtensionSearch))],
    ["installVSIX", t("Install from VSIX…"), () => installFromVsix()],
    ["configureWorkspaceFolderRecommendedExtensions", t("Configure Recommended Extensions (Workspace Folder)"), () => configureRecommendations()],
    [
      "checkForUpdates",
      t("Check for Extension Updates"),
      async () => {
        const count = await checkForUpdates();
        if (count) show("@updates ");
        else notifications.info(t("All extensions are up to date."), { source: CATEGORY });
      },
    ],
    ["updateAllExtensions", t("Update All Extensions"), async () => void ((await checkForUpdates()) ? await updateAll() : notifications.info(t("All extensions are up to date."), { source: CATEGORY }))],
  ];
  for (const [id, title, run] of commands) registerCommand({ id: `workbench.extensions.action.${id}`, title, category: CATEGORY, run });
  const filter = (part: "sort" | "category", value: string) => {
    openViewContainer(EXTENSIONS_ID, true);
    filterBy(part, value);
  };
  for (const [id, title, value] of [
    ["installs", t("Sort by Install Count"), "installs"],
    ["rating", t("Sort by Rating"), "rating"],
    ["updateDate", t("Sort by Updated Date"), "updatedDate"],
  ] as const) {
    registerCommand({ id: `extensions.sort.${id}`, title, category: CATEGORY, run: () => filter("sort", value) });
  }
  registerCommand({
    id: "twominal.extensions.filter",
    title: t("Filter Extensions..."),
    category: CATEGORY,
    run: () => {
      openViewContainer(EXTENSIONS_ID, true);
      showExtensionFilters();
    },
  });
  registerCommand({ id: "workbench.action.chat.manageLanguageModelAccess", title: t("Manage Access to Agents as Language Models..."), category: CATEGORY, run: manageModelAccess });
  registerCommand({ id: "workbench.action.showRuntimeExtensions", title: t("Show Running Extensions"), category: t("Developer"), run: openRunningExtensions });
  registerCommand({ id: "workbench.action.restartExtensionHost", title: t("Restart Extension Host"), category: t("Developer"), run: () => restartExtensions() });
  // Other features and settings open these by VS Code's names.
  registerCommand({ id: "workbench.extensions.search", title: t("Search Extensions"), f1: false, run: (text: unknown) => show(typeof text === "string" ? text : "") });
  registerExtensionActions();
  // Both take a file or several, or ask for them.
  registerCommand({
    id: "workbench.extensions.command.installFromVSIX",
    title: t("Install Extension From a File"),
    f1: false,
    run: async (files: unknown) => {
      const paths = [files ?? []].flat().map((file) => (typeof file === "string" ? file : (file as { fsPath?: string }).fsPath)).filter((path) => path !== undefined);
      if (!paths.length) return installFromVsix();
      for (const path of paths) await installFromVsix(path);
    },
  });
  registerCommand({
    id: "workbench.extensions.action.showExtensionsWithIds",
    title: t("Show Extensions With Ids"),
    f1: false,
    run: (ids: unknown) => Array.isArray(ids) && show(ids.map((id) => `@id:${id}`).join(" ")),
  });
  // An extension asks with its id, or with more about the problem, which is left to the user to send.
  registerCommand({
    id: "workbench.action.openIssueReporter",
    title: t("Report Issue"),
    f1: false,
    run: async (about: unknown) => {
      const id = typeof about === "string" ? about : (about as { extensionId?: string } | undefined)?.extensionId;
      const entry = id ? extensionCatalog.entry(id) : undefined;
      if (!entry) throw new Error(t("An issue needs the extension that it is about."));
      if (entry.manifest?.bugs) await openUrl(entry.manifest.bugs);
      else notifications.info(t("{0} does not say where to report issues.", entry.name), { source: CATEGORY });
    },
  });
  watchRecommendations();
  void onExtensionsChanged(() => void extensionCatalog.load().catch((error) => mainLog.error(`Cannot read the installed extensions: ${error?.message ?? error}`)));
}

/** Once the window is up: that this run is in safe mode. */
export function announceSafeMode(): void {
  if (!product.safeMode) return;
  notifications.info(t("Safe mode: every extension is disabled. Quit Twominal Code and open it again to turn them back on."), { source: CATEGORY, sticky: true });
}

/** Once the window is up: in safe mode the list of extensions, which the start did not wait for, and the daily look for updates. */
export async function afterExtensionsStart(): Promise<void> {
  if (product.safeMode) await loadExtensions();
  await checkDaily();
}

/** Once the window is up: the recommendations, and a notice the first time a workspace has some. */
export async function announceRecommendations(): Promise<void> {
  await refreshRecommendations();
  const list = recommendations.peek().filter((r) => !extensionCatalog.entry(r.id));
  if (list.length === 0 || workspaceMemento.get<boolean>(NOTIFIED_KEY) || settingValue("extensions.ignoreRecommendations", false)) return;
  workspaceMemento.set(NOTIFIED_KEY, true);
  const names = list.length <= 3 ? list.map((r) => r.id).join(", ") : t("{0} and {1} more", list.slice(0, 3).map((r) => r.id).join(", "), list.length - 3);
  notifications.info(t("This workspace recommends extensions: {0}.", names), {
    source: CATEGORY,
    actions: [{ label: t("Show Recommendations"), run: () => executeCommand("workbench.extensions.action.showRecommendedExtensions") }],
  });
}
