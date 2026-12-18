// The explorer's tree view. Only the rows in view are rendered, so large
// folders stay fast.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { revealTitle } from "../ui/systemWords";
import { t } from "../../base/l10n";
import { drawnRows, placeOf, rowId } from "../ui/rowKeys";
import { canPlace, pathsOfDrop } from "../ui/systemDrop";
import { useDragEnd } from "../ui/useDragEnd";
import { isMac } from "../../base/os";
import { dirname } from "../../base/paths";
import { executeCommand } from "../commands";
import { editors } from "../editor/editors";
import { EDITOR_DRAG_TYPE, RESOURCES_DRAG_TYPE } from "../editor/Tabs";
import { settingValue } from "../config/settingValue";
import { fileDecoration } from "../decorations/decorations";
import { Codicon } from "../ui/labels";
import { explorerIcons } from "../themes/fileIcons";
import { FileIcon } from "../ui/FileIcon";
import { monaco } from "../../editor-core/monaco";
import { contextMenu } from "../menus";
import { resourceContext } from "../resourceContext";
import { hasTimeline } from "../timeline/timeline";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { shown } from "../ui/paths";
import { notifications } from "../notifications/notifications";
import { vimActive } from "../vim/vimMode";
import { explorer } from "./explorer";
import type { ExplorerItem } from "./explorerModel";
import { validateName } from "./explorerModel";

const ROW_HEIGHT = 22;
const INDENT = 8;
const OVERSCAN = 10;

function openItem(item: ExplorerItem, options: { preview: boolean; sideways?: boolean; preserveFocus?: boolean }) {
  if (item.isDirectory) return;
  if (options.sideways) {
    const group = editors.neighbourOf(editors.activeGroup.value, "right") ?? editors.splitGroup(editors.activeGroup.value, "right", false);
    void explorer.openFile(item.path, { group, preview: options.preview });
    return;
  }
  void explorer.openFile(item.path, { preview: options.preview, preserveFocus: options.preserveFocus });
}

function itemMenu(item: ExplorerItem | undefined): ContextMenuItem[] {
  const model = explorer.model;
  const root = model?.defaultFolder();
  const isRoot = !item || !!model?.isRoot(item);
  const isWorkspaceFolder = !!item && !!model?.multiRoot && model.isRoot(item);
  const isFile = !!item && !item.isDirectory;
  const path = item?.path ?? root?.path;
  const own: ContextMenuItem[] = [
    { label: t("New File..."), command: "explorer.newFile" },
    { label: t("New Folder..."), command: "explorer.newFolder" },
    { label: revealTitle(), command: "revealFileInOS", args: [path] },
    "-",
    ...(isFile
      ? [
          { label: t("Open to the Side"), command: "explorer.openToSide" },
          { label: t("Open With..."), command: "explorer.openWith", args: [path] },
        ]
      : [{ label: t("Find in Folder..."), command: "filesExplorer.findInFolder", args: [path] }]),
    ...(item && (isFile || hasTimeline(monaco.Uri.file(item.path), true)) ? ([{ group: "4_timeline" }, { label: t("Open Timeline"), command: "files.openTimeline", args: [path], enabled: !isFile || hasTimeline(monaco.Uri.file(item.path)) }] as ContextMenuItem[]) : []),
    { group: "4_agents" },
    { label: t("Add to Agent Thread"), command: "twominal.agents.addFile", args: [path] },
    { group: "5_cutcopypaste" },
    { label: t("Cut"), command: "filesExplorer.cut", enabled: !isRoot },
    { label: t("Copy"), command: "filesExplorer.copy", enabled: !isRoot },
    { label: t("Paste"), command: "filesExplorer.paste" },
    { group: "6_copypath" },
    { label: t("Copy Path"), command: "copyFilePath", args: [path] },
    { label: t("Copy Relative Path"), command: "copyRelativeFilePath", args: [path] },
    { group: "7_modification" },
    { label: t("Rename..."), command: "renameFile", enabled: !isRoot },
    { label: t("Delete"), command: "moveFileToTrash", enabled: !isRoot },
    ...(isWorkspaceFolder
      ? ([{ group: "8_workspace" }, { label: t("Add Folder to Workspace..."), command: "workbench.action.addRootFolder" }, { label: t("Remove Folder from Workspace"), command: "workbench.action.removeRootFolder", args: [item!.path] }] as ContextMenuItem[])
      : []),
  ];
  const selected = explorer.selection.value;
  const uris = (item && selected.includes(item) ? selected : item ? [item] : []).map((one) => monaco.Uri.file(one.path));
  const context = { ...resourceContext(path, isFile ? undefined : ""), explorerResourceIsFolder: !isFile, explorerResourceIsRoot: isRoot, listMultiSelection: uris.length > 1, listDoubleSelection: uris.length === 2 };
  return contextMenu("explorer/context", own, { context, args: path ? [monaco.Uri.file(path), uris.length ? uris : [monaco.Uri.file(path)]] : [] });
}

