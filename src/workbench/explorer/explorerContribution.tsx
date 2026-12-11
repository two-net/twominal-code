// The Explorer view container, its commands and context keys.

import { effect, untracked } from "@preact/signals";
import { executeCommand, registerCommand } from "../commands";
import { createContextKey } from "../context";
import { settingValue } from "../config/settingValue";
import { editors, inputPath } from "../editor/editors";
import { layout } from "../layout/layout";
import { openViewContainer, registerViewContainer } from "../views/views";
import { folderOf, onDidFilesChange, workbenchState, workspaceFolders, workspaceName } from "../workspace";
import { explorer } from "./explorer";
import { ExplorerActions, ExplorerView } from "./ExplorerView";
import { Codicon } from "../ui/labels";
import { signal } from "@preact/signals";

const EXPLORER_ID = "workbench.view.explorer";
const sectionExpanded = signal(true);

function EmptyExplorer() {
  if (workbenchState() === "workspace") {
    return (
      <div class="view-empty">
        <p>You have not yet added a folder to the workspace.</p>
        <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.addRootFolder")}>
          Add Folder
        </button>
      </div>
    );
  }
  return (
    <div class="view-empty">
      <p>You have not yet opened a folder.</p>
      <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.files.openFolder")}>
        Open Folder
      </button>
    </div>
  );
}

function FolderExplorer() {
  return (
    <div class="explorer">
      <div
        class="pane-header"
        role="button"
        tabIndex={0}
        aria-expanded={sectionExpanded.value}
        onClick={() => (sectionExpanded.value = !sectionExpanded.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            sectionExpanded.value = !sectionExpanded.value;
          }
        }}
      >
        <Codicon name={sectionExpanded.value ? "chevron-down" : "chevron-right"} />
        <h3>{workspaceName()}</h3>
        <div class="pane-actions" onClick={(e) => e.stopPropagation()}>
          <ExplorerActions />
        </div>
      </div>
      {sectionExpanded.value && <ExplorerView />}
    </div>
  );
}

function registerExplorerCommands(): void {
  const ifFolder = (run: () => unknown) => () => (explorer.model ? run() : undefined);
  registerCommand({ id: "explorer.newFile", title: "New File...", category: "File", run: ifFolder(() => revealThen(() => explorer.startNew(false))) });
  registerCommand({ id: "explorer.newFolder", title: "New Folder...", category: "File", run: ifFolder(() => revealThen(() => explorer.startNew(true))) });
  registerCommand({ id: "renameFile", title: "Rename...", f1: false, run: ifFolder(() => explorer.startRename()) });
  registerCommand({ id: "moveFileToTrash", title: "Delete", f1: false, run: ifFolder(() => explorer.delete(true)) });
  registerCommand({ id: "deleteFile", title: "Delete Permanently", f1: false, run: ifFolder(() => explorer.delete(false)) });
  registerCommand({ id: "filesExplorer.cut", title: "Cut", f1: false, run: ifFolder(() => explorer.setClipboard(true)) });
  registerCommand({ id: "filesExplorer.copy", title: "Copy", f1: false, run: ifFolder(() => explorer.setClipboard(false)) });
  registerCommand({ id: "filesExplorer.paste", title: "Paste", f1: false, run: ifFolder(() => explorer.paste()) });
  registerCommand({ id: "filesExplorer.cancelCut", title: "Cancel Cut", f1: false, run: () => (explorer.clipboard.value = undefined) });
  registerCommand({
    id: "explorer.openToSide",
    title: "Open to the Side",
    f1: false,
    run: async () => {
      for (const item of explorer.targets()) {
        if (item.isDirectory) continue;
        const group = editors.neighbourOf(editors.activeGroup.value, "right") ?? editors.splitGroup(editors.activeGroup.value, "right", false);
        await editors.openFile(item.path, { group, preview: false });
      }
    },
  });
  registerCommand({
    id: "workbench.files.action.collapseExplorerFolders",
    title: "Collapse Folders in Explorer",
    category: "File",
    run: ifFolder(() => explorer.model!.collapseAll()),
  });
  registerCommand({
    id: "workbench.files.action.refreshFilesExplorer",
    title: "Refresh Explorer",
    category: "File",
    run: ifFolder(() => explorer.model!.refreshAll()),
  });
  registerCommand({
    id: "workbench.files.action.focusFilesExplorer",
    title: "Focus on Files Explorer",
    category: "File",
    run: () => {
      openViewContainer(EXPLORER_ID, true);
      sectionExpanded.value = true;
      requestAnimationFrame(() => explorer.view?.focus());
    },
  });
  registerCommand({
    id: "workbench.files.action.showActiveFileInExplorer",
    title: "Reveal Active File in Explorer View",
    category: "File",
    run: async (arg?: unknown) => {
      const input = editors.activeInput;
      const path = typeof arg === "string" ? arg : input ? inputPath(input) : undefined;
      if (!path) return;
      openViewContainer(EXPLORER_ID, false);
      sectionExpanded.value = true;
      await explorer.revealPath(path);
    },
  });
}

