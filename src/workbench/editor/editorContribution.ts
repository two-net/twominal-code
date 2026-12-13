// Editor commands (save, close, split, focus, move, layouts), the editor
// context keys, the window title, and auto save on window blur.

import { effect } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { isMac, isWindows } from "../../base/os";
import { textFiles } from "../../editor-core/textFiles";
import { monaco } from "../../editor-core/monaco";
import { recentAdd } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { createContextKey } from "../context";
import { configuration } from "../config/configuration";
import { setSemanticHighlighting } from "../services";
import { contextOfEditor, setActiveContext } from "../menus";
import { product } from "../product";
import { resourceContext } from "../resourceContext";
import { notifications } from "../notifications/notifications";
import { editorAreaContent } from "../layout/Workbench";
import { h } from "preact";
import { workspaceName, workspaceRelative } from "../workspace";
import { EditorArea } from "./EditorArea";
import { autoSaveOn } from "./documents";
import { editors, inputDocument, inputFile, inputName, inputPath, inputResource, isDirty, type EditorGroup } from "./editors";
import { activateGiven, editorOf } from "./editorArgs";
import { closeEntries, compareWithSaved, revertFile, saveAll, saveFile, saveUnder } from "./editorActions";
import type { Direction } from "./grid";
import { settingValue } from "../config/settingValue";
import { registerEditorSettings } from "./editorSettings";
import { focusedPaths } from "../ui/focusedPaths";
import { startFormatting } from "./formatting";
import { startNewFile } from "./newFile";
import { startOpenCommands } from "./openCommands";
import { startSaveActions } from "./saveActions";
import { wordWrapOverrides } from "./wordWrap";


/** What the user edits: a text, or a document of an extension. */
const activeDocument = () => {
  const input = editors.activeInput;
  return input ? inputDocument(input) : undefined;
};
const activeFile = () => {
  const input = editors.activeInput;
  return input ? inputFile(input) : undefined;
};

const activeGroup = () => editors.activeGroup.value;

const activePath = () => {
  const input = editors.activeInput;
  return input && inputPath(input);
};

/** The files that a command is about: the one given, those of the focused rows, or the active editor's. */
function pathsOf(arg: unknown): readonly string[] {
  if (typeof arg === "string") return [arg];
  if (arg && typeof arg === "object" && "path" in arg && typeof (arg as { path: unknown }).path === "string") {
    return [(arg as { path: string }).path];
  }
  const focused = focusedPaths();
  return focused.length ? focused : [activePath() ?? []].flat();
}

function focusGroupAt(index: number): void {
  const groups = editors.groups.value;
  if (index < groups.length) {
    editors.focusGroup(groups[index]);
    return;
  }
  // As in VS Code: asking for the next group that does not exist yet makes it.
  editors.splitGroup(groups[groups.length - 1], "right");
}

function focusDirection(direction: Direction): void {
  const target = editors.neighbourOf(activeGroup(), direction);
  if (target) editors.focusGroup(target);
}

function moveActiveEditor(target: EditorGroup | undefined, direction?: Direction): void {
  const group = activeGroup();
  const entry = group.active.value;
  if (!entry) return;
  if (!target) {
    if (!direction) return;
    if (group.editors.value.length === 1 && editors.groups.value.length === 1) return;
    target = editors.splitGroup(group, direction, false);
  }
  editors.moveEditor(group, entry, target);
}

function cycleEditor(step: 1 | -1, withinGroup: boolean): void {
  const group = activeGroup();
  const list = group.editors.value;
  const entry = group.active.value;
  if (!entry) return;
  const index = list.indexOf(entry) + step;
  if (index >= 0 && index < list.length) {
    editors.openInput(list[index].input, { group, preview: list[index].preview });
    return;
  }
  if (withinGroup) {
    const wrapped = list[(index + list.length) % list.length];
    editors.openInput(wrapped.input, { group, preview: wrapped.preview });
    return;
  }
  // Across groups: the first editor of the next group, or the last of the previous.
  const groups = editors.groups.value.filter((g) => !g.isEmpty);
  const next = groups[(groups.indexOf(group) + step + groups.length) % groups.length];
  const nextList = next.editors.value;
  const target = step > 0 ? nextList[0] : nextList[nextList.length - 1];
  editors.openInput(target.input, { group: next, preview: target.preview });
}

