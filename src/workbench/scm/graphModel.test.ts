// The lanes of the Graph view (SRS WB-9), with cases of VS Code's own tests
// (scmHistory.test.ts), and what the view reads of a repository.

import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import type { GitGraphCommit, GitHead } from "../../platform/ipc";
import { readGraph, type GraphSource } from "./graphData";
import { graphShapes, historyItemViews, INCOMING_ID, LANE_COLORS, OUTGOING_ID, REF_COLOR, REMOTE_REF_COLOR, type HistoryItem, type HistoryItemView } from "./graphModel";

const item = (id: string, parentIds: string[], refs: string[] = []): HistoryItem => ({ id, parentIds, subject: id, message: id, references: refs.map((ref) => ({ id: ref, name: ref, icon: "git-branch" })) });
const lanes = (view: HistoryItemView, side: "input" | "output") => view[side].map(({ id, color }) => `${id}:${color}`);

describe("the lanes of the graph (WB-9)", () => {
  it("draws one lane for one line of commits", () => {
    const views = historyItemViews([item("a", ["b"]), item("b", ["c"]), item("c", [])]);
    expect(views.map((v) => [lanes(v, "input"), lanes(v, "output")])).toEqual([
      [[], [`b:${LANE_COLORS[0]}`]],
      [[`b:${LANE_COLORS[0]}`], [`c:${LANE_COLORS[0]}`]],
      [[`c:${LANE_COLORS[0]}`], []],
    ]);
  });

  /**
   *   * a(b)
   *   *   b(c,d)
   *   |\
   *   | * d(c)
   *   |/
   *   * c(e)
   */
  it("gives a merged branch a lane of the next colour, which ends where it began", () => {
    const views = historyItemViews([item("a", ["b"]), item("b", ["c", "d"]), item("d", ["c"]), item("c", ["e"])]);
    expect(lanes(views[1]!, "output")).toEqual([`c:${LANE_COLORS[0]}`, `d:${LANE_COLORS[1]}`]);
    expect(lanes(views[2]!, "output")).toEqual([`c:${LANE_COLORS[0]}`, `c:${LANE_COLORS[1]}`]);
    expect(lanes(views[3]!, "input")).toEqual([`c:${LANE_COLORS[0]}`, `c:${LANE_COLORS[1]}`]);
    expect(lanes(views[3]!, "output")).toEqual([`e:${LANE_COLORS[0]}`]);
    // The merge has a node of its own, and the lane that ends bends into the circle.
    expect(graphShapes(views[1]!).circles).toHaveLength(3);
    expect(graphShapes(views[3]!).paths.some((p) => p.d.includes(" A "))).toBe(true);
    expect(graphShapes(views[1]!).width).toBe(11 * 3);
  });

  /**
   *   * a(b) [origin/main]
   *   * b(e)
   *   | * c(d) [main]
   *   | * d(e)
   *   |/
   *   * e(f)
   */
  it("shows what is not pushed and not pulled yet, in the colours of the branch and its upstream", () => {
    const views = historyItemViews([item("a", ["b"], ["origin/main"]), item("b", ["e"]), item("c", ["d"], ["main"]), item("d", ["e"]), item("e", ["f"]), item("f", ["g"])], {
      colors: new Map([
        ["origin/main", REMOTE_REF_COLOR],
        ["main", REF_COLOR],
      ]),
      head: { id: "main", name: "main", revision: "c" },
      remote: { id: "origin/main", name: "origin/main", revision: "a" },
      mergeBase: "e",
      incoming: true,
      outgoing: true,
    });
    expect(views.map((v) => v.kind)).toEqual(["node", "node", "outgoing-changes", "HEAD", "node", "incoming-changes", "node", "node"]);
    expect(views[2]!.item.id).toBe(OUTGOING_ID);
    expect(lanes(views[2]!, "output")).toEqual([`e:${REMOTE_REF_COLOR}`, `c:${REF_COLOR}`]);
    expect(lanes(views[3]!, "output")).toEqual([`e:${REMOTE_REF_COLOR}`, `d:${REF_COLOR}`]);
    expect(lanes(views[4]!, "input")).toEqual([`${INCOMING_ID}:${REMOTE_REF_COLOR}`, `d:${REF_COLOR}`]);
    expect(lanes(views[5]!, "output")).toEqual([`e:${REMOTE_REF_COLOR}`, `e:${REF_COLOR}`]);
    // A dashed node, and a ring with the background in its middle for HEAD.
    expect(graphShapes(views[2]!).circles.map((c) => (c.dashed ? "dashed" : c.hole ? "hole" : "fill"))).toEqual(["hole", "dashed"]);
    expect(graphShapes(views[3]!).circles.map((c) => (c.hole ? "hole" : c.ring ? "ring" : "fill"))).toEqual(["ring", "hole"]);
  });

  /**
   *   * a(b) [main]
   *   * b(e)
   *   | * c(d) [origin/main]
   *   | * d(e)
   *   |/
   *   * e(f)
   */
  it("goes on with the branch's lane past what comes in", () => {
    const views = historyItemViews([item("a", ["b"], ["main"]), item("b", ["e"]), item("c", ["d"], ["origin/main"]), item("d", ["e"]), item("e", ["f"]), item("f", ["g"])], {
      colors: new Map([
        ["origin/main", REMOTE_REF_COLOR],
        ["main", REF_COLOR],
      ]),
      head: { id: "main", name: "main", revision: "a" },
      remote: { id: "origin/main", name: "origin/main", revision: "c" },
      mergeBase: "e",
      incoming: true,
      outgoing: true,
    });
    expect(views.map((v) => v.kind)).toEqual(["outgoing-changes", "HEAD", "node", "node", "node", "incoming-changes", "node", "node"]);
    expect(views.map((v) => [lanes(v, "input"), lanes(v, "output")])).toEqual([
      [[], [`a:${REF_COLOR}`]],
      [[`a:${REF_COLOR}`], [`b:${REF_COLOR}`]],
      [[`b:${REF_COLOR}`], [`e:${REF_COLOR}`]],
      [[`e:${REF_COLOR}`], [`e:${REF_COLOR}`, `d:${REMOTE_REF_COLOR}`]],
      [
        [`e:${REF_COLOR}`, `d:${REMOTE_REF_COLOR}`],
        [`e:${REF_COLOR}`, `${INCOMING_ID}:${REMOTE_REF_COLOR}`],
      ],
      [
        [`e:${REF_COLOR}`, `${INCOMING_ID}:${REMOTE_REF_COLOR}`],
        [`e:${REF_COLOR}`, `e:${REMOTE_REF_COLOR}`],
      ],
      [[`e:${REF_COLOR}`, `e:${REMOTE_REF_COLOR}`], [`f:${REF_COLOR}`]],
      [[`f:${REF_COLOR}`], [`g:${REF_COLOR}`]],
    ]);
    // The lane of the branch goes straight down beside the commit that comes in.
    expect(graphShapes(views[3]!).paths.map((p) => p.d)).toContain("M 11 0 V 22");
  });

  it("leaves the changes out when there is nothing to push or pull", () => {
    const views = historyItemViews([item("a", ["b"], ["main", "origin/main"]), item("b", [])], {
      head: { id: "main", name: "main", revision: "a" },
      remote: { id: "origin/main", name: "origin/main", revision: "a" },
      mergeBase: "a",
      incoming: true,
      outgoing: true,
    });
    expect(views.map((v) => v.kind)).toEqual(["HEAD", "node"]);
  });
});

