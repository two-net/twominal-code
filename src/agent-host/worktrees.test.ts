import { beforeEach, describe, expect, it, vi } from "vitest";

const git = vi.hoisted(() => ({
  gitRefs: vi.fn(),
  gitStatus: vi.fn(),
  gitAhead: vi.fn(),
  gitStage: vi.fn(),
  gitCommit: vi.fn(),
  gitMerge: vi.fn(),
  gitWorktreeAdd: vi.fn(),
  gitWorktreeRemove: vi.fn(),
  stat: vi.fn(),
}));
vi.mock("../platform/ipc", () => git);

import { addWorktree, mergeBack, nameProblem, unmergedIn, worktreeNames, worktreePath } from "./worktrees";

const worktree = { path: "/code/app.worktrees/one", branch: "one", repository: "/code/app" };
const status = (commit: string, ...files: string[]) => ({ head: { commit }, files: files.map((path) => ({ path })), ignored: [] });

beforeEach(() => {
  for (const mock of Object.values(git)) mock.mockReset();
  git.stat.mockResolvedValue({});
});

describe("worktrees (AP-7)", () => {
  it("are beside the repository, with names that Git and the disk take", async () => {
    expect(worktreePath("/code/app", "fix/a:b")).toBe("/code/app.worktrees/fix-a-b");
    expect(worktreePath("C:\\code\\app", "x")).toBe("C:\\code\\app.worktrees\\x");
    const taken = new Set(["main"]);
    expect(nameProblem("agent-1", taken)).toBeUndefined();
    expect(nameProblem("fix/näme", taken)).toBeUndefined();
    for (const name of ["", " ", "main", "a b", "-x", "a..b", "a.lock", "/a", "a/", "a//b", "a~1", ".a", "a/.b", "..", "a@{1}", "a\\b"]) expect(nameProblem(name, taken), name).toBeTruthy();

    git.gitRefs.mockResolvedValue([{ name: "agent-1", kind: "head" }, { name: "agent-3", kind: "tag" }]);
    // A folder that was left behind.
    git.stat.mockImplementation(async (path: string) => (path.endsWith("agent-2") ? {} : Promise.reject(new Error("ENOENT"))));
    expect(await worktreeNames("git", "/code/app")).toEqual({ free: "agent-3", taken: new Set(["agent-1"]) });
    expect(await addWorktree("git", "/code/app", "one")).toEqual(worktree);
    expect(git.gitWorktreeAdd).toHaveBeenCalledWith("git", "/code/app", "/code/app.worktrees/one", "one");
  });

  it("know what would be lost", async () => {
    git.gitStatus.mockResolvedValue(status("c2", "a", "b"));
    git.gitAhead.mockResolvedValue(3);
    expect(await unmergedIn("git", worktree)).toEqual({ files: 2, commits: 3 });
    // Squashed into the working copy, its commits are still its own.
    expect(await unmergedIn("git", { ...worktree, merged: "c2" })).toEqual({ files: 2, commits: 0 });
    expect(await unmergedIn("git", { ...worktree, merged: "c1" })).toEqual({ files: 2, commits: 3 });
    git.stat.mockRejectedValue(new Error("ENOENT"));
    expect(await unmergedIn("git", worktree)).toEqual({ files: 0, commits: 0 });
  });

  it("commit what is open before they are merged", async () => {
    git.gitStatus.mockResolvedValueOnce(status("c1", "a")).mockResolvedValue(status("c2"));
    git.gitMerge.mockResolvedValue([]);
    expect(await mergeBack("git", worktree, "Fix it", true)).toEqual({ conflicts: [], merged: "c2" });
    expect(git.gitStage).toHaveBeenCalledWith("git", worktree.path, ["."]);
    expect(git.gitCommit).toHaveBeenCalledWith("git", worktree.path, "Fix it", false, false);
    expect(git.gitMerge).toHaveBeenCalledWith("git", worktree.repository, "one", true);
    await mergeBack("git", worktree, "Fix it", false);
    expect(git.gitCommit).toHaveBeenCalledOnce();
  });
});