const LAYOUTS: Record<string, { title: string; spec: Parameters<typeof editors.setLayout>[0] }> = {
  editorLayoutSingle: { title: "Single Column Editor Layout", spec: { orientation: "row", groups: [{}] } },
  editorLayoutTwoColumns: { title: "Two Columns Editor Layout", spec: { orientation: "row", groups: [{}, {}] } },
  editorLayoutThreeColumns: { title: "Three Columns Editor Layout", spec: { orientation: "row", groups: [{}, {}, {}] } },
  editorLayoutTwoRows: { title: "Two Rows Editor Layout", spec: { orientation: "column", groups: [{}, {}] } },
  editorLayoutThreeRows: { title: "Three Rows Editor Layout", spec: { orientation: "column", groups: [{}, {}, {}] } },
  editorLayoutTwoByTwoGrid: {
    title: "Grid Editor Layout (2x2)",
    spec: { orientation: "row", groups: [{ orientation: "column", groups: [{}, {}] }, { orientation: "column", groups: [{}, {}] }] },
  },
  editorLayoutTwoRowsRight: {
    title: "Two Rows Right Editor Layout",
    spec: { orientation: "row", groups: [{}, { orientation: "column", groups: [{}, {}] }] },
  },
  editorLayoutTwoColumnsBottom: {
    title: "Two Columns Bottom Editor Layout",
    spec: { orientation: "column", groups: [{}, { orientation: "row", groups: [{}, {}] }] },
  },
};

