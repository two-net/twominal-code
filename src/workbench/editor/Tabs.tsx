// A group's tab bar: one tab per editor, the dirty marker, preview tabs in
// italics, drag to reorder or to another group, and the group's actions.

import { useCallback, useRef, useState } from "preact/hooks";
import { revealTitle } from "../ui/systemWords";
import { t } from "../../base/l10n";
import { openDropped } from "./openDropped";
import { canPlace, pathsOfDrop } from "../ui/systemDrop";
import { useDragEnd } from "../ui/useDragEnd";
import { executeCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { fileDecoration } from "../decorations/decorations";
import { Codicon } from "../ui/labels";
import { useActiveLine, useGlide } from "../ui/motion";
import { moveBetweenTabs, scrollSideways, tabProps, useActiveInView } from "../ui/tabStrip";
import { monaco } from "../../editor-core/monaco";
import { contextMenu, contextOfEditor, type MenuContext } from "../menus";
import { resourceContext } from "../resourceContext";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { MenuActions, RunActions } from "../ui/MenuActions";
import { editors, inputFile, inputName, inputPath, inputResource, isComparison, isDirty, type EditorEntry, type EditorGroup } from "./editors";
import type { EditorPlace } from "./editorArgs";
import { closeEntries } from "./editorActions";
import { AnyIcon } from "../ui/FileIcon";
import { dirname, basename } from "../../base/paths";
import { tildify } from "../ui/paths";

export const EDITOR_DRAG_TYPE = "application/x-twominal-editor";
/** File paths dragged from the explorer, as a JSON array. */
export const RESOURCES_DRAG_TYPE = "application/x-twominal-resources";

export interface EditorDragData {
  groupId: number;
  inputId: string;
}

/** Tab descriptions that tell apart tabs with the same name: their folder. */
function descriptions(entries: readonly EditorEntry[]): Map<EditorEntry, string> {
  const byName = new Map<string, EditorEntry[]>();
  for (const entry of entries) {
    const name = inputName(entry.input);
    byName.set(name, [...(byName.get(name) ?? []), entry]);
  }
  const result = new Map<EditorEntry, string>();
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    for (const entry of same) {
      const path = inputPath(entry.input);
      if (path) result.set(entry, basename(dirname(path)));
    }
  }
  return result;
}

function tabTooltip(entry: EditorEntry, state?: string): string {
  const path = inputPath(entry.input);
  const file = inputFile(entry.input);
  let text = path ? tildify(path) : inputName(entry.input);
  if (file?.orphaned.value) text += ` • ${t("Deleted")}`;
  else if (file?.readonly.value) text += ` • ${t("Read-only")}`;
  if (isDirty(entry.input)) text += ` • ${t("Unsaved")}`;
  if (state) text += ` • ${state}`;
  return text;
}

function tabMenu(group: EditorGroup, entry: EditorEntry): ContextMenuItem[] {
  const list = group.editors.value;
  const index = group.indexOf(entry);
  const path = inputPath(entry.input);
  const { resource, context } = editorContext(entry);
  const args = [resource, { groupId: editors.groups.peek().indexOf(group), editorIndex: index } satisfies EditorPlace];
  const item = (label: string, command: string, enabled = true): ContextMenuItem => ({ label, command, args, enabled });
  const own: ContextMenuItem[] = [
    { group: "1_close" },
    item(t("Close"), "workbench.action.closeActiveEditor"),
    item(t("Close Others"), "workbench.action.closeOtherEditors", list.length > 1),
    item(t("Close to the Right"), "workbench.action.closeEditorsToTheRight", index < list.length - 1),
    item(t("Close Saved"), "workbench.action.closeUnmodifiedEditors"),
    item(t("Close All"), "workbench.action.closeEditorsInGroup"),
    { group: "1_cutcopypaste" },
    { label: t("Copy Path"), command: "copyFilePath", args: [path], enabled: !!path },
    { label: t("Copy Relative Path"), command: "copyRelativeFilePath", args: [path], enabled: !!path },
    { group: "1_open" },
    item(t("Reopen Editor With..."), "workbench.action.reopenWithEditor", !isComparison(entry.input) && !!resource),
    { group: "2_files" },
    { label: revealTitle(), command: "revealFileInOS", args: [path], enabled: !!path },
    { label: t("Reveal in Explorer View"), command: "workbench.files.action.showActiveFileInExplorer", args: [path], enabled: !!path },
    { group: "3_preview" },
    item(t("Keep Open"), "workbench.action.keepEditor", entry.preview),
    { group: "5_split" },
    item(t("Split Up"), "workbench.action.splitEditorUp"),
    item(t("Split Down"), "workbench.action.splitEditorDown"),
    item(t("Split Left"), "workbench.action.splitEditorLeft"),
    item(t("Split Right"), "workbench.action.splitEditorRight"),
  ];
  return contextMenu("editor/title/context", own, { context, args: resource ? args : [] });
}

