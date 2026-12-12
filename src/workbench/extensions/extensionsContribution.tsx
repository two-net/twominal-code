// Extension recommendations (SRS WB-12): the extensions a workspace
// recommends in .vscode/extensions.json or its workspace file, listed in the
// Extensions view and announced once per workspace. Extensions themselves
// need the extension host (issue #11), so Install is not available yet.

import { effect, signal } from "@preact/signals";
import { parse } from "jsonc-parser";
import { join } from "../../base/paths";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { errorMessage, readTextFile } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { workspaceMemento } from "../session/session";
import { Codicon } from "../ui/labels";
import { openViewContainer, registerViewContainer } from "../views/views";
import { onDidFilesChange, workspaceData, workspaceFile, workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";

export const EXTENSIONS_ID = "workbench.view.extensions";
const NOTIFIED_KEY = "extensions.recommendationsNotified";
/** VS Code's rule for extension ids: publisher.name. */
const EXTENSION_ID = /^([a-z0-9A-Z][a-z0-9\-A-Z]*)\.([a-z0-9A-Z][a-z0-9\-A-Z]*)$/;

export interface Recommendation {
  id: string;
  /** Where it is recommended: folder names, or "workspace" for the workspace file. */
  sources: string[];
}

export const recommendations = signal<readonly Recommendation[]>([]);
const loaded = signal(false);

interface RecommendationsJson {
  recommendations?: unknown;
  unwantedRecommendations?: unknown;
}

const ids = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && EXTENSION_ID.test(v)) : []);

/** Recommendations of every folder and the workspace file, less the unwanted ones. */
export async function loadRecommendations(): Promise<Recommendation[]> {
  const found = new Map<string, Recommendation>();
  const unwanted = new Set<string>();
  const add = (json: RecommendationsJson | undefined, source: string) => {
    for (const id of ids(json?.recommendations)) {
      const key = id.toLowerCase();
      const entry = found.get(key) ?? { id, sources: [] };
      if (!entry.sources.includes(source)) entry.sources.push(source);
      found.set(key, entry);
    }
    for (const id of ids(json?.unwantedRecommendations)) unwanted.add(id.toLowerCase());
  };
  for (const folder of workspaceFolders.peek()) {
    const text = await readTextFile(join(folder.path, ".vscode", "extensions.json")).catch(() => undefined);
    if (text !== undefined) add(parse(text, [], { allowTrailingComma: true }) as RecommendationsJson | undefined, folder.name);
  }
  if (workspaceFile()) add(workspaceData.peek().extensions as RecommendationsJson | undefined, "workspace");
  return [...found.values()].filter((r) => !unwanted.has(r.id.toLowerCase())).sort((a, b) => a.id.localeCompare(b.id));
}

async function refresh(): Promise<void> {
  recommendations.value = await loadRecommendations();
  loaded.value = true;
}

const TEMPLATE = `{
	// Extensions to recommend to people who open this folder, as publisher.name
	// ids, such as "dbaeumer.vscode-eslint".
	"recommendations": [
	],
	// Extensions that should not be recommended for this folder.
	"unwantedRecommendations": [
	]
}
`;

async function configureRecommendations(): Promise<void> {
  const folders = workspaceFolders.peek();
  const folder = folders.length > 1 ? await pickWorkspaceFolder("Select a workspace folder") : folders[0];
  if (!folder) return;
  const path = join(folder.path, ".vscode", "extensions.json");
  try {
    if ((await readTextFile(path)) === undefined) await writeFileThroughEditor(path, TEMPLATE);
    await editors.openFile(path, { preview: false });
  } catch (error) {
    notifications.error(`Cannot create ${path}: ${errorMessage(error)}`);
  }
}

function ExtensionsView() {
  const list = recommendations.value;
  const multiRoot = workspaceFolders.value.length > 1 || !!workspaceFile();
  return (
    <div class="extensions-view">
      <p class="extensions-note">Twominal Code cannot install extensions yet. These are the extensions this workspace recommends.</p>
      <div class="extensions-section-title">Workspace Recommendations</div>
      {loaded.value && list.length === 0 && <p class="extensions-empty">This workspace recommends no extensions.</p>}
      <ul class="extensions-list" aria-label="Workspace Recommendations">
        {list.map((r) => (
          <li key={r.id} class="extensions-row" title={r.id}>
            <Codicon name="extensions" class="extensions-icon" />
            <div class="extensions-text">
              <div class="extensions-name">{r.id.split(".")[1]}</div>
              <div class="extensions-publisher">
                {r.id.split(".")[0]}
                {multiRoot && <span class="extensions-sources"> · {r.sources.join(", ")}</span>}
              </div>
            </div>
            <button type="button" class="button" disabled title="Installing extensions is not available yet">
              Install
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function startExtensions(): void {
  registerSettings([
    {
      key: "extensions.ignoreRecommendations",
      type: "boolean",
      default: false,
      description: "When enabled, the notification for extension recommendations will not be shown.",
      category: "Features › Extensions",
    },
  ]);
  registerViewContainer({
    id: EXTENSIONS_ID,
    title: "Extensions",
    icon: "extensions",
    order: 4,
    render: () => <ExtensionsView />,
  });
  registerCommand({
    id: "workbench.extensions.action.showRecommendedExtensions",
    title: "Show Recommended Extensions",
    category: "Extensions",
    run: () => openViewContainer(EXTENSIONS_ID, true),
  });
  registerCommand({
    id: "workbench.extensions.action.configureWorkspaceFolderRecommendedExtensions",
    title: "Configure Recommended Extensions (Workspace Folder)",
    category: "Extensions",
    run: () => configureRecommendations(),
  });
  onDidFilesChange((changes) => {
    if (changes.some((c) => c.path.endsWith("/.vscode/extensions.json") || c.path.endsWith("/.vscode"))) void refresh();
  });
  // Folders added or removed, or the workspace file's "extensions" changed.
  effect(() => {
    void workspaceFolders.value;
    void workspaceData.value;
    void refresh();
  });
}

/** Once the window is up: that this run is in safe mode. */
export function announceSafeMode(): void {
  if (!product.safeMode) return;
  notifications.info("Safe mode: every extension is disabled. Quit Twominal Code and open it again to turn them back on.", { source: "Extensions", sticky: true });
}

/** Once the window is up: the recommendations, and a notice the first time a workspace has some. */
export async function announceRecommendations(): Promise<void> {
  await refresh();
  const list = recommendations.peek();
  if (list.length === 0 || workspaceMemento.get<boolean>(NOTIFIED_KEY) || settingValue("extensions.ignoreRecommendations", false)) return;
  workspaceMemento.set(NOTIFIED_KEY, true);
  const names = list.length <= 3 ? list.map((r) => r.id).join(", ") : `${list.slice(0, 3).map((r) => r.id).join(", ")} and ${list.length - 3} more`;
  notifications.info(`This workspace recommends extensions: ${names}. Twominal Code cannot install extensions yet.`, {
    source: "Extensions",
    actions: [{ label: "Show Recommendations", run: () => executeCommand("workbench.extensions.action.showRecommendedExtensions") }],
  });
}