function registerEditorCommands(): void {
  const cmd = (id: string, title: string, category: string | undefined, run: (...args: any[]) => unknown, f1 = true) =>
    registerCommand({ id, title, category, run, f1 });

  // ---- Files ----
  cmd("workbench.action.files.newUntitledFile", "New Untitled Text File", "File", () => {
    const language = settingValue<string>("files.defaultLanguage", "") || undefined;
    const file = textFiles.newUntitled("", language);
    editors.openInput({ kind: "text", id: file.resource.toString(), file }, { preview: false });
  });
  cmd("workbench.action.files.save", "Save", "File", async () => {
    const file = activeDocument();
    if (file) await saveFile(file);
  });
  cmd("workbench.action.files.saveWithoutFormatting", "Save without Formatting", "File", async () => {
    const file = activeDocument();
    if (file) await saveFile(file, { skipParticipants: true });
  });
  cmd("workbench.action.files.saveAs", "Save As...", "File", async () => {
    const file = activeDocument();
    if (file) await saveUnder(file);
  });
  cmd("workbench.action.files.saveAll", "Save All", "File", () => saveAll());
  cmd("saveAll", "Save All", "File", () => saveAll(), false);
  cmd("workbench.action.files.saveFiles", "Save All Files", "File", () => saveAll());
  cmd("workbench.action.files.revert", "Revert File", "File", async () => {
    const file = activeDocument();
    if (file) await revertFile(file);
  });
  cmd("workbench.action.revertAndCloseActiveEditor", "Revert and Close Editor", "View", async () => {
    const file = activeDocument();
    if (file) await revertFile(file);
    await executeCommand("workbench.action.closeActiveEditor");
  });
  cmd("workbench.action.toggleAutoSave", "Toggle Auto Save", "File", () =>
    configuration.update("files.autoSave", configuration.get<string>("files.autoSave") === "off" ? "afterDelay" : "off"),
  );
  cmd("workbench.files.action.compareWithSaved", "Compare Active File with Saved", "File", async () => {
    const file = activeFile();
    if (file?.path) await compareWithSaved(file);
  });
  cmd("workbench.action.files.copyPathOfActiveFile", "Copy Path of Active File", "File", async () => {
    const path = activePath();
    if (path) await writeText(path);
  });
  cmd("copyFilePath", "Copy Path", "File", async (arg?: unknown) => {
    const paths = pathsOf(arg);
    if (paths.length) await writeText(paths.join("\n"));
  });
  cmd("copyRelativeFilePath", "Copy Relative Path", "File", async (arg?: unknown) => {
    const paths = pathsOf(arg);
    if (paths.length) await writeText(paths.map((path) => workspaceRelative(path) ?? path).join("\n"));
  });
  const revealTitle = isMac() ? "Reveal in Finder" : isWindows() ? "Reveal in File Explorer" : "Open Containing Folder";
  cmd("revealFileInOS", revealTitle, "File", async (arg?: unknown) => {
    const [path] = pathsOf(arg);
    if (path) await revealItemInDir(path);
  });
  cmd("workbench.action.files.revealActiveFileInWindows", `${revealTitle} (Active File)`, "File", async () => {
    const path = activePath();
    if (path) await revealItemInDir(path);
  });

  registerCommand({
    id: "twominal.editor.openBinaryAsText",
    title: "Open Binary File as Text",
    category: "File",
    precondition: "activeEditor == 'workbench.editors.binaryResourceEditor'",
    run: async (...args) => {
      const { group, entry } = editorOf(args);
      const path = entry && inputPath(entry.input);
      if (!path) return;
      await editors.openFile(path, { group, forceText: true, preview: entry.preview, index: group.indexOf(entry) + 1 });
      await closeEntries(group, [entry]);
    },
  });

  // ---- Closing ----
  cmd("workbench.action.closeActiveEditor", "Close Editor", "View", async (...args) => {
    const { group, entry } = editorOf(args);
    if (entry) await closeEntries(group, [entry]);
    else if (editors.groups.value.length > 1) editors.removeGroup(group);
  });
  cmd("workbench.action.closeEditorsInGroup", "Close All Editors in Group", "View", (...args) => {
    const { group } = editorOf(args);
    return closeEntries(group, [...group.editors.value]);
  });
  cmd("workbench.action.closeAllEditors", "Close All Editors", "View", async () => {
    for (const group of [...editors.groups.value]) {
      if (!(await closeEntries(group, [...group.editors.value]))) return;
    }
  });
  cmd("workbench.action.closeAllGroups", "Close All Editor Groups", "View", async () => {
    for (const group of [...editors.groups.value]) {
      if (!(await closeEntries(group, [...group.editors.value]))) return;
    }
    for (const group of [...editors.groups.value]) editors.removeGroup(group);
  });
  cmd("workbench.action.closeEditorsInOtherGroups", "Close Editors in Other Groups", "View", async () => {
    for (const group of editors.groups.value.filter((g) => g !== activeGroup())) {
      if (!(await closeEntries(group, [...group.editors.value]))) return;
    }
  });
  cmd("workbench.action.closeOtherEditors", "Close Other Editors in Group", "View", (...args) => {
    const { group, entry } = editorOf(args);
    return closeEntries(group, group.editors.value.filter((e) => e !== entry));
  });
  cmd("workbench.action.closeEditorsToTheRight", "Close Editors to the Right in Group", "View", (...args) => {
    const { group, entry } = editorOf(args);
    if (!entry) return;
    return closeEntries(group, group.editors.value.slice(group.indexOf(entry) + 1));
  });
  cmd("workbench.action.closeUnmodifiedEditors", "Close Saved Editors in Group", "View", (...args) => {
    const { group } = editorOf(args);
    return closeEntries(group, group.editors.value.filter((e) => !isDirty(e.input)));
  });
  cmd("workbench.action.closeGroup", "Close Editor Group", "View", async (...args) => {
    const { group } = editorOf(args);
    if (await closeEntries(group, [...group.editors.value])) editors.removeGroup(group);
  });
  cmd("workbench.action.reopenClosedEditor", "Reopen Closed Editor", "View", () => editors.reopenClosed());
  cmd("workbench.action.keepEditor", "Keep Editor", "View", (...args) => {
    const { group, entry } = editorOf(args);
    if (entry) editors.pin(group, entry);
  });

  // ---- Navigating editors ----
  cmd("workbench.action.nextEditor", "Open Next Editor", "View", () => cycleEditor(1, false));
  cmd("workbench.action.previousEditor", "Open Previous Editor", "View", () => cycleEditor(-1, false));
  cmd("workbench.action.nextEditorInGroup", "Open Next Editor in Group", "View", () => cycleEditor(1, true));
  cmd("workbench.action.previousEditorInGroup", "Open Previous Editor in Group", "View", () => cycleEditor(-1, true));
  const openAt = (index: number) => {
    const group = activeGroup();
    const entry = index < 0 ? group.editors.value[group.editors.value.length - 1] : group.editors.value[index];
    if (entry) editors.openInput(entry.input, { group, preview: entry.preview });
  };
  for (let i = 1; i <= 9; i++) {
    cmd(`workbench.action.openEditorAtIndex${i}`, `Open Editor at Index ${i}`, "View", () => openAt(i - 1), false);
  }
  cmd("workbench.action.firstEditorInGroup", "Open First Editor in Group", "View", () => openAt(0));
  cmd("workbench.action.lastEditorInGroup", "Open Last Editor in Group", "View", () => openAt(-1));

  // ---- Groups ----
  const splitDefault = (): Direction =>
    settingValue<string>("workbench.editor.openSideBySideDirection", "right") === "down" ? "down" : "right";
  cmd("workbench.action.splitEditor", "Split Editor", "View", () => editors.splitGroup(activeGroup(), splitDefault()));
  cmd("workbench.action.splitEditorOrthogonal", "Split Editor Orthogonal", "View", () =>
    editors.splitGroup(activeGroup(), splitDefault() === "right" ? "down" : "right"),
  );
  const split = (direction: Direction) => (...args: unknown[]) => {
    activateGiven(args);
    editors.splitGroup(editorOf(args).group, direction);
  };
  cmd("workbench.action.splitEditorRight", "Split Editor Right", "View", split("right"));
  cmd("workbench.action.splitEditorLeft", "Split Editor Left", "View", split("left"));
  cmd("workbench.action.splitEditorUp", "Split Editor Up", "View", split("up"));
  cmd("workbench.action.splitEditorDown", "Split Editor Down", "View", split("down"));
  for (const [side, direction] of [["Left", "left"], ["Right", "right"], ["Above", "up"], ["Below", "down"]] as const) {
    cmd(`workbench.action.newGroup${side}`, `New Editor Group ${side === "Left" || side === "Right" ? `to the ${side}` : side}`, "View", () => editors.focusGroup(editors.splitGroup(activeGroup(), direction, false)));
  }
  for (const [side, direction] of [["Left", "left"], ["Right", "right"], ["Up", "up"], ["Down", "down"]] as const) {
    cmd(`workbench.action.moveActiveEditorGroup${side}`, `Move Editor Group ${side}`, "View", () => editors.moveGroup(activeGroup(), direction));
  }
  const ordinals = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];
  ordinals.forEach((ordinal, index) =>
    cmd(`workbench.action.focus${ordinal}EditorGroup`, `Focus ${ordinal} Editor Group`, "View", () => focusGroupAt(index)),
  );
  cmd("workbench.action.focusLastEditorGroup", "Focus Last Editor Group", "View", () =>
    editors.focusGroup(editors.groups.value[editors.groups.value.length - 1]),
  );
  cmd("workbench.action.focusActiveEditorGroup", "Focus Active Editor Group", "View", () => editors.focusGroup(activeGroup()));
  cmd("workbench.action.focusLeftGroup", "Focus Left Editor Group", "View", () => focusDirection("left"));
  cmd("workbench.action.focusRightGroup", "Focus Right Editor Group", "View", () => focusDirection("right"));
  cmd("workbench.action.focusAboveGroup", "Focus Editor Group Above", "View", () => focusDirection("up"));
  cmd("workbench.action.focusBelowGroup", "Focus Editor Group Below", "View", () => focusDirection("down"));
  const cycleGroup = (step: number) => {
    const groups = editors.groups.value;
    editors.focusGroup(groups[(groups.indexOf(activeGroup()) + step + groups.length) % groups.length]);
  };
  for (const [name, title, wanted] of [["lock", "Lock Editor Group", () => true], ["unlock", "Unlock Editor Group", () => false], ["toggle", "Toggle Editor Group Lock", (now: boolean) => !now]] as const) {
    cmd(`workbench.action.${name === "toggle" ? "toggleEditorGroupLock" : `${name}EditorGroup`}`, title, "View", (...args) => {
      const { locked } = editorOf(args).group;
      locked.value = wanted(locked.peek());
    });
  }
  cmd("workbench.action.focusNextGroup", "Focus Next Editor Group", "View", () => cycleGroup(1));
  cmd("workbench.action.focusPreviousGroup", "Focus Previous Editor Group", "View", () => cycleGroup(-1));
  cmd("workbench.action.moveEditorLeftInGroup", "Move Editor Left", "View", () => {
    const group = activeGroup();
    const entry = group.active.value;
    if (entry) group.move(entry, Math.max(0, group.indexOf(entry) - 1));
  });
  cmd("workbench.action.moveEditorRightInGroup", "Move Editor Right", "View", () => {
    const group = activeGroup();
    const entry = group.active.value;
    if (entry) group.move(entry, group.indexOf(entry) + 1);
  });
  const groupAt = (step: number) => {
    const groups = editors.groups.value;
    return groups[groups.indexOf(activeGroup()) + step];
  };
  cmd("workbench.action.moveEditorToNextGroup", "Move Editor into Next Group", "View", () => moveActiveEditor(groupAt(1), "right"));
  cmd("workbench.action.moveEditorToPreviousGroup", "Move Editor into Previous Group", "View", () => moveActiveEditor(groupAt(-1)));
  cmd("workbench.action.moveEditorToFirstGroup", "Move Editor into First Group", "View", () => moveActiveEditor(editors.groups.value[0]));
  cmd("workbench.action.moveEditorToLastGroup", "Move Editor into Last Group", "View", () =>
    moveActiveEditor(editors.groups.value[editors.groups.value.length - 1]),
  );
  for (const [id, direction, title] of [
    ["Left", "left", "Move Editor into Left Group"],
    ["Right", "right", "Move Editor into Right Group"],
    ["Above", "up", "Move Editor into Group Above"],
    ["Below", "down", "Move Editor into Group Below"],
  ] as const) {
    cmd(`workbench.action.moveEditorTo${id}Group`, title, "View", () =>
      moveActiveEditor(editors.neighbourOf(activeGroup(), direction), direction),
    );
  }
  cmd("workbench.action.joinAllGroups", "Combine All Editors", "View", () => editors.setLayout(LAYOUTS.editorLayoutSingle.spec));
  cmd("workbench.action.evenEditorWidths", "Reset Editor Group Sizes", "View", () => editors.evenGroupSizes());
  for (const [id, layout] of Object.entries(LAYOUTS)) {
    cmd(`workbench.action.${id}`, layout.title, "View", () => editors.setLayout(layout.spec));
  }

  // ---- Editor view toggles (View menu) ----
  cmd("editor.action.toggleWordWrap", "Toggle Word Wrap", "View", () => {
    const editor = editors.activeCodeEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;
    const current = editor.getOption(monaco.editor.EditorOption.wordWrap);
    const next = current === "off" ? "on" : "off";
    wordWrapOverrides.set(model, next);
    editor.updateOptions({ wordWrap: next });
  });
  cmd("editor.action.toggleColumnSelection", "Toggle Column Selection Mode", "Selection", () =>
    configuration.update("editor.columnSelection", !configuration.get<boolean>("editor.columnSelection")),
  );
  cmd("editor.action.toggleMinimap", "Toggle Minimap", "View", () =>
    configuration.update("editor.minimap.enabled", !configuration.get<boolean>("editor.minimap.enabled")),
  );
  cmd("editor.action.toggleRenderWhitespace", "Toggle Render Whitespace", "View", () =>
    configuration.update("editor.renderWhitespace", configuration.get<string>("editor.renderWhitespace") === "none" ? "selection" : "none"),
  );
}

