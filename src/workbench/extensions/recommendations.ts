// Extension recommendations (SRS WB-12): the extensions a workspace
// recommends in .vscode/extensions.json or its workspace file.

import { effect, signal } from "@preact/signals";
import { parse } from "jsonc-parser";
import { t } from "../../base/l10n";
import { endsIn, join } from "../../base/paths";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { extensionKey, isExtensionId } from "../../extension-host/manifest/manifest";
import { errorMessage, readTextFile } from "../../platform/ipc";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { onDidFilesChange, workspaceData, workspaceFile, workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";

export interface Recommendation {
  id: string;
  /** Where it is recommended: folder names, or "workspace" for the workspace file. */
  sources: string[];
}

export const recommendations = signal<readonly Recommendation[]>([]);

interface RecommendationsJson {
  recommendations?: unknown;
  unwantedRecommendations?: unknown;
}

const ids = (value: unknown) => (Array.isArray(value) ? value.filter(isExtensionId) : []);

/** Recommendations of every folder and the workspace file, less the unwanted ones. */
export async function loadRecommendations(): Promise<Recommendation[]> {
  const found = new Map<string, Recommendation>();
  const unwanted = new Set<string>();
  const add = (json: RecommendationsJson | undefined, source: string) => {
    for (const id of ids(json?.recommendations)) {
      const key = extensionKey(id);
      const entry = found.get(key) ?? { id, sources: [] };
      if (!entry.sources.includes(source)) entry.sources.push(source);
      found.set(key, entry);
    }
    for (const id of ids(json?.unwantedRecommendations)) unwanted.add(extensionKey(id));
  };
  for (const folder of workspaceFolders.peek()) {
    const text = await readTextFile(join(folder.path, ".vscode", "extensions.json")).catch(() => undefined);
    if (text !== undefined) add(parse(text, [], { allowTrailingComma: true }) as RecommendationsJson | undefined, folder.name);
  }
  if (workspaceFile()) add(workspaceData.peek().extensions as RecommendationsJson | undefined, "workspace");
  return [...found.values()].filter((r) => !unwanted.has(extensionKey(r.id))).sort((a, b) => a.id.localeCompare(b.id));
}

export async function refreshRecommendations(): Promise<void> {
  recommendations.value = await loadRecommendations();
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

export async function configureRecommendations(): Promise<void> {
  const folders = workspaceFolders.peek();
  const folder = folders.length > 1 ? await pickWorkspaceFolder(t("Select a workspace folder")) : folders[0];
  if (!folder) return;
  const path = join(folder.path, ".vscode", "extensions.json");
  try {
    if ((await readTextFile(path)) === undefined) await writeFileThroughEditor(path, TEMPLATE);
    await editors.openFile(path, { preview: false });
  } catch (error) {
    notifications.error(t("Cannot create {0}: {1}", path, errorMessage(error)));
  }
}

export function watchRecommendations(): void {
  onDidFilesChange((changes) => {
    if (changes.some((c) => endsIn(c.path, ".vscode/extensions.json") || endsIn(c.path, ".vscode"))) void refreshRecommendations();
  });
  // Folders added or removed, or the workspace file's "extensions" changed.
  effect(() => {
    void workspaceFolders.value;
    void workspaceData.value;
    void refreshRecommendations();
  });
}