/** Shows the explorer before an inline edit starts in it. */
async function revealThen(run: () => Promise<void>): Promise<void> {
  if (layout.activeViewContainer.value !== EXPLORER_ID || !layout.sideBarVisible.value) openViewContainer(EXPLORER_ID, false);
  sectionExpanded.value = true;
  await run();
}

function startContextKeys(): void {
  const filesExplorerFocus = createContextKey("filesExplorerFocus", false);
  const explorerViewletFocus = createContextKey("explorerViewletFocus", false);
  const explorerVisible = createContextKey("explorerViewletVisible", false);
  const foldersViewVisible = createContextKey("foldersViewVisible", false);
  const isFolder = createContextKey("explorerResourceIsFolder", false);
  const isRoot = createContextKey("explorerResourceIsRoot", false);
  const readonly = createContextKey("explorerResourceReadonly", false);
  const trashable = createContextKey("explorerResourceMoveableToTrash", true);
  const cut = createContextKey("explorerResourceCut", false);
  effect(() => {
    const focus = explorer.viewFocused.value && !explorer.edit.value;
    filesExplorerFocus.set(focus);
    explorerViewletFocus.set(focus);
    const visible = layout.sideBarVisible.value && layout.activeViewContainer.value === EXPLORER_ID;
    explorerVisible.set(visible);
    foldersViewVisible.set(visible && !!explorer.model && sectionExpanded.value);
    const item = explorer.focused.value;
    isFolder.set(!!item?.isDirectory);
    isRoot.set(!item || !!explorer.model?.isRoot(item));
    readonly.set(false);
    trashable.set(settingValue("files.enableTrash", true));
    cut.set(!!explorer.clipboard.value?.cut);
  });
}

/** Selects the active editor's file in the tree (`explorer.autoReveal`). */
function startAutoReveal(): void {
  let last: string | undefined;
  effect(() => {
    const entry = editors.activeEntry.value;
    const path = entry ? inputPath(entry.input) : undefined;
    if (!path || path === last) return;
    last = path;
    if (!folderOf(path) || !settingValue("explorer.autoReveal", true)) return;
    // Revealing updates the tree's signals: not something this effect depends on.
    untracked(() => void explorer.revealPath(path));
  });
}

export function startExplorer(): void {
  registerViewContainer({
    id: EXPLORER_ID,
    title: "Explorer",
    icon: "files",
    order: 0,
    render: () => (explorer.model ? <FolderExplorer /> : <EmptyExplorer />),
  });
  registerExplorerCommands();
  startContextKeys();
  const folders = workspaceFolders.peek();
  if (folders.length === 0) return;
  explorer.start(folders);
  onDidFilesChange((changes) => void explorer.model?.applyChanges(changes));
  startAutoReveal();
}
