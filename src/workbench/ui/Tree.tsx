// Draws a tree (treeModel.ts): only the rows that are on the screen, with
// the keys and the mouse as in VS Code's trees.

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { isMac } from "../../base/os";
import { hideHover, hover, type HoverText } from "./hover";
import { Codicon } from "./labels";
import { drawnRows, placeOf, rowId } from "./rowKeys";
import type { RowKind } from "./rowKind";
import type { TreeModel, TreeNode } from "./treeModel";

const ROW_HEIGHT = 22;
const INDENT = 8;
const OVERSCAN = 8;
/** Letters that follow each other this fast are one word to look for. */
const TYPING = 800;

/** How an item looks. */
export interface TreeRow {
  label: ComponentChildren;
  /** The label as text: for finding it by typing, and for those who hear the tree. */
  text: string;
  icon?: ComponentChildren;
  /** What the icon or the colour says, in words. */
  state?: string;
  description?: ComponentChildren;
  /** At the end of the row: buttons, letters. */
  end?: ComponentChildren;
  hover?: () => HoverText | undefined | Promise<HoverText | undefined>;
  checkbox?: { checked: boolean; title?: string; label?: string };
  color?: string;
  class?: string;
  role?: string;
  /** What is said instead of the label. */
  aria?: string;
}

export interface TreeProps<T> {
  model: TreeModel<T>;
  /** For commands about the focused item. */
  kind?: RowKind<T>;
  label: string;
  row(node: TreeNode<T>): TreeRow;
  /** A click or Enter. `keep`: the focus stays in the tree. */
  onOpen?(node: TreeNode<T>, keep: boolean): void;
  /** Whether a click anywhere on an item opens and folds it, or only one on its arrow. */
  foldsOnClick?(node: TreeNode<T>): boolean;
  onCheck?(node: TreeNode<T>, checked: boolean): void;
  onMenu?(node: TreeNode<T> | undefined): void;
  many?: boolean;
  onDragStart?(e: DragEvent, nodes: readonly TreeNode<T>[]): void;
  onDragEnd?(): void;
  /** Whether what is dragged can be dropped here. */
  canDrop?(e: DragEvent, node: TreeNode<T> | undefined): boolean;
  onDrop?(e: DragEvent, node: TreeNode<T> | undefined): void;
}