const idOf = (item: ExplorerItem) => rowId("explorer", item.path);

/** A file whose icon stands where a folder's arrow is has no place for one. */
const hasArrowPlace = (icons: typeof explorerIcons.value, isDirectory: boolean) => icons.arrows && (isDirectory || !icons.filesInPlaceOfArrows);

function InlineInput({ initial, siblings, current, isDirectory, depth, onCommit }: {
  initial: string;
  siblings: { name: string; isDirectory: boolean }[];
  current?: string;
  isDirectory: boolean;
  depth: number;
  onCommit(value: string | undefined): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const error = validateName(value, siblings, current);
  useLayoutEffect(() => {
    const el = input.current!;
    el.focus();
    // Select the name without its extension, as VS Code does.
    const dot = isDirectory ? -1 : initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    onCommit(commit && !error && value.trim() ? value : undefined);
  };
  const icons = explorerIcons.value;
  return (
    <div class="explorer-row editing" style={{ paddingLeft: `${depth * INDENT + 8}px` }}>
      {hasArrowPlace(icons, isDirectory) && <span class="explorer-twistie" />}
      {(icons.folders || !isDirectory) && <FileIcon path={value || "file"} kind={isDirectory ? "folder" : "file"} class="explorer-icon" />}
      <div class="explorer-input-wrap">
        <input
          ref={input}
          class={`explorer-input${error && value ? " invalid" : ""}`}
          value={value}
          spellcheck={false}
          aria-label={current ? t("Rename") : isDirectory ? t("New folder name") : t("New file name")}
          aria-invalid={!!error && !!value}
          aria-describedby={error && value ? "explorer-input-error" : undefined}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              if (!error) finish(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finish(false);
            }
          }}
          onBlur={() => finish(!error)}
        />
        {error && value && <div class="explorer-input-error" id="explorer-input-error" role="alert">{error.replace(/\*\*/g, "")}</div>}
      </div>
    </div>
  );
}