/** What the menus of an editor are about. */
function editorContext(entry: EditorEntry | undefined): { resource: monaco.Uri | undefined; context: MenuContext } {
  const file = entry && inputFile(entry.input);
  const resource = entry && inputResource(entry.input);
  const isDiff = entry?.input.kind === "diff";
  const own = entry?.input.kind === "custom" ? entry.input.context : undefined;
  return { resource, context: { ...resourceContext(resource, file?.language.value), ...own, isInDiffEditor: !!entry && isComparison(entry.input), textCompareEditorActive: isDiff, textCompareEditorVisible: isDiff } };
}

export function Tabs({ group }: { group: EditorGroup }) {
  const list = group.editors.value;
  const active = group.active.value;
  const strip = useRef<HTMLDivElement>(null);
  const [dropIndex, setDropIndex] = useState<number>();
  useDragEnd(useCallback(() => setDropIndex(undefined), []));
  const labels = descriptions(list);
  useGlide(strip, list.map((e) => e.input.id).join("\n"));
  useActiveLine(strip, active?.input.id);
  useActiveInView(strip, `${active?.input.id} ${list.length}`);

  const onDrop = (e: DragEvent, index: number) => {
    setDropIndex(undefined);
    const data = e.dataTransfer?.getData(EDITOR_DRAG_TYPE);
    if (data) {
      e.preventDefault();
      e.stopPropagation();
      const { groupId, inputId } = JSON.parse(data) as EditorDragData;
      const from = editors.groups.value.find((g) => g.id === groupId);
      const entry = from?.find(inputId);
      if (!from || !entry) return;
      if (from === group) {
        const current = group.indexOf(entry);
        group.move(entry, current < index ? index - 1 : index);
      } else {
        editors.moveEditor(from, entry, group, { index, copy: e.altKey });
      }
      return;
    }
    const resources = e.dataTransfer?.getData(RESOURCES_DRAG_TYPE);
    if (resources) {
      e.preventDefault();
      e.stopPropagation();
      void (async () => {
        let at = index;
        for (const path of JSON.parse(resources) as string[]) {
          await editors.openFile(path, { group, preview: false, index: at++ });
        }
      })();
    } else if (canPlace(e.dataTransfer)) {
      e.preventDefault();
      e.stopPropagation();
      void pathsOfDrop(e.dataTransfer).then((paths) => openDropped(paths, group, index));
    }
  };

  const onDragOver = (e: DragEvent, index: number) => {
    const types = e.dataTransfer?.types ?? [];
    const placed = canPlace(e.dataTransfer);
    if (!types.includes(EDITOR_DRAG_TYPE) && !types.includes(RESOURCES_DRAG_TYPE) && !placed) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey || placed ? "copy" : "move";
    setDropIndex(index);
  };

  return (
    <div class="tabs-container">
      <div
        class="tabs"
        ref={strip}
        role="tablist"
        aria-label={editors.groups.value.length > 1 ? t("Editors of group {0}", editors.groups.value.indexOf(group) + 1) : t("Editors")}
        onDblClick={(e) => {
          if (e.target === e.currentTarget) {
            editors.setActiveGroup(group);
            void executeCommand("workbench.action.files.newUntitledFile");
          }
        }}
        onWheel={scrollSideways}
        onKeyDown={moveBetweenTabs}
        onDragOver={(e) => onDragOver(e, list.length)}
        onDragLeave={(e) => {
          if (!strip.current?.contains(e.relatedTarget as Node)) setDropIndex(undefined);
        }}
        onDrop={(e) => onDrop(e, list.length)}
      >
        {list.map((entry, index) => {
          const file = inputFile(entry.input);
          const dirty = isDirty(entry.input);
          const name = inputName(entry.input);
          const description = labels.get(entry);
          const path = inputPath(entry.input);
          // Git colours on the tab of a file (workbench.editor.decorations.*), also when it is compared, but not when it is a version of it.
          const isFile = entry.input.kind === "text" || entry.input.kind === "custom" || (entry.input.kind === "diff" && !entry.input.modifiedModel) || (entry.input.kind === "imageDiff" && entry.input.modified.scheme === "file");
          const decoration = path && isFile ? fileDecoration(path) : undefined;
          const decoColor = decoration?.color && settingValue("workbench.editor.decorations.colors", true) ? decoration.color : undefined;
          const decoLetter = decoration?.letter && settingValue("workbench.editor.decorations.badges", true) ? decoration.letter : undefined;
          const icon =
            entry.input.kind === "image" ? "file-media" : entry.input.kind === "custom" ? entry.input.icon : { path: path ?? name };
          return (
            <div
              key={entry.input.id}
              class={`tab${entry === active ? " active" : ""}${entry.preview ? " preview" : ""}${dirty ? " dirty" : ""}${file?.orphaned.value ? " deleted" : ""}${dropIndex === index ? " drop-before" : ""}`}
              {...tabProps(`editors-${group.id}`, entry.input.id, entry === active)}
              aria-label={[name, description, dirty && t("Unsaved"), file?.orphaned.value ? t("Deleted") : file?.readonly.value && t("Read-only"), decoration?.tooltip, entry.preview && t("Preview")].filter(Boolean).join(", ")}
              title={tabTooltip(entry, decoration?.tooltip)}
              draggable
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onMouseUp={(e) => {
                if (e.button === 1) void closeEntries(group, [entry]);
              }}
              onClick={() => editors.openInput(entry.input, { group, preview: entry.preview })}
              onDblClick={(e) => {
                e.stopPropagation();
                editors.pin(group, entry);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
                // Space shows the editor and stays in the row of tabs.
                if (e.key === "Enter" || e.key === " ") void editors.openInput(entry.input, { group, preview: entry.preview, preserveFocus: e.key === " " });
                else if (e.key === "Delete") void closeEntries(group, [entry]);
                else return;
                e.preventDefault();
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                void showContextMenu(tabMenu(group, entry));
              }}
              onDragStart={(e) => {
                const data: EditorDragData = { groupId: group.id, inputId: entry.input.id };
                e.dataTransfer?.setData(EDITOR_DRAG_TYPE, JSON.stringify(data));
                if (path) {
                  e.dataTransfer?.setData(RESOURCES_DRAG_TYPE, JSON.stringify([path]));
                  e.dataTransfer?.setData("text/plain", path);
                }
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove";
              }}
              onDragOver={(e) => {
                // Dropping on the right half of a tab puts the editor after it.
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onDragOver(e, e.clientX > rect.left + rect.width / 2 ? index + 1 : index);
              }}
              onDrop={(e) => {
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onDrop(e, e.clientX > rect.left + rect.width / 2 ? index + 1 : index);
              }}
            >
              <AnyIcon icon={icon} class="tab-icon" />
              <span class="tab-label" style={decoColor ? { color: decoColor } : undefined}>
                {name}
              </span>
              {description && <span class="tab-description">{description}</span>}
              {decoLetter && (
                <span class="tab-deco-letter" style={decoColor ? { color: decoColor } : undefined}>
                  {decoLetter}
                </span>
              )}
              <span
                class="tab-close"
                title={dirty ? t("Unsaved changes") : t("Close")}
                // For the mouse, and no button: there can be none in a tab. With the keyboard it is Delete, and a command.
                aria-hidden="true"
                onClick={(e) => {
                  e.stopPropagation();
                  void closeEntries(group, [entry]);
                }}
              >
                <Codicon name="close" class="tab-close-icon" />
                <Codicon name="circle-filled" class="tab-dirty-icon" />
              </span>
            </div>
          );
        })}
        <div class={`tabs-filler${dropIndex === list.length ? " drop-before" : ""}`} />
      </div>
      <EditorActions group={group} active={active} />
    </div>
  );
}

