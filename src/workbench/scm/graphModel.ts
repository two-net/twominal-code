// The lanes of the Graph view, as VS Code draws them (MIT, Microsoft
// Corporation: src/vs/workbench/contrib/scm/browser/scmHistory.ts): each
// commit takes the lanes of the one above it, ends its own and starts its
// parents'. A lane has the colour of the branch it leads to, or the next of
// five. The changes that are not pushed or pulled yet have a node of their own.

import { t } from "../../base/l10n";

/** The colours, as theme variables. */
export const REF_COLOR = "var(--wb-graph-ref)";
export const REMOTE_REF_COLOR = "var(--wb-graph-remote)";
export const LANE_COLORS = [1, 2, 3, 4, 5].map((n) => `var(--wb-graph-${n})`);
/** What is written on one of them: a colour that reads on it (workbenchColors.ts), or else the side bar's background. */
export const textOn = (color: string): string => (/^var\(--wb-graph-[\w-]+\)$/.test(color) ? color.replace(/\)$/, "-fg)") : "var(--wb-sidebar-bg)");

export const LANE_HEIGHT = 22;
export const LANE_WIDTH = 11;
const CURVE_RADIUS = 5;
const CIRCLE_RADIUS = 4;

export const OUTGOING_ID = "scm-graph-outgoing-changes";
export const INCOMING_ID = "scm-graph-incoming-changes";

export interface HistoryRef {
  /** Its full name: "refs/heads/main". */
  id: string;
  /** "main", "origin/main", "v1". */
  name: string;
  icon: string;
  /** Set for the branches that the graph follows. */
  color?: string;
}

export interface HistoryItem {
  id: string;
  parentIds: readonly string[];
  subject: string;
  message: string;
  author?: string;
  email?: string;
  /** Milliseconds since 1970. */
  timestamp?: number;
  references: readonly HistoryRef[];
}

export interface Lane {
  /** The commit it leads to. */
  id: string;
  color: string;
}

export type ItemKind = "HEAD" | "node" | "incoming-changes" | "outgoing-changes";

export interface HistoryItemView {
  item: HistoryItem;
  kind: ItemKind;
  /** The lanes that come in at the top, and go on at the bottom. */
  input: readonly Lane[];
  output: readonly Lane[];
}

const rotate = (index: number, length: number) => ((index % length) + length) % length;

/** The colour of the first ref at the commit that has one. */
function labelColor(item: HistoryItem, colors: ReadonlyMap<string, string | undefined>): string | undefined {
  if (item.id === INCOMING_ID) return REMOTE_REF_COLOR;
  if (item.id === OUTGOING_ID) return REF_COLOR;
  for (const ref of item.references) {
    const color = colors.get(ref.id);
    if (color !== undefined) return color;
  }
  return undefined;
}

/** Where its circle is: its own lane, or a new one on the right. */
export function circleIndex(view: Pick<HistoryItemView, "item" | "input">): number {
  const index = view.input.findIndex((lane) => lane.id === view.item.id);
  return index !== -1 ? index : view.input.length;
}

function circleColor(view: HistoryItemView, index: number): string {
  return index < view.output.length ? view.output[index]!.color : index < view.input.length ? view.input[index]!.color : REF_COLOR;
}

export interface GraphOptions {
  /** The colour of each ref the graph follows. */
  colors?: ReadonlyMap<string, string | undefined>;
  /** The commit that is checked out, and that of its upstream. */
  head?: { id: string; revision: string; name: string };
  remote?: { id: string; revision: string; name: string };
  /** Where the two went apart. */
  mergeBase?: string;
  incoming?: boolean;
  outgoing?: boolean;
}

/** Orders refs as VS Code does: the branch, its upstream, then the coloured ones. */
function refOrder(ref: HistoryRef, options: GraphOptions): number {
  if (ref.id === options.head?.id) return 1;
  if (ref.id === options.remote?.id) return 2;
  return ref.color !== undefined ? 4 : 99;
}