function startContextKeys(): void {
  setActiveContext(() => contextOfEditor(editors.activeCodeEditor()));
  const editorIsOpen = createContextKey("editorIsOpen", false);
  const groupEmpty = createContextKey("activeEditorGroupEmpty", true);
  const multipleGroups = createContextKey("multipleEditorGroups", false);
  const groupIndex = createContextKey("activeEditorGroupIndex", 1);
  const groupLast = createContextKey("activeEditorGroupLast", true);
  const groupLocked = createContextKey("activeEditorGroupLocked", false);
  const groupCount = createContextKey("groupEditorsCount", 0);
  const dirty = createContextKey("activeEditorIsDirty", false);
  const notPreview = createContextKey("activeEditorIsNotPreview", false);
  const isReadonly = createContextKey("activeEditorIsReadonly", false);
  const activeEditor = createContextKey<string>("activeEditor", "");
  const resourceKeys = Object.entries(resourceContext(undefined)).map(([name, none]) => [name, createContextKey<unknown>(name, none)] as const);
  const compareActive = createContextKey("textCompareEditorActive", false);
  /** The kinds of extensions' pages and editors. */
  const pageKeys = ["activeWebviewPanelId", "activeCustomEditorId"].map((name) => [name, createContextKey<unknown>(name, "")] as const);
  effect(() => {
    const groups = editors.groups.value;
    const group = editors.activeGroup.value;
    const entry = group.active.value;
    const index = groups.indexOf(group);
    editorIsOpen.set(groups.some((g) => g.editors.value.length > 0));
    groupEmpty.set(group.editors.value.length === 0);
    multipleGroups.set(groups.length > 1);
    groupIndex.set(index + 1);
    groupLast.set(index === groups.length - 1);
    groupLocked.set(group.locked.value);
    groupCount.set(group.editors.value.length);
    const file = entry ? inputFile(entry.input) : undefined;
    dirty.set(!!entry && isDirty(entry.input));
    notPreview.set(!!entry && !entry.preview);
    isReadonly.set(!!file?.readonly.value);
    activeEditor.set(
      !entry
        ? ""
        : entry.input.kind === "diff"
          ? "workbench.editors.textDiffEditor"
          : entry.input.kind === "text"
            ? "workbench.editors.files.textFileEditor"
            : entry.input.kind === "custom"
              ? (entry.input.type ?? entry.input.id)
              : "workbench.editors.binaryResourceEditor",
    );
    compareActive.set(entry?.input.kind === "diff");
    const context = resourceContext(entry && inputResource(entry.input), file?.language.value);
    for (const [name, key] of resourceKeys) key.set(context[name]);
    const own = entry?.input.kind === "custom" ? entry.input.context : undefined;
    for (const [name, key] of pageKeys) key.set(own?.[name] ?? "");
  });
}

