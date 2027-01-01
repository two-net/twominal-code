// @vitest-environment happy-dom
// The Source Control view (WB-9), as in VS Code: Sync Changes or Publish
// Branch below the message when there is nothing to commit, the Repositories
// view that switches between repositories, and the Graph.

import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitGraphCommit, GitHead } from "../../platform/ipc";
import css from "../workbench.css?raw";

const git = vi.hoisted(() => ({ graph: [] as GitGraphCommit[] | Promise<GitGraphCommit[]>, mergeBase: null as string | null }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async () => ({ popup: async () => undefined, close: async () => undefined }) } }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string) => (command === "git_graph" ? git.graph : command === "git_merge_base" ? git.mergeBase : command === "git_commit_changes" ? [{ status: "M", path: "src/a.ts" }] : undefined),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => undefined) }));
Object.defineProperty(navigator, "clipboard", { value: undefined });
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
setOS("macos");
const { startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { registerCommand } = await import("../commands");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });
const { Repository } = await import("./repository");
const { scm } = await import("./scmService");
const { resetSelection } = await import("./selection");
const { ScmView } = await import("./ScmView");

const ran: unknown[][] = [];
for (const id of ["git.sync", "git.publish", "git.commit"]) registerCommand({ id, title: id, run: (...args: unknown[]) => void ran.push([id, ...args]) });

function repository(root: string, head: Partial<GitHead>, remotes = ["origin"]) {
  const made = new Repository("git", root);
  made.head.value = { branch: "main", commit: "c3", upstream: "origin/main", ahead: 0, behind: 0, ...head };
  made.remotes.value = remotes.map((name) => ({ name, fetchUrl: null, pushUrl: null }));
  return made;
}

let root: HTMLElement;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const text = (selector: string) => [...root.querySelectorAll(selector)].map((el) => el.textContent?.replace(/\s+/g, " ").trim());

async function show(...repositories: InstanceType<typeof Repository>[]): Promise<void> {
  await act(() => {
    scm.repositories.value = repositories;
    scm.repository.value = repositories[0];
    scm.state.value = "ready";
  });
  await act(() => render(<ScmView />, root));
  await settle();
}

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  ran.length = 0;
  git.graph = [];
  git.mergeBase = null;
  resetSelection();
});
afterEach(() => {
  render(null, root);
  root.remove();
});

describe("the button below the message (WB-9)", () => {
  it("syncs what is ahead and behind, when there is nothing to commit", async () => {
    const one = repository("/work/one", { ahead: 3, behind: 1 });
    await show(one);
    expect(text(".scm-commit")).toEqual(["Sync Changes13"]);
    expect(text(".scm-commit .scm-sync-count")).toEqual(["1", "3"]);
    expect(root.querySelector(".scm-commit")!.getAttribute("title")).toBe("Pull 1 and push 3 commits between origin/main");
    await act(() => root.querySelector<HTMLButtonElement>(".scm-commit")!.click());
    expect(ran).toEqual([["git.sync", "/work/one"]]);
  });

  it("publishes a branch that no remote has, and commits while there are changes", async () => {
    const one = repository("/work/one", { upstream: null });
    await show(one);
    expect(text(".scm-commit")).toEqual(["Publish Branch"]);
    await act(() => {
      one.groups.value = { merge: [], index: [], workingTree: [{ group: "workingTree", type: "MODIFIED", rel: "a.ts" }], untracked: [] };
    });
    expect(text(".scm-commit")).toEqual(["Commit"]);
    expect(root.querySelector<HTMLButtonElement>(".scm-commit")!.disabled).toBe(false);
  });

  it("is a commit that cannot be pressed when all is in sync, also without remotes", async () => {
    await show(repository("/work/one", { upstream: null }, []));
    expect(text(".scm-commit")).toEqual(["Commit"]);
    expect(root.querySelector<HTMLButtonElement>(".scm-commit")!.disabled).toBe(true);
  });
});