function EditorActions({ group, active }: { group: EditorGroup; active: EditorEntry | undefined }) {
  const { resource, context } = editorContext(active);
  // The editor's own keys, such as `editorLangId`, count here too.
  void group.viewVersion.value;
  const base = contextOfEditor(active ? group.view?.codeEditor() : undefined);
  const here = [resource, { groupId: editors.groups.value.indexOf(group) } satisfies EditorPlace];
  const args = resource ? here : [];
  return (
    <div class="editor-actions">
      {group.locked.value && (
        <button class="action-button" title={t("Unlock Group: files open in it only when you open them there")} aria-label={t("Unlock Group")} onClick={() => void executeCommand("workbench.action.unlockEditorGroup", ...here)}>
          <Codicon name="lock" />
        </button>
      )}
      <RunActions menu="editor/title/run" context={context} base={base} args={args} />
      <MenuActions
        menu="editor/title"
        context={context}
        base={base}
        args={args}
        more={() => [
          { group: "5_close" },
          { label: t("Close All"), command: "workbench.action.closeEditorsInGroup", args: here },
          { label: t("Close Saved"), command: "workbench.action.closeUnmodifiedEditors", args: here },
          { group: "6_split" },
          { label: t("Split Up"), command: "workbench.action.splitEditorUp", args: here },
          { label: t("Split Down"), command: "workbench.action.splitEditorDown", args: here },
          { label: t("Split Left"), command: "workbench.action.splitEditorLeft", args: here },
          { label: t("Split Right"), command: "workbench.action.splitEditorRight", args: here },
          { group: "8_group" },
          { label: t("Lock Group"), checked: group.locked.value, command: "workbench.action.toggleEditorGroupLock", args: here },
          { label: t("Close Group"), command: "workbench.action.closeGroup", args: here, enabled: editors.groups.value.length > 1 || group.editors.value.length > 0 },
        ]}
      >
        <button class="action-button" title={t("Split Editor Right")} aria-label={t("Split Editor Right")} onClick={() => editors.splitGroup(group, "right")} disabled={!active}>
          <Codicon name="split-horizontal" />
        </button>
      </MenuActions>
    </div>
  );
}