describe("what the graph reads", () => {
  const head: GitHead = { branch: "main", commit: "c3", upstream: "origin/main", ahead: 1, behind: 0 };
  const commit = (hash: string, parents: string[], refs: string[] = []): GitGraphCommit => ({ hash, parents, author: "Two", email: "two@x", authored: 0, refs, message: `${hash} subject\n\nbody` });
  const asked: unknown[] = [];
  const repository: GraphSource = {
    head: signal(head),
    graph: async (revisions, options) => {
      asked.push(revisions, options);
      return [commit("c3", ["c2"], ["refs/heads/main"]), commit("c2", ["c1"], ["refs/remotes/origin/main", "refs/tags/v1"]), commit("c1", [])];
    },
    mergeBase: async () => "c2",
  };

  it("follows the branch and its upstream, and colours their refs", async () => {
    const { views, more } = await readGraph(repository, "auto", 2, { incoming: true, outgoing: true });
    expect(asked).toEqual([["refs/heads/main", "refs/remotes/origin/main"], { all: false, limit: 3, skip: 0 }]);
    expect(more).toBe(true);
    expect(views.map((v) => [v.kind, v.item.subject])).toEqual([
      ["outgoing-changes", "Outgoing Changes"],
      ["HEAD", "c3 subject"],
      ["node", "c2 subject"],
    ]);
    expect(views[1]!.item.references).toEqual([{ id: "refs/heads/main", name: "main", icon: "target", color: REF_COLOR }]);
    // The tag is not followed, so it has no colour, and no badge.
    expect(views[2]!.item.references.map((r) => [r.name, r.icon, r.color])).toEqual([
      ["origin/main", "cloud", REMOTE_REF_COLOR],
      ["v1", "tag", undefined],
    ]);
    expect(views[2]!.output.map((lane) => lane.color)).toEqual([REMOTE_REF_COLOR]);
  });

  it("reads all branches, or one", async () => {
    asked.length = 0;
    const all = await readGraph(repository, "all", 50, { incoming: true, outgoing: true });
    expect(asked[1]).toEqual({ all: true, limit: 51, skip: 0 });
    expect(all.views.find((v) => v.item.id === "c2")!.item.references.every((r) => r.color)).toBe(true);
    asked.length = 0;
    await readGraph(repository, "refs/tags/v1", 50, { incoming: true, outgoing: true });
    expect(asked[0]).toEqual(["refs/tags/v1"]);
  });
});