/** Each commit with its lanes, from the newest. */
export function historyItemViews(items: readonly HistoryItem[], options: GraphOptions = {}): HistoryItemView[] {
  const colors = options.colors ?? new Map<string, string | undefined>();
  let colorIndex = -1;
  const views: HistoryItemView[] = [];
  for (const item of items) {
    const kind: ItemKind = item.id === options.head?.revision ? "HEAD" : "node";
    const input = (views.at(-1)?.output ?? []).map((lane) => ({ ...lane }));
    const output: Lane[] = [];
    let firstParentAdded = false;
    // Its first parent goes on in its own lane.
    if (item.parentIds.length > 0) {
      for (const lane of input) {
        if (lane.id === item.id) {
          if (!firstParentAdded) {
            output.push({ id: item.parentIds[0]!, color: labelColor(item, colors) ?? lane.color });
            firstParentAdded = true;
          }
          continue;
        }
        output.push({ ...lane });
      }
    }
    // The other parents get new lanes.
    for (let i = firstParentAdded ? 1 : 0; i < item.parentIds.length; i++) {
      let color: string | undefined;
      if (i === 0) color = labelColor(item, colors);
      else {
        const parent = items.find((other) => other.id === item.parentIds[i]);
        color = parent ? labelColor(parent, colors) : undefined;
      }
      if (!color) {
        colorIndex = rotate(colorIndex + 1, LANE_COLORS.length);
        color = LANE_COLORS[colorIndex]!;
      }
      output.push({ id: item.parentIds[i]!, color });
    }
    // A ref without a colour of its own takes its commit's.
    const references = item.references.map((ref) => {
      let color = colors.get(ref.id);
      if (colors.has(ref.id) && color === undefined) {
        const index = circleIndex({ item, input });
        color = index < output.length ? output[index]!.color : index < input.length ? input[index]!.color : REF_COLOR;
      }
      return { ...ref, color };
    });
    references.sort((a, b) => refOrder(a, options) - refOrder(b, options));
    views.push({ item: { ...item, references }, kind, input, output });
  }
  addIncomingOutgoing(views, options);
  return views;
}

function addIncomingOutgoing(views: HistoryItemView[], { head, remote, mergeBase, incoming, outgoing }: GraphOptions): void {
  if (head?.revision === remote?.revision || !mergeBase) return;
  if (incoming && remote && remote.revision !== mergeBase) {
    // The merge base may not be loaded yet.
    const before = views.findLastIndex((view) => view.output.some((lane) => lane.id === mergeBase));
    const after = views.findIndex((view) => view.item.id === mergeBase);
    // Already merged: nothing is coming in.
    const merged = before !== -1 && views[before]!.item.parentIds.length === 2 && views[before]!.item.parentIds.includes(mergeBase);
    if (before !== -1 && after !== -1 && !merged) {
      const toIncoming = (lane: Lane): Lane => (lane.id === mergeBase && lane.color === REMOTE_REF_COLOR ? { ...lane, id: INCOMING_ID } : lane);
      views[before] = { ...views[before]!, input: views[before]!.input.map(toIncoming), output: views[before]!.output.map(toIncoming) };
      views.splice(after, 0, {
        item: { id: INCOMING_ID, parentIds: [mergeBase], author: remote.name, subject: t("Incoming Changes"), message: "", references: [] },
        kind: "incoming-changes",
        input: views[before]!.output.map((lane) => ({ ...lane })),
        output: views[after]!.input.map((lane) => ({ ...lane })),
      });
    }
  }
  if (outgoing && head?.revision && head.revision !== mergeBase) {
    const index = views.findIndex((view) => view.kind === "HEAD" && view.item.id === head.revision);
    if (index !== -1) {
      const input = views[index]!.input.slice(0);
      views.splice(index, 0, {
        item: { id: OUTGOING_ID, parentIds: [head.revision], author: head.name, subject: t("Outgoing Changes"), message: "", references: [] },
        kind: "outgoing-changes",
        input,
        output: [...input, { id: head.revision, color: REF_COLOR }],
      });
      // The commit that is checked out now comes from it.
      views[index + 1] = { ...views[index + 1]!, input: [...views[index + 1]!.input, { id: head.revision, color: REF_COLOR }] };
    }
  }
}

// ---- Drawing ----

export interface GraphPath {
  d: string;
  color: string;
}

/**
 * A circle of a node. VS Code draws around them, and in their middle, the
 * colour of the side bar; here that is a `ring` and a `hole`, so that the
 * view can give them the colour of a row under the mouse too.
 */
