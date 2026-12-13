// A group's tab bar: one tab per editor, the dirty marker, preview tabs in
// italics, drag to reorder or to another group, and the group's actions.

import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { useDragEnd } from "../ui/useDragEnd";
import { executeCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { fileDecoration } from "../decorations/decorations";
import { Codicon } from "../ui/labels";
import { useActiveLine, useGlide } from "../ui/motion";
import { monaco } from "../../editor-core/monaco";
import { contextMenu, contextOfEditor, type MenuContext } from "../menus";
import { resourceContext } from "../resourceContext";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { MenuActions, RunActions } from "../ui/MenuActions";
import { editors, inputFile, inputName, inputPath, inputResource, isDirty, type EditorEntry, type EditorGroup } from "./editors";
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

function tabTooltip(entry: EditorEntry): string {
  const path = inputPath(entry.input);
  const file = inputFile(entry.input);
  let text = path ? tildify(path) : inputName(entry.input);
  if (file?.orphaned.value) text += " • Deleted";
  else if (file?.readonly.value) text += " • Read-only";
  if (isDirty(entry.input)) text += " • Unsaved";
  return text;
}

/** The command is about the active editor, so this one becomes it. */
async function reopen(group: EditorGroup, entry: EditorEntry): Promise<void> {
  editors.openInput(entry.input, { group, preview: entry.preview });
  await executeCommand("workbench.action.reopenWithEditor");
}

function tabMenu(group: EditorGroup, entry: EditorEntry): ContextMenuItem[] {
  const list = group.editors.value;
  const index = group.indexOf(entry);
  const path = inputPath(entry.input);
  const close = (entries: EditorEntry[]) => () => closeEntries(group, entries);
  const own: ContextMenuItem[] = [
    { group: "1_close" },
    { label: "Close", run: close([entry]) },
    { label: "Close Others", run: close(list.filter((e) => e !== entry)), enabled: list.length > 1 },
    { label: "Close to the Right", run: close(list.slice(index + 1)), enabled: index < list.length - 1 },
    { label: "Close Saved", run: close(list.filter((e) => !isDirty(e.input))) },
    { label: "Close All", run: close([...list]) },
    { group: "1_cutcopypaste" },
    { label: "Copy Path", run: () => executeCommand("copyFilePath", path), enabled: !!path },
    { label: "Copy Relative Path", run: () => executeCommand("copyRelativeFilePath", path), enabled: !!path },
    { group: "1_open" },
    { label: "Reopen Editor With...", run: () => reopen(group, entry), enabled: entry.input.kind !== "diff" && !!inputResource(entry.input) },
    { group: "2_files" },
    { label: "Reveal in Finder", run: () => executeCommand("revealFileInOS", path), enabled: !!path },
    { label: "Reveal in Explorer View", run: () => executeCommand("workbench.files.action.showActiveFileInExplorer", path), enabled: !!path },
    { group: "3_preview" },
    { label: "Keep Open", run: () => editors.pin(group, entry), enabled: entry.preview },
    { group: "5_split" },
    { label: "Split Up", run: () => splitWith(group, entry, "up") },
    { label: "Split Down", run: () => splitWith(group, entry, "down") },
    { label: "Split Left", run: () => splitWith(group, entry, "left") },
    { label: "Split Right", run: () => splitWith(group, entry, "right") },
  ];
  const { resource, context } = editorContext(entry);
  return contextMenu("editor/title/context", own, { context, args: resource ? [resource, { groupId: editors.groups.peek().indexOf(group), editorIndex: index }] : [] });
}

/** What the menus of an editor are about. */
function editorContext(entry: EditorEntry | undefined): { resource: monaco.Uri | undefined; context: MenuContext } {
  const file = entry && inputFile(entry.input);
  const resource = entry && inputResource(entry.input);
  const isDiff = entry?.input.kind === "diff";
  const own = entry?.input.kind === "custom" ? entry.input.context : undefined;
  return { resource, context: { ...resourceContext(resource, file?.language.value), ...own, isInDiffEditor: isDiff, textCompareEditorActive: isDiff, textCompareEditorVisible: isDiff } };
}

function splitWith(group: EditorGroup, entry: EditorEntry, direction: "up" | "down" | "left" | "right") {
  group.activate(entry);
  editors.splitGroup(group, direction);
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

  // Keep the active tab in view.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, list.length]);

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
    }
  };

  const onDragOver = (e: DragEvent, index: number) => {
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes(EDITOR_DRAG_TYPE) && !types.includes(RESOURCES_DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
    setDropIndex(index);
  };

  return (
    <div class="tabs-container">
      <div
        class="tabs"
        ref={strip}
        role="tablist"
        onDblClick={(e) => {
          if (e.target === e.currentTarget) {
            editors.setActiveGroup(group);
            void executeCommand("workbench.action.files.newUntitledFile");
          }
        }}
        onWheel={(e) => {
          // A vertical wheel scrolls the tabs sideways.
          if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current.scrollLeft += e.deltaY;
        }}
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
          // Git colours on file tabs (workbench.editor.decorations.*), not on diffs.
          const decoration = path && (entry.input.kind === "text" || entry.input.kind === "custom") ? fileDecoration(path) : undefined;
          const decoColor = decoration?.color && settingValue("workbench.editor.decorations.colors", true) ? decoration.color : undefined;
          const decoLetter = decoration?.letter && settingValue("workbench.editor.decorations.badges", false) ? decoration.letter : undefined;
          const icon =
            entry.input.kind === "diff" ? "diff" : entry.input.kind === "image" ? "file-media" : entry.input.kind === "custom" ? entry.input.icon : { path: path ?? name };
          return (
            <div
              key={entry.input.id}
              class={`tab${entry === active ? " active" : ""}${entry.preview ? " preview" : ""}${dirty ? " dirty" : ""}${file?.orphaned.value ? " deleted" : ""}${dropIndex === index ? " drop-before" : ""}`}
              role="tab"
              aria-selected={entry === active}
              title={tabTooltip(entry)}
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
              <button
                class="tab-close"
                title={dirty ? "Unsaved changes" : "Close"}
                aria-label={`Close ${name}`}
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeEntries(group, [entry]);
                }}
              >
                <Codicon name="close" class="tab-close-icon" />
                <Codicon name="circle-filled" class="tab-dirty-icon" />
              </button>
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
  const args = resource ? [resource, { groupId: editors.groups.value.indexOf(group) }] : [];
  return (
    <div class="editor-actions">
      {group.locked.value && (
        <button class="action-button" title="Unlock Group: files open in it only when you open them there" aria-label="Unlock Group" onClick={() => (group.locked.value = false)}>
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
          { label: "Close All", run: () => closeEntries(group, [...group.editors.value]) },
          { label: "Close Saved", run: () => closeEntries(group, group.editors.value.filter((e) => !isDirty(e.input))) },
          { group: "6_split" },
          { label: "Split Up", command: "workbench.action.splitEditorUp" },
          { label: "Split Down", command: "workbench.action.splitEditorDown" },
          { label: "Split Left", command: "workbench.action.splitEditorLeft" },
          { label: "Split Right", command: "workbench.action.splitEditorRight" },
          { group: "8_group" },
          { label: "Lock Group", checked: group.locked.value, run: () => void (group.locked.value = !group.locked.value) },
          { label: "Close Group", run: () => closeGroup(group), enabled: editors.groups.value.length > 1 || group.editors.value.length > 0 },
        ]}
      >
        <button class="action-button" title="Split Editor Right" aria-label="Split Editor Right" onClick={() => editors.splitGroup(group, "right")} disabled={!active}>
          <Codicon name="split-horizontal" />
        </button>
      </MenuActions>
    </div>
  );
}

async function closeGroup(group: EditorGroup) {
  if (await closeEntries(group, [...group.editors.value])) editors.removeGroup(group);
}