/** "● name — folder — Twominal Code", as VS Code's default title. */
function startWindowTitle(): void {
  const window = getCurrentWindow();
  let last = "";
  effect(() => {
    const entry = editors.activeEntry.value;
    const parts = [entry ? inputName(entry.input) : undefined, workspaceName(), product.name].filter(Boolean);
    const title = `${entry && isDirty(entry.input) ? "● " : ""}${parts.join(" — ")}`;
    if (title === last) return;
    last = title;
    document.title = title;
    void window.setTitle(title).catch(() => undefined);
  });
}

/** Files shown in an editor join the recently opened list, once a session. */
function startRecentFiles(): void {
  const added = new Set<string>();
  effect(() => {
    const entry = editors.activeEntry.value;
    const path = entry && (entry.input.kind === "text" || entry.input.kind === "custom") ? inputPath(entry.input) : undefined;
    if (!path || added.has(path)) return;
    added.add(path);
    void recentAdd(path, "file").catch(() => undefined);
  });
}

export function startEditors(): void {
  registerEditorSettings();
  registerEditorCommands();
  startNewFile();
  startContextKeys();
  startWindowTitle();
  startRecentFiles();
  startFormatting();
  startSaveActions();
  startOpenCommands();
  effect(() => {
    void configuration.version.value;
    setSemanticHighlighting(configuration.get("editor.semanticHighlighting.enabled"));
  });
  editorAreaContent.value = () => h(EditorArea, {});
  // Automatic saves that fail say so, once per file until it saves.
  const reported = new Set<string>();
  textFiles.onDidFailAutoSave(({ file, error }) => {
    const key = file.resource.toString();
    if (reported.has(key)) return;
    reported.add(key);
    notifications.error(`Failed to save '${file.name.value}': ${error instanceof Error ? error.message : String(error)}`);
  });
  textFiles.onDidSave(({ file }) => reported.delete(file.resource.toString()));
  textFiles.cursorLines = (file) => {
    const lines: number[] = [];
    for (const group of editors.groups.value) {
      const editor = group.view?.codeEditor();
      if (editor?.getModel() === file.model) {
        for (const selection of editor.getSelections() ?? []) lines.push(selection.positionLineNumber);
      }
    }
    return lines;
  };
  // Going into the page of an extension is not going to another window.
  window.addEventListener("blur", () => setTimeout(() => document.hasFocus() || autoSaveOn("windowChange")));
}
