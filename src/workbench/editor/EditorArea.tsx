// The editor area: the grid of editor groups, with sashes between them.

import { useRef } from "preact/hooks";
import { Sash } from "../layout/Sash";
import { useSplitMotion } from "../ui/motion";
import { EditorGroupView } from "./EditorGroupView";
import { editors, type EditorGroup } from "./editors";
import type { Branch, GridNode } from "./grid";

const MIN_GROUP_SIZE = { row: 120, column: 70 };

function BranchView({ branch }: { branch: Branch<EditorGroup> }) {
  const element = useRef<HTMLDivElement>(null);
  const start = useRef<number[]>([]);
  const horizontal = branch.orientation === "row";
  return (
    <div class={`editor-grid-branch ${branch.orientation}`} ref={element}>
      {branch.children.map((child, index) => [
        index > 0 && (
          <Sash
            key={`sash-${index}`}
            orientation={horizontal ? "vertical" : "horizontal"}
            onDragStart={() => (start.current = branch.children.map((c) => c.size))}
            onDrag={(delta) => {
              const total = horizontal ? element.current!.clientWidth : element.current!.clientHeight;
              if (total <= 0) return;
              const sizes = [...start.current];
              const min = MIN_GROUP_SIZE[branch.orientation] / total;
              const pair = sizes[index - 1] + sizes[index];
              const before = Math.max(min, Math.min(pair - min, sizes[index - 1] + delta / total));
              sizes[index - 1] = before;
              sizes[index] = pair - before;
              editors.resizeBranch(currentBranch(branch), sizes);
            }}
            onReset={() => editors.resizeBranch(currentBranch(branch), branch.children.map(() => 1))}
          />
        ),
        <div key={keyOf(child.node)} class="editor-grid-cell" style={{ flex: `${child.size} 1 0` }}>
          <NodeView node={child.node} />
        </div>,
      ])}
    </div>
  );
}

/** The branch object currently in the tree that holds the same groups. */
function currentBranch(branch: Branch<EditorGroup>): Branch<EditorGroup> {
  const first = firstGroup(branch);
  const find = (node: GridNode<EditorGroup>): Branch<EditorGroup> | undefined => {
    if (node.type === "leaf") return undefined;
    if (node.orientation === branch.orientation && node.children.length === branch.children.length && firstGroup(node) === first) return node;
    for (const child of node.children) {
      const found = find(child.node);
      if (found) return found;
    }
    return undefined;
  };
  return find(editors.root.value) ?? branch;
}

function firstGroup(node: GridNode<EditorGroup>): EditorGroup {
  return node.type === "leaf" ? node.group : firstGroup(node.children[0].node);
}

function keyOf(node: GridNode<EditorGroup>): string {
  return node.type === "leaf" ? `g${node.group.id}` : `b${firstGroup(node).id}-${node.orientation}`;
}

function NodeView({ node }: { node: GridNode<EditorGroup> }) {
  return node.type === "leaf" ? <EditorGroupView key={node.group.id} group={node.group} /> : <BranchView branch={node} />;
}

/** How the grid is split, whatever the sizes: dragging a sash does not change it. */
function shapeOf(node: GridNode<EditorGroup>): string {
  return node.type === "leaf" ? `${node.group.id}` : `${node.orientation}(${node.children.map((c) => shapeOf(c.node)).join()})`;
}

export function EditorArea() {
  const grid = useRef<HTMLDivElement>(null);
  const root = editors.root.value;
  useSplitMotion(grid, shapeOf(root), "data-group", "var(--wb-editor-bg)");
  return (
    <div class="editor-grid" ref={grid}>
      <BranchView branch={root.type === "leaf" ? alone(root) : root} />
    </div>
  );
}

/**
 * One group is drawn like a branch that has only it. So it stays where it is
 * when a second one comes or goes, and its editor is not made anew: whoever
 * holds that, such as an extension, can go on using it.
 */
const alone = (node: GridNode<EditorGroup>): Branch<EditorGroup> => ({ type: "branch", orientation: "row", children: [{ node, size: 1 }] });