export interface GraphCircle {
  cx: number;
  cy: number;
  r: number;
  fill?: string;
  /** A line of the background around it, which keeps it apart from the lanes. */
  ring?: boolean;
  /** The background, as the middle of a ring. */
  hole?: boolean;
  /** A dashed circle of this colour: changes that are not a commit yet. */
  dashed?: string;
}

export interface GraphShapes {
  width: number;
  paths: GraphPath[];
  circles: GraphCircle[];
}

const W = LANE_WIDTH;
const H = LANE_HEIGHT;

function circle(index: number, r: number, look: Omit<GraphCircle, "cx" | "cy" | "r"> = {}): GraphCircle {
  return { cx: W * (index + 1), cy: W, r, ...look };
}

/** What a row of the graph draws. */
export function graphShapes(view: HistoryItemView): GraphShapes {
  const { item, input, output } = view;
  const paths: GraphPath[] = [];
  const at = circleIndex(view);
  const color = circleColor(view, at);
  let outputIndex = 0;
  for (let index = 0; index < input.length; index++) {
    const lane = input[index]!;
    if (lane.id === item.id) {
      // Another lane that ends here: it bends into the circle.
      if (index !== at) paths.push({ color: lane.color, d: `M ${W * (index + 1)} 0 A ${W} ${W} 0 0 1 ${W * index} ${W} H ${W * (at + 1)}` });
      else outputIndex++;
    } else if (outputIndex < output.length && lane.id === output[outputIndex]!.id) {
      if (index === outputIndex) paths.push({ color: lane.color, d: `M ${W * (index + 1)} 0 V ${H}` });
      else {
        // It moves left, into the lane of one that ended.
        paths.push({
          color: lane.color,
          d: [
            `M ${W * (index + 1)} 0`,
            `V 6`,
            `A ${CURVE_RADIUS} ${CURVE_RADIUS} 0 0 1 ${W * (index + 1) - CURVE_RADIUS} ${H / 2}`,
            `H ${W * (outputIndex + 1) + CURVE_RADIUS}`,
            `A ${CURVE_RADIUS} ${CURVE_RADIUS} 0 0 0 ${W * (outputIndex + 1)} ${H / 2 + CURVE_RADIUS}`,
            `V ${H}`,
          ].join(" "),
        });
      }
      outputIndex++;
    }
  }
  // The other parents of a merge.
  for (let i = 1; i < item.parentIds.length; i++) {
    const parent = output.findLastIndex((lane) => lane.id === item.parentIds[i]);
    if (parent === -1) continue;
    paths.push({ color: output[parent]!.color, d: `M ${W * parent} ${H / 2} A ${W} ${W} 0 0 1 ${W * (parent + 1)} ${H} M ${W * parent} ${H / 2} H ${W * (at + 1)}` });
  }
  const inputIndex = input.findIndex((lane) => lane.id === item.id);
  if (inputIndex !== -1) paths.push({ color: input[inputIndex]!.color, d: `M ${W * (at + 1)} 0 V ${H / 2}` });
  if (item.parentIds.length > 0) paths.push({ color, d: `M ${W * (at + 1)} ${H / 2} V ${H}` });

  // The sizes are those of VS Code's circles, less their strokes of the background.
  const circles: GraphCircle[] = [];
  if (view.kind === "HEAD") {
    circles.push(circle(at, CIRCLE_RADIUS + 3, { fill: color, ring: true }));
    circles.push(circle(at, CIRCLE_RADIUS, { hole: true }));
  } else if (view.kind === "incoming-changes" || view.kind === "outgoing-changes") {
    circles.push(circle(at, CIRCLE_RADIUS + 3, { hole: true }));
    circles.push(circle(at, CIRCLE_RADIUS + 1, { dashed: color }));
  } else if (item.parentIds.length > 1) {
    circles.push(circle(at, CIRCLE_RADIUS + 2, { fill: color, ring: true }));
    circles.push(circle(at, CIRCLE_RADIUS, { hole: true }));
    circles.push(circle(at, CIRCLE_RADIUS - 2, { fill: color }));
  } else {
    circles.push(circle(at, CIRCLE_RADIUS + 1, { fill: color, ring: true }));
  }
  return { width: W * (Math.max(input.length, output.length, 1) + 1), paths, circles };
}
