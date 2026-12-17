// The Explorer view container, its commands and context keys.

import { effect, untracked } from "@preact/signals";
import { t } from "../../base/l10n";
import { executeCommand, registerCommand } from "../commands";
import { createContextKey } from "../context";
import { settingValue } from "../config/settingValue";
import { editors, inputPath } from "../editor/editors";
import { layout } from "../layout/layout";
import { Panes, Welcomes } from "../views/Panes";
import { addFocusedPaths, focusedPaths } from "../ui/focusedPaths";
import { openViewContainer, registerViewContainer } from "../views/views";
import { folderOf, onDidFilesChange, workbenchState, workspaceFolders, workspaceName } from "../workspace";
import { explorer } from "./explorer";
import { ExplorerActions, ExplorerView } from "./ExplorerView";
import { signal } from "@preact/signals";

const EXPLORER_ID = "workbench.view.explorer";
const sectionExpanded = signal(true);

function EmptyExplorer() {
  if (workbenchState() === "workspace") {
    return (
      <div class="view-empty">
        <p>{t("You have not yet added a folder to the workspace.")}</p>
        <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.addRootFolder")}>
          {t("Add Folder")}
        </button>
        <Welcomes view="explorer" />
      </div>
    );
  }
  return (
    <div class="view-empty">
      <p>{t("You have not yet opened a folder.")}</p>
      <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.files.openFolder")}>
        {t("Open Folder")}
      </button>
      <Welcomes view="explorer" />
    </div>
  );
}

function ExplorerPanes() {
  const has = !!explorer.model;
  return (
    <Panes
      container={EXPLORER_ID}
      own={[
        {
          id: "workbench.explorer.fileView",
          title: has ? workspaceName() || t("Files") : t("No Folder Opened"),
          titled: has,
          expanded: sectionExpanded,
          actions: has && <ExplorerActions />,
          body: () => (has ? <ExplorerView /> : <EmptyExplorer />),
        },
      ]}
    />
  );
}

function registerExplorerCommands(): void {
  addFocusedPaths(() => (explorer.viewFocused.peek() ? explorer.targets().map(({ path }) => path) : []));
  const ifFolder = (run: () => unknown) => () => (explorer.model ? run() : undefined);
  registerCommand({ id: "explorer.newFile", title: t("New File..."), category: t("Explorer"), run: ifFolder(() => revealThen(() => explorer.startNew(false))) });
  registerCommand({ id: "explorer.newFolder", title: t("New Folder..."), category: t("Explorer"), run: ifFolder(() => revealThen(() => explorer.startNew(true))) });
  registerCommand({ id: "renameFile", title: t("Rename..."), category: t("File"), precondition: "filesExplorerFocus", run: ifFolder(() => explorer.startRename()) });
  registerCommand({ id: "moveFileToTrash", title: t("Delete"), category: t("File"), precondition: "filesExplorerFocus", run: ifFolder(() => explorer.delete(true)) });
  registerCommand({ id: "deleteFile", title: t("Delete Permanently"), category: t("File"), precondition: "filesExplorerFocus", run: ifFolder(() => explorer.delete(false)) });
  registerCommand({ id: "filesExplorer.cut", title: t("Cut"), category: t("File"), precondition: "filesExplorerFocus", run: ifFolder(() => explorer.setClipboard(true)) });
  registerCommand({ id: "filesExplorer.copy", title: t("Copy"), category: t("File"), precondition: "filesExplorerFocus", run: ifFolder(() => explorer.setClipboard(false)) });
  registerCommand({ id: "filesExplorer.paste", title: t("Paste"), category: t("File"), precondition: "filesExplorerFocus", run: ifFolder(() => explorer.paste()) });
  registerCommand({ id: "filesExplorer.cancelCut", title: t("Cancel Cut"), category: t("File"), precondition: "explorerResourceCut", run: () => (explorer.clipboard.value = undefined) });
  registerCommand({
    id: "explorer.openToSide",
    title: t("Open to the Side"),
    category: t("File"),
    precondition: "filesExplorerFocus",
    run: async () => {
      for (const item of explorer.targets()) {
        if (item.isDirectory) continue;
        const group = editors.neighbourOf(editors.activeGroup.value, "right") ?? editors.splitGroup(editors.activeGroup.value, "right", false);
        await explorer.openFile(item.path, { group, preview: false });
      }
    },
  });
  registerCommand({
    id: "workbench.files.action.collapseExplorerFolders",
    title: t("Collapse Folders in Explorer"),
    category: t("File"),
    run: ifFolder(() => explorer.model!.collapseAll()),
  });
  registerCommand({
    id: "workbench.files.action.refreshFilesExplorer",
    title: t("Refresh Explorer"),
    category: t("File"),
    run: ifFolder(() => explorer.model!.refreshAll()),
  });
  registerCommand({
    id: "workbench.files.action.focusFilesExplorer",
    title: t("Focus on Files Explorer"),
    category: t("File"),
    run: () => {
      openViewContainer(EXPLORER_ID, true);
      sectionExpanded.value = true;
      requestAnimationFrame(() => explorer.view?.focus());
    },
  });
  registerCommand({
    id: "workbench.files.action.showActiveFileInExplorer",
    title: t("Reveal Active File in Explorer View"),
    category: t("File"),
    run: async (arg?: unknown) => {
      const input = editors.activeInput;
      const path = typeof arg === "string" ? arg : (focusedPaths()[0] ?? (input && inputPath(input)));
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
    title: t("Explorer"),
    icon: "files",
    order: 0,
    render: () => <ExplorerPanes />,
  });
  registerExplorerCommands();
  startContextKeys();
  const folders = workspaceFolders.peek();
  if (folders.length === 0) return;
  explorer.start(folders);
  onDidFilesChange((changes) => void explorer.model?.applyChanges(changes));
  startAutoReveal();
}