describe("the rows of changes (WB-9)", () => {
  it("shorten a name that is wider than the view, which does not scroll sideways for it", () => {
    const name = /\n\.scm-name \{([^}]*)\}/.exec(css)![1];
    expect(name).toContain("flex: 0 1 auto");
    expect(name).toContain("min-width: 0");
    expect(name).toContain("text-overflow: ellipsis");
  });
});

describe("the Repositories view (WB-9)", () => {
  it("is there with more than one, and switches what Changes shows", async () => {
    const [one, two] = [repository("/work/one", {}), repository("/work/two", { branch: "dev", upstream: null })];
    await show(one, two);
    expect(text(".pane-title")).toEqual(["Repositories", "Changes", "Graph"]);
    expect(text(".scm-repository-row .scm-group-title")).toEqual(["one", "two"]);
    // As high as its header and its rows, as in VS Code.
    expect(root.querySelector<HTMLElement>('[data-pane="workbench.scm.repositories"]')!.style.height).toBe("66px");
    // At first, as in VS Code, both.
    expect(text(".scm-repository-header .scm-group-title")).toEqual(["one", "two"]);
    const rows = root.querySelectorAll<HTMLElement>(".scm-repository-row");
    await act(() => rows[1]!.click());
    expect(text(".scm-repository-header .scm-group-title")).toEqual([]);
    expect(root.querySelector(".scm-message")!.getAttribute("placeholder")).toContain("'dev'");
    expect(rows[1]!.getAttribute("aria-selected")).toBe("true");
    expect(scm.repository.value).toBe(two);
    // ⌘ adds one.
    await act(() => {
      rows[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    });
    expect(text(".scm-repository-header .scm-group-title")).toEqual(["one", "two"]);
  });

  it("is not there with one", async () => {
    await show(repository("/work/one", {}));
    expect(text(".pane-title")).toEqual(["Changes", "Graph"]);
  });
});

describe("the Graph view (WB-9)", () => {
  it("shows the commits of the branch and its upstream, with what is not pushed yet", async () => {
    const commit = (hash: string, parents: string[], refs: string[], message: string): GitGraphCommit => ({ hash, parents, author: "Two", email: "two@x", authored: 0, refs, message });
    git.graph = [commit("c3", ["c2"], ["refs/heads/main"], "Third"), commit("c2", ["c1"], ["refs/remotes/origin/main"], "Second"), commit("c1", [], [], "First")];
    git.mergeBase = "c2";
    await show(repository("/work/one", { ahead: 1 }));
    expect(text(".scm-graph-item .scm-graph-subject")).toEqual(["Outgoing Changes", "Third", "Second", "First"]);
    expect(text(".scm-graph-badge")).toEqual(["main", "origin/main"]);
    expect(root.querySelector(".scm-graph-item.current .scm-graph-subject")!.textContent).toBe("Third");
    const colours = [...root.querySelectorAll<HTMLElement>(".scm-graph-badge")].map((badge) => [badge.style.background, badge.style.color]);
    expect(colours).toEqual([
      ["var(--wb-graph-ref)", "var(--wb-graph-ref-fg)"],
      ["var(--wb-graph-remote)", "var(--wb-graph-remote-fg)"],
    ]);
    // A commit opens to the files it changed.
    await act(() => root.querySelector<HTMLElement>(".scm-graph-item.current")!.click());
    await settle();
    expect(text(".scm-graph-change .scm-name")).toEqual(["a.ts"]);
  });

  it("shows that it loads beside its tree, which holds only its rows", async () => {
    let read!: (commits: GitGraphCommit[]) => void;
    git.graph = new Promise((resolve) => (read = resolve));
    await show(repository("/work/one", {}));
    const tree = root.querySelector('[role="tree"][aria-label="Graph"]')!;
    expect(tree.getAttribute("aria-busy")).toBe("true");
    expect(root.querySelector('.scm-graph-pane > [role="progressbar"]')).not.toBeNull();
    expect(tree.querySelector('[role="progressbar"]')).toBeNull();
    await act(() => read([]));
    await settle();
    expect(tree.getAttribute("aria-busy")).not.toBe("true");
    expect(root.querySelector('[role="progressbar"]')).toBeNull();
    git.graph = [];
  });
});