export function Tree<T>({ model, kind, label, row, onOpen, foldsOnClick = () => true, onCheck, onMenu, many = false, onDragStart, onDragEnd, canDrop, onDrop }: TreeProps<T>) {
  const rows = model.rows();
  const selection = model.selection.value;
  const focused = model.focused.value;
  const list = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  /** An item's id, or "" for the tree itself. */
  const [target, setTarget] = useState<string>();
  const typed = useRef({ text: "", at: 0 });

  useEffect(() => {
    const element = list.current!;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    model.viewport = {
      focus: () => element.focus(),
      show: (node) => {
        const index = model.rows().indexOf(node);
        if (index < 0) return;
        const top = index * ROW_HEIGHT;
        if (top < element.scrollTop) element.scrollTop = top;
        else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
      },
    };
    return () => {
      observer.disconnect();
      model.viewport = undefined;
      hideHover();
    };
  }, [model]);

  const open = (node: TreeNode<T>, keep: boolean) => {
    if (node.state !== "leaf" && foldsOnClick(node)) void model.toggle(node);
    onOpen?.(node, keep);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    // As they are now: keys can come faster than the tree is drawn.
    const rows = model.rows();
    const focused = model.focused.peek();
    const index = focused ? rows.indexOf(focused) : -1;
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    const go = (to: number) => model.focus(rows[Math.max(0, Math.min(rows.length - 1, to))], many && e.shiftKey ? "range" : "only");
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    if (many && e.key === "a" && mod) {
      model.focus(rows[0]);
      model.focus(rows.at(-1), "range");
    } else if (many && e.key === "Enter" && mod && e.shiftKey) model.focus(focused, "toggle");
    else if (e.altKey && !mod && (e.key === "ArrowDown" || e.key === "ArrowUp")) model.focus(rows[Math.max(0, Math.min(rows.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))], "keep");
    else if (!plain) return;
    else if (e.key === "ArrowDown") go(index + 1);
    else if (e.key === "ArrowUp") go(index - 1);
    else if (e.key === "PageDown") go(index + page);
    else if (e.key === "PageUp") go(index < 0 ? 0 : index - page);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(rows.length - 1);
    else if (e.key === "ArrowRight") {
      if (!focused || focused.state === "leaf") return;
      if (!focused.expanded) void model.expand(focused);
      else if (focused.children?.length) model.focus(focused.children[0]);
    } else if (e.key === "ArrowLeft") {
      if (focused?.expanded) model.collapse(focused);
      else if (focused?.parent) model.focus(focused.parent);
    } else if (e.key === "Enter") {
      if (focused && !model.selection.peek().includes(focused)) model.focus(focused);
      if (focused) open(focused, false);
    } else if (e.key === " ") {
      const box = focused && row(focused).checkbox;
      if (box) onCheck?.(focused, !box.checked);
      else if (focused) open(focused, true);
    } else if (e.key === "Escape") model.focus(focused);
    else if (e.key.length === 1) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < TYPING ? typed.current.text : "") + e.key.toLowerCase(), at: now };
      const { text } = typed.current;
      const from = Math.max(0, text.length > 1 ? index : index + 1);
      model.focus([...rows.slice(from), ...rows.slice(0, from)].find((node) => row(node).text.toLowerCase().startsWith(text)));
    } else return;
    e.preventDefault();
  };

  const onDragOver = (e: DragEvent, node: TreeNode<T> | undefined) => {
    if (!canDrop?.(e, node)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
    setTarget(node?.id ?? "");
  };
  const drop = (e: DragEvent, node: TreeNode<T> | undefined) => {
    setTarget(undefined);
    if (!canDrop?.(e, node)) return;
    e.preventDefault();
    e.stopPropagation();
    onDrop?.(e, node);
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  // Without anything to open in the tree, the labels start further to the left.
  const flat = rows.every((node) => node.state === "leaf" && node.depth === 0);
  const idOf = (node: TreeNode<T> | undefined) => node && rowId(label, node.id);
  return (
    <div
      ref={list}
      class={`tree${target === "" ? " drop-target" : ""}`}
      role="tree"
      tabIndex={0}
      data-autofocus
      aria-label={label}
      aria-multiselectable={many}
      aria-activedescendant={idOf(focused)}
      onScroll={(e) => {
        hideHover();
        setScrollTop((e.target as HTMLElement).scrollTop);
      }}
      onFocus={() => !model.focused.peek() && model.focus(rows[0], "keep")}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu?.(undefined);
      }}
      onDragOver={(e) => onDragOver(e, undefined)}
      onDragLeave={(e) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null) && setTarget(undefined)}
      onDrop={(e) => drop(e, undefined)}
    >
      <div class="tree-rows" style={{ height: `${rows.length * ROW_HEIGHT}px` }}>
        {drawnRows(rows, first, last, focused ? rows.indexOf(focused) : -1).map(([at, node]) => {
          const look = row(node);
          const selected = selection.includes(node);
          const { checkbox } = look;
          const siblings = model.siblings(node);
          return (
            <div
              key={node.id}
              ref={kind?.row(node.value)}
              id={idOf(node)}
              class={`tree-row${selected ? " selected" : ""}${node === focused ? " focused" : ""}${target === node.id ? " drop-target" : ""}${look.class ? ` ${look.class}` : ""}`}
              style={{ top: `${at * ROW_HEIGHT}px`, paddingLeft: `${node.depth * INDENT + 8}px` }}
              role={(look.role ?? "treeitem") as "treeitem"}
              aria-level={node.depth + 1}
              {...placeOf(siblings.indexOf(node), siblings)}
              aria-expanded={node.state === "leaf" ? undefined : node.expanded}
              aria-selected={selected}
              aria-checked={checkbox?.checked}
              // Not with the names of the buttons in it.
              aria-label={look.aria ?? [look.text, look.state, typeof look.description === "string" && look.description].filter(Boolean).join(", ")}
              draggable={!!onDragStart}
              onClick={(e) => {
                list.current?.focus();
                const toggles = isMac() ? e.metaKey : e.ctrlKey;
                if (many && (e.shiftKey || toggles)) return model.focus(node, e.shiftKey ? "range" : "toggle");
                model.focus(node);
                open(node, true);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                hideHover();
                if (!selection.includes(node)) model.focus(node);
                else model.focus(node, "keep");
                onMenu?.(node);
              }}
              onDragStart={(e) => {
                hideHover();
                onDragStart?.(e, selected ? selection : [node]);
              }}
              onDragEnd={() => {
                setTarget(undefined);
                onDragEnd?.();
              }}
              onDragOver={(e) => onDragOver(e, node)}
              onDrop={(e) => drop(e, node)}
              {...(look.hover ? hover(look.hover, { beside: true }) : {})}
            >
              {!flat && (
                <span
                  class="explorer-twistie"
                  onClick={(e) => {
                    if (node.state === "leaf") return;
                    e.stopPropagation();
                    list.current?.focus();
                    model.focus(node, "keep");
                    void model.toggle(node);
                  }}
                >
                  {node.state !== "leaf" && <Codicon name={node.expanded ? "chevron-down" : "chevron-right"} />}
                </span>
              )}
              {checkbox && (
                <input
                  type="checkbox"
                  class="tree-checkbox"
                  tabIndex={-1}
                  checked={checkbox.checked}
                  title={checkbox.title}
                  aria-label={checkbox.label ?? t("Check {0}", look.text)}
                  onClick={(e) => {
                    e.stopPropagation();
                    // It is drawn as the tree says.
                    e.preventDefault();
                    onCheck?.(node, !checkbox.checked);
                  }}
                />
              )}
              {look.icon}
              <span class="tree-label" style={look.color ? { color: look.color } : undefined}>
                {look.label}
                {look.description && <span class="tree-description">{look.description}</span>}
              </span>
              {look.end && (
                <span class="tree-end" onClick={(e) => e.stopPropagation()}>
                  {look.end}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