export function ExplorerView() {
  const model = explorer.model!;
  // Re-render on tree changes.
  void model.version.value;
  const rows = model.rows();
  const edit = explorer.edit.value;
  const selection = explorer.selection.value;
  const focused = explorer.focused.value;
  const cut = explorer.clipboard.value?.cut ? new Set(explorer.clipboard.value.paths) : undefined;
  const list = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const [dropTarget, setDropTarget] = useState<string>();
  useDragEnd(useCallback(() => setDropTarget(undefined), []));
  const typed = useRef({ text: "", at: 0 });
  const [finding, setFinding] = useState<string | undefined>(undefined);
  const findStatus = useRef<(() => void) | undefined>(undefined);

  // Rows plus the new-entry row, where it goes.
  type Row = { item: ExplorerItem } | { create: { parent: ExplorerItem; isDirectory: boolean } };
  const icons = explorerIcons.value;
  const display: Row[] = rows.map((item) => ({ item }));
  if (edit?.kind === "new") {
    const at = edit.parent === model.root ? 0 : rows.indexOf(edit.parent) + 1;
    display.splice(at, 0, { create: { parent: edit.parent, isDirectory: edit.isDirectory } });
  }

  useEffect(() => {
    const el = list.current!;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    explorer.view = {
      focus: () => list.current?.focus(),
      reveal: (item) => {
        const el = list.current;
        if (!el) return;
        const index = model.rows().indexOf(item);
        if (index < 0) return;
        const top = index * ROW_HEIGHT;
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
      },
    };
    return () => {
      explorer.view = undefined;
    };
  }, [model]);

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(display.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);

  const focusRow = (item: ExplorerItem | undefined, extend = false) => {
    if (!item) return;
    if (extend && explorer.anchor) {
      const a = rows.indexOf(explorer.anchor);
      const b = rows.indexOf(item);
      explorer.select(rows.slice(Math.min(a, b), Math.max(a, b) + 1), item);
    } else {
      explorer.anchor = item;
      explorer.select([item]);
    }
  };

  /** Moves the focus and keeps what is selected. */
  const focusOnly = (item: ExplorerItem | undefined) => {
    if (item) explorer.select(explorer.selection.value, item);
  };
  const toggleRow = (item: ExplorerItem) => {
    const current = explorer.selection.value;
    explorer.select(current.includes(item) ? current.filter((i) => i !== item) : [...current, item], item);
    explorer.anchor = item;
  };

  const onClick = (e: MouseEvent, item: ExplorerItem) => {
    list.current?.focus();
    const toggle = isMac() ? e.metaKey : e.ctrlKey;
    if (e.shiftKey && explorer.anchor) {
      focusRow(item, true);
      return;
    }
    if (toggle) {
      toggleRow(item);
      return;
    }
    focusRow(item);
    if (item.isDirectory) {
      if (item.expanded) model.collapse(item);
      else void model.expand(item);
    } else {
      openItem(item, { preview: true, preserveFocus: true });
    }
  };

  /** Focuses the next entry, from `start` on and around, whose name starts with `prefix`. */
  const jumpTo = (prefix: string, start: number) => {
    const ordered = [...rows.slice(Math.max(0, start)), ...rows.slice(0, Math.max(0, start))];
    const match = ordered.find((r) => r.name.toLowerCase().startsWith(prefix));
    if (match) focusRow(match);
  };

  /** With Vim mode on, letters move, and `/` comes before a name to jump to. */
  const endFind = () => {
    if (finding === undefined) return;
    setFinding(undefined);
    findStatus.current?.();
  };
  const find = (text: string) => {
    setFinding(text);
    findStatus.current?.();
    findStatus.current = notifications.status(`/${text}`);
    if (text) jumpTo(text.toLowerCase(), focused ? rows.indexOf(focused) : 0);
  };
  const onFindKey = (e: KeyboardEvent, text: string): boolean => {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === "Enter" || e.key === "Escape" || (e.key === "Backspace" && !text)) endFind();
    else if (e.key === "Backspace") find(text.slice(0, -1));
    else if (e.key.length === 1) find(text + e.key);
    else return false;
    return true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (edit) return;
    if (finding !== undefined && onFindKey(e, finding)) {
      e.preventDefault();
      return;
    }
    const index = focused ? rows.indexOf(focused) : -1;
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    switch (e.key) {
      case "ArrowDown":
        if (e.altKey) {
          focusOnly(rows[Math.min(rows.length - 1, index + 1)]);
          break;
        }
        if (isMac() && e.metaKey) {
          if (focused) openItem(focused, { preview: false });
          break;
        }
        focusRow(rows[Math.min(rows.length - 1, index + 1)], e.shiftKey);
        break;
      case "ArrowUp":
        if (e.altKey) {
          focusOnly(rows[Math.max(0, index - 1)]);
          break;
        }
        if (isMac() && e.metaKey) {
          focusRow(focused?.parent !== model.root ? focused?.parent : focused);
          break;
        }
        focusRow(rows[Math.max(0, index - 1)], e.shiftKey);
        break;
      case "ArrowRight":
        if (!focused?.isDirectory) break;
        if (!focused.expanded) void model.expand(focused);
        else if (focused.children?.length) focusRow(focused.children[0]);
        break;
      case "ArrowLeft":
        if (focused?.isDirectory && focused.expanded) model.collapse(focused);
        else if (focused?.parent && focused.parent !== model.root) focusRow(focused.parent);
        break;
      case "Home":
        focusRow(rows[0], e.shiftKey);
        break;
      case "End":
        focusRow(rows[rows.length - 1], e.shiftKey);
        break;
      case "PageDown":
        focusRow(rows[Math.min(rows.length - 1, index + page)], e.shiftKey);
        break;
      case "PageUp":
        focusRow(rows[Math.max(0, index - page)], e.shiftKey);
        break;
      case "Enter":
      case " ":
        if (!focused) break;
        if (e.shiftKey && (isMac() ? e.metaKey : e.ctrlKey)) {
          toggleRow(focused);
          break;
        }
        if (!selection.includes(focused)) focusRow(focused);
        if (focused.isDirectory) {
          if (focused.expanded) model.collapse(focused);
          else void model.expand(focused);
        } else {
          openItem(focused, { preview: e.key === " ", preserveFocus: e.key === " " });
        }
        break;
      case "Escape":
        explorer.select(focused ? [focused] : []);
        break;
      default:
        // Type to jump to the next entry whose name starts with the letters typed.
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
          if (vimActive.peek()) {
            if (e.key !== "/") return;
            find("");
            break;
          }
          const now = Date.now();
          typed.current = { text: now - typed.current.at < 800 ? typed.current.text + e.key.toLowerCase() : e.key.toLowerCase(), at: now };
          const prefix = typed.current.text;
          jumpTo(prefix, prefix.length > 1 ? index : index + 1);
          break;
        }
        return;
    }
    e.preventDefault();
  };

  // Empty space below the rows means the (first) folder.
  const dropFolder = (item: ExplorerItem | undefined) => {
    const folder = item ? (item.isDirectory ? item : item.parent) : undefined;
    return folder && folder !== model.root ? folder : model.defaultFolder();
  };
  const canDrop = (e: DragEvent) =>
    settingValue("explorer.enableDragAndDrop", true) &&
    (canPlace(e.dataTransfer) || (!!e.dataTransfer?.types.includes(RESOURCES_DRAG_TYPE) && !e.dataTransfer.types.includes(EDITOR_DRAG_TYPE)));

  const onDragOver = (e: DragEvent, item: ExplorerItem | undefined) => {
    if (!canDrop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey || canPlace(e.dataTransfer) ? "copy" : "move";
    setDropTarget(dropFolder(item)?.path);
  };

  const onDrop = (e: DragEvent, item: ExplorerItem | undefined) => {
    setDropTarget(undefined);
    if (!canDrop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const folder = dropFolder(item);
    if (!folder) return;
    // From another program, files are copied: they are not this one's to take away.
    if (canPlace(e.dataTransfer)) return void pathsOfDrop(e.dataTransfer).then((paths) => explorer.drop(paths, folder, true));
    const paths = JSON.parse(e.dataTransfer!.getData(RESOURCES_DRAG_TYPE)) as string[];
    void explorer.drop(paths, folder, e.altKey);
  };

  return (
    <div
      class={`explorer-list${!model.multiRoot && dropTarget === model.root.path ? " drop-target" : ""}`}
      ref={list}
      role="tree"
      aria-label={t("Files Explorer")}
      data-vim-keys={finding === undefined ? "" : "text"}
      data-autofocus
      aria-multiselectable="true"
      aria-activedescendant={focused && !edit ? idOf(focused) : undefined}
      tabIndex={0}
      onScroll={(e) => setScrollTop((e.currentTarget as HTMLElement).scrollTop)}
      onKeyDown={onKeyDown}
      onFocus={() => (explorer.viewFocused.value = true)}
      onBlur={(e) => {
        endFind();
        if (!list.current?.contains(e.relatedTarget as Node)) explorer.viewFocused.value = false;
      }}
      onContextMenu={(e) => {
        if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains("explorer-spacer")) return;
        e.preventDefault();
        explorer.select([]);
        explorer.focused.value = undefined;
        void showContextMenu(itemMenu(undefined));
      }}
      onDragOver={(e) => onDragOver(e, undefined)}
      onDragLeave={(e) => {
        if (!list.current?.contains(e.relatedTarget as Node)) setDropTarget(undefined);
      }}
      onDrop={(e) => onDrop(e, undefined)}
    >
      <div class="explorer-spacer" style={{ height: `${display.length * ROW_HEIGHT}px` }}>
        {drawnRows(display, first, last, display.findIndex((row) => "item" in row && row.item === focused)).map(([at, row]) => {
          const top = at * ROW_HEIGHT;
          if ("create" in row) {
            const parent = row.create.parent;
            return (
              <div key="new-entry" class="explorer-row-slot" style={{ top: `${top}px` }}>
                <InlineInput
                  initial=""
                  siblings={(parent.children ?? []).map((c) => ({ name: c.name, isDirectory: c.isDirectory }))}
                  isDirectory={row.create.isDirectory}
                  depth={parent === model.root ? 0 : parent.depth + 1}
                  onCommit={(value) => {
                    if (value === undefined) explorer.cancelEdit();
                    else void explorer.commitNew(parent, row.create.isDirectory, value);
                  }}
                />
              </div>
            );
          }
          const item = row.item;
          if (edit?.kind === "rename" && edit.item === item) {
            return (
              <div key={item.path} class="explorer-row-slot" style={{ top: `${top}px` }}>
                <InlineInput
                  initial={item.name}
                  current={item.name}
                  siblings={(item.parent?.children ?? []).map((c) => ({ name: c.name, isDirectory: c.isDirectory }))}
                  isDirectory={item.isDirectory}
                  depth={item.depth}
                  onCommit={(value) => {
                    if (value === undefined) explorer.cancelEdit();
                    else void explorer.commitRename(item, value);
                  }}
                />
              </div>
            );
          }
          const selected = selection.includes(item);
          const siblings = item.parent?.children ?? [item];
          const decoration = fileDecoration(item.path, item.isDirectory);
          const colors = decoration?.color && settingValue("explorer.decorations.colors", true);
          const badges = settingValue("explorer.decorations.badges", true);
          const inDropTarget = dropTarget !== undefined && (model.multiRoot || dropTarget !== model.root.path) && (item.path === dropTarget || dirname(item.path) === dropTarget);
          return (
            <div
              key={item.path}
              id={idOf(item)}
              class={`explorer-row${selected ? " selected" : ""}${item === focused ? " focused" : ""}${cut?.has(item.path) ? " cut" : ""}${inDropTarget ? " drop-target" : ""}`}
              style={{ top: `${top}px`, paddingLeft: `${item.depth * INDENT + 8}px` }}
              role="treeitem"
              aria-level={item.depth + 1}
              {...placeOf(siblings.indexOf(item), siblings)}
              aria-label={[item.name, item.symlink && t("Symbolic link"), decoration?.tooltip, cut?.has(item.path) && t("Cut")].filter(Boolean).join(", ")}
              aria-expanded={item.isDirectory ? item.expanded : undefined}
              aria-selected={selected}
              title={decoration?.tooltip ? `${shown(item.path)} • ${decoration.tooltip}` : shown(item.path)}
              draggable={settingValue("explorer.enableDragAndDrop", true)}
              onClick={(e) => onClick(e, item)}
              onDblClick={() => openItem(item, { preview: false })}
              onMouseDown={(e) => {
                // Middle click: open in a new tab, kept.
                if (e.button === 1) {
                  e.preventDefault();
                  openItem(item, { preview: false, preserveFocus: true });
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!selection.includes(item)) focusRow(item);
                else explorer.focused.value = item;
                void showContextMenu(itemMenu(item));
              }}
              onDragStart={(e) => {
                const items = selection.includes(item) ? selection : [item];
                const paths = items.map((i) => i.path);
                e.dataTransfer?.setData(RESOURCES_DRAG_TYPE, JSON.stringify(paths));
                e.dataTransfer?.setData("text/plain", paths.join("\n"));
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove";
              }}
              onDragOver={(e) => onDragOver(e, item)}
              onDrop={(e) => onDrop(e, item)}
            >
              {hasArrowPlace(icons, item.isDirectory) && <span class="explorer-twistie">{item.isDirectory && <Codicon name={item.expanded ? "chevron-down" : "chevron-right"} />}</span>}
              {(icons.folders || !item.isDirectory) && (
                <FileIcon path={item.path} kind={!item.isDirectory ? "file" : model.multiRoot && item.depth === 0 ? "rootFolder" : "folder"} expanded={item.expanded} class="explorer-icon" />
              )}
              <span class={`explorer-label${decoration?.strikethrough ? " deco-strike" : ""}`} style={colors ? { color: decoration!.color } : undefined}>
                {item.name}
              </span>
              {item.symlink && <Codicon name="arrow-small-right" class="explorer-symlink" title={t("Symbolic link")} />}
              {badges && decoration?.letter && (
                <span class="deco-letter" style={colors ? { color: decoration.color } : undefined}>
                  {decoration.letter}
                </span>
              )}
              {badges && decoration?.bubble && <span class="deco-bubble" style={colors ? { color: decoration.color } : undefined} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The view's title actions: shown on hover, as in VS Code. */
export function ExplorerActions() {
  return (
    <>
      <button class="action-button" title={t("New File...")} aria-label={t("New File")} onClick={() => void executeCommand("explorer.newFile")}>
        <Codicon name="new-file" />
      </button>
      <button class="action-button" title={t("New Folder...")} aria-label={t("New Folder")} onClick={() => void executeCommand("explorer.newFolder")}>
        <Codicon name="new-folder" />
      </button>
      <button class="action-button" title={t("Refresh Explorer")} aria-label={t("Refresh Explorer")} onClick={() => void executeCommand("workbench.files.action.refreshFilesExplorer")}>
        <Codicon name="refresh" />
      </button>
      <button class="action-button" title={t("Collapse Folders in Explorer")} aria-label={t("Collapse Folders")} onClick={() => void executeCommand("workbench.files.action.collapseExplorerFolders")}>
        <Codicon name="collapse-all" />
      </button>
    </>
  );
}
