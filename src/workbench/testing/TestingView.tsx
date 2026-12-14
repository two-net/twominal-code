// The Testing view (SRS EXT-6): the tests of all extensions in a tree, with
// how they went, and buttons to run them.

import { computed, effect, signal, untracked } from "@preact/signals";
import { plural, t } from "../../base/l10n";
import type { ProfileKind, TestKey, TestState } from "../../extension-host/protocol/tests";
import { executeCommand, registerCommand } from "../commands";
import { editors, inputPath } from "../editor/editors";
import { contextMenu, type MenuContext } from "../menus";
import { Reference } from "../../extension-host/client/sharedTypes";
import { TEST } from "../../extension-host/protocol/tests";
import { errorMessage } from "../../platform/ipc";
import { mainLog } from "../output/output";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { plainText } from "../ui/hover";
import { Codicon } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { Tree, type TreeRow } from "../ui/Tree";
import { TreeModel, type TreeNode } from "../ui/treeModel";
import { isOutdated, lastOutcome, results, resultsVersion, stateOf, summary } from "./results";
import { continuousFor } from "./runTests";
import { anyProfile, canRun, compareTests, controllers, testsVersion, TestController, type TestNode } from "./tests";

export const STATE_ICONS: Record<TestState | "none", string> = { passed: "pass", failed: "error", errored: "issues", queued: "history", running: "loading~spin", skipped: "debug-step-over", none: "circle-outline" };
const STATE_TEXT: Record<TestState | "none", string> = { passed: t("passed"), failed: t("failed"), errored: t("could not be run"), queued: t("waits"), running: t("is running"), skipped: t("was left out"), none: t("has not been run") };

/** What the icon of a test says. */
export const stateText = (state: TestState | undefined, outdated?: boolean) => (outdated ? t("{0}, outdated", STATE_TEXT[state ?? "none"]) : STATE_TEXT[state ?? "none"]);

export function StateIcon({ state, faded }: { state: TestState | undefined; faded?: boolean }) {
  const shown = state ?? "none";
  return <Codicon name={STATE_ICONS[shown]} class={`testing-icon testing-${shown}${faded ? " testing-outdated" : ""}`} aria-label={stateText(state, faded)} />;
}

export function durationText(ms: number): string {
  if (ms < 10) return t("{0} ms", Math.round(ms * 10) / 10);
  if (ms < 1000) return t("{0} ms", Math.round(ms));
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : t("{0} min {1} s", Math.floor(ms / 60_000), Math.round((ms % 60_000) / 1000));
}

// ---- What is shown ----

export const filterText = signal("");
export const sortOrder = signal<"location" | "status" | "duration">("location");

const activeUri = computed(() => {
  const input = editors.activeInput;
  return input && inputPath(input);
});

interface Filter {
  words: string;
  failed: boolean;
  executed: boolean;
  file: string | undefined | null;
  tags: readonly string[];
}

/** `@failed`, `@executed`, `@doc` and `@tag:name` choose by more than the name. */
function readFilter(text: string): Omit<Filter, "file"> & { doc: boolean } {
  const tags: string[] = [];
  const marks = new Set<string>();
  const words = text
    .replace(/@tag:("[^"]*"|\S+)/g, (_, tag: string) => (tags.push(tag.replace(/"/g, "")), ""))
    .replace(/@(failed|executed|doc)\b/g, (_, mark: string) => (marks.add(mark), ""))
    .trim()
    .toLowerCase();
  return { words, failed: marks.has("failed"), executed: marks.has("executed"), doc: marks.has("doc"), tags };
}

const version = () => `${testsVersion.value}/${resultsVersion.value}`;

/** Those that the filter lets through, with all around them. Undefined: all. */
const passing = computed<ReadonlySet<TestKey> | undefined>(() => {
  const { words, failed, executed, doc, tags } = readFilter(filterText.value);
  if (!words && !failed && !executed && !doc && !tags.length) return undefined;
  const now = version();
  const file = doc ? activeUri.value : undefined;
  const found = new Set<TestKey>();
  const visit = (node: TestNode, above: string): boolean => {
    const name = `${above} ${node.info.label}`.toLowerCase();
    const state = stateOf(node, now);
    const own =
      (!words || name.includes(words)) &&
      (!failed || (node.children.size === 0 && (state === "failed" || state === "errored"))) &&
      (!executed || (node.children.size === 0 && state !== undefined)) &&
      (!doc || (file !== undefined && node.info.uri?.fsPath === file)) &&
      tags.every((tag) => node.info.tags.some((one) => one === tag || one.endsWith(`.${tag}`)));
    let inside = false;
    for (const child of node.children.values()) if (visit(child, name)) inside = true;
    if (own || inside) found.add(node.key);
    return own || inside;
  };
  for (const controller of controllers.value) for (const node of controller.top.values()) visit(node, "");
  return found;
});

const RANK: readonly (TestState | undefined)[] = ["errored", "failed", "running", "queued", undefined, "skipped", "passed"];

function sorted(nodes: Iterable<TestNode>): TestNode[] {
  const all = [...nodes];
  const only = passing.value;
  const shown = only ? all.filter(({ key }) => only.has(key)) : all;
  const order = sortOrder.value;
  const now = version();
  return shown.sort((a, b) => {
    if (order === "status") return RANK.indexOf(stateOf(a, now)) - RANK.indexOf(stateOf(b, now)) || compareTests(a, b);
    if (order === "duration") return (lastOutcome(b.key)?.outcome.duration ?? -1) - (lastOutcome(a.key)?.outcome.duration ?? -1) || compareTests(a, b);
    return compareTests(a, b);
  });
}

type Item = TestNode | TestController;
const isController = (item: Item): item is TestController => item instanceof TestController;

/** What the user opened, also while a filter shows something else. */
const opened = new Set<TestKey>();

export const model = new TreeModel<Item>(
  {
    children: async (parent) =>
      untracked(() => {
        if (parent) return isController(parent) ? sorted(parent.top.values()) : sorted(parent.children.values());
        const filled = controllers.peek().filter(({ top }) => top.size);
        // With only one, its name says nothing.
        return filled.length === 1 ? sorted(filled[0]!.top.values()) : filled;
      }),
    idOf: (item) => (isController(item) ? item.id : item.key),
    stateOf: (item) => {
      if (isController(item)) return "open";
      if (!item.children.size && !item.info.resolvable) return "leaf";
      return untracked(() => passing.value) || opened.has(item.key) ? "open" : "folded";
    },
  },
  {
    onExpanded: ({ id, value }, expanded) => {
      if (!expanded) opened.delete(id);
      else if (!passing.peek()) opened.add(id);
      // Only once it is wanted: there may be a program to start.
      if (expanded && !isController(value) && value.info.resolvable && !value.children.size) void resolve(value);
    },
    onError: (error) => mainLog.error(`The tests cannot be shown: ${errorMessage(error)}`),
  },
);

export async function resolve({ key, controller }: TestNode): Promise<void> {
  try {
    await controller.actions.resolve(key);
  } catch (error) {
    mainLog.warn(`What is in a test could not be found: ${errorMessage(error)}`);
  }
}

/** Keeps the tree as the tests are. */
export function followTests(): void {
  effect(() => {
    void testsVersion.value;
    void controllers.value;
    void passing.value;
    if (sortOrder.value !== "location") void resultsVersion.value;
    // The tree has signals of its own, which are not what this follows.
    untracked(() => void model.refresh());
  });
}

// ---- A test ----

/** What commands of menus are given. */
export const argumentOf = ({ key }: TestNode): unknown => new Reference(TEST.item, key);

export const contextOfTest = (node: TestNode): MenuContext => ({
  view: "workbench.view.testing",
  testId: node.key.slice(node.key.lastIndexOf("\0") + 1),
  controllerId: node.controller.id,
  testItemHasUri: !!node.info.uri,
  testItemIsHidden: false,
  testResultOutdated: isOutdated(node.key),
  testResultState: lastOutcome(node.key)?.outcome.state ?? "unset",
});

const RUN_ITEMS: readonly { kind: ProfileKind; label: string; icon: string; command: string }[] = [
  { kind: "run", label: t("Run Test"), icon: "run", command: "testing.runAction" },
  { kind: "debug", label: t("Debug Test"), icon: "debug-alt-small", command: "testing.debugAction" },
  { kind: "coverage", label: t("Run Test with Coverage"), icon: "run-coverage", command: "testing.coverageAction" },
];

/** The items to run a test, for its menus here and in the editor. */
const runItems = (node: TestNode): ContextMenuItem[] =>
  RUN_ITEMS.filter(({ kind }) => canRun(node, kind)).map(({ label, command }) => ({ label, command, args: [node.key] }));

export function menuOf(node: TestNode): ContextMenuItem[] {
  const several = node.controller.profiles.length > 1;
  const again = continuousFor(node.key);
  return [
    ...runItems(node),
    ...(several ? [{ label: t("Execute Using Profile..."), command: "testing.runUsing", args: [node.key] }] : []),
    ...(again || node.controller.profiles.some(({ continuous }) => continuous) ? [{ label: t("Run Again When Something Changes"), checked: !!again, command: "testing.toggleContinuousRunForTest", args: [node.key] }] : []),
    "-",
    ...(node.info.uri ? [{ label: t("Go to Test"), command: "testing.editFocusedTest", args: [node.key] }, { label: t("Reveal in Explorer View"), command: "revealInExplorer", args: [node.info.uri] }] : []),
    ...(lastOutcome(node.key) ? [{ label: t("Show Output"), command: "testing.showOutput", args: [node.key] }] : []),
  ];
}

function rowOf({ value: item }: TreeNode<Item>): TreeRow {
  const now = version();
  if (isController(item)) return { label: item.label, text: item.label, icon: <Codicon name="beaker" /> };
  const { label, description, error, busy } = item.info;
  const state = stateOf(item, now);
  const { duration } = lastOutcome(item.key)?.outcome ?? {};
  const named = label.replace(/\$\(([a-z0-9-]+)\)/g, "").trim();
  return {
    label: named,
    text: named,
    icon: busy ? <Codicon name="loading~spin" /> : error ? <Codicon name="warning" class="testing-errored" /> : <StateIcon state={state} faded={isOutdated(item.key)} />,
    description: description ?? (duration === undefined ? undefined : durationText(duration)),
    end: (
      <>
        {RUN_ITEMS.filter(({ kind }) => kind !== "coverage" && canRun(item, kind)).map(({ label: title, icon, command }) => (
          <button
            key={command}
            type="button"
            class="action-button"
            title={title}
            aria-label={title}
            onClick={(e) => {
              e.stopPropagation();
              void executeCommand(command, item.key);
            }}
          >
            <Codicon name={icon} />
          </button>
        ))}
        <MenuActions menu="testing/item/context" shown="inline" hideMore context={contextOfTest(item)} args={[argumentOf(item)]} />
        {continuousFor(item.key) && <Codicon name="eye" title={t("Runs again when something changes")} />}
      </>
    ),
    hover: () => error,
    state: [busy ? t("is being looked at") : stateText(state, isOutdated(item.key)), error && plainText(error), continuousFor(item.key) && t("runs again when something changes")].filter(Boolean).join(", "),
  };
}

const FILTERS = [
  ["@failed", t("Show Only Failed Tests")],
  ["@executed", t("Show Only Executed Tests")],
  ["@doc", t("Show Only Tests in the Active File")],
] as const;

export function registerFilterCommands(): void {
  const add = (id: string, title: string, run: () => void) => registerCommand({ id, title, category: t("Testing"), run });
  for (const [mark, title] of FILTERS) {
    add(`twominal.testing.filter.${mark.slice(1)}`, title, () => {
      const text = filterText.peek();
      filterText.value = (text.includes(mark) ? text.replace(mark, "") : `${mark} ${text}`).replace(/\s+/g, " ").trim();
    });
  }
  add("twominal.testing.clearFilter", t("Clear Filter"), () => (filterText.value = ""));
  add("testing.sortByLocation", t("Sort by Location"), () => (sortOrder.value = "location"));
  add("testing.sortByStatus", t("Sort by Status"), () => (sortOrder.value = "status"));
  add("testing.sortByDuration", t("Sort by Duration"), () => (sortOrder.value = "duration"));
}

function FilterBox() {
  return (
    <div class="testing-filter">
      <input type="text" class="input" data-autofocus placeholder={t("Filter (e.g. text, @failed, @tag:name)")} aria-label={t("Filter tests")} value={filterText.value} onInput={(e) => (filterText.value = e.currentTarget.value)} />
      <button
        type="button"
        class="action-button"
        title={t("More Filters...")}
        aria-label={t("More Filters")}
        aria-haspopup="menu"
        onClick={() =>
          void showContextMenu([
            ...FILTERS.map(([mark, label]) => ({ label, checked: filterText.peek().includes(mark), command: `twominal.testing.filter.${mark.slice(1)}` })),
            "-" as const,
            ...([["location", t("Sort by Location")], ["status", t("Sort by Status")], ["duration", t("Sort by Duration")]] as const).map(([order, label]) => ({ label, checked: sortOrder.peek() === order, command: `testing.sortBy${order[0]!.toUpperCase()}${order.slice(1)}` })),
          ])
        }
      >
        <Codicon name="filter" />
      </button>
    </div>
  );
}

function Summary() {
  void version();
  const { passed, failed, skipped, all } = summary(controllers.value.flatMap(({ nodes }) => [...nodes.values()]));
  const running = results.value.find(({ ended }) => !ended);
  if (!running && !passed && !failed && !skipped) return <div class="testing-summary">{plural(all, "1 test", "{0} tests")}</div>;
  return (
    <div class="testing-summary">
      <StateIcon state={running ? "running" : failed ? "failed" : "passed"} />
      <span>
        {skipped ? t("{0}/{1} tests passed, {2} left out", passed, passed + failed, skipped) : t("{0}/{1} tests passed", passed, passed + failed)}
      </span>
    </div>
  );
}

export function TestingView() {
  void model.version.value;
  return (
    <div class="testing-view">
      <FilterBox />
      <Summary />
      {model.isEmpty && model.loaded.value ? (
        <div class="view-empty">
          <p>{filterText.value ? t("No tests match the filter.") : t("No tests have been found in this workspace yet.")}</p>
          {filterText.value && (
            <button type="button" class="button" onClick={() => void executeCommand("twominal.testing.clearFilter")}>
              {t("Clear Filter")}
            </button>
          )}
        </div>
      ) : (
        <Tree
          model={model}
          label={t("Tests")}
          row={rowOf}
          foldsOnClick={({ value }) => isController(value) || value.children.size > 0 || value.info.resolvable}
          onOpen={({ value }, keep) => {
            if (!isController(value) && value.info.uri && !value.children.size) void executeCommand("testing.editFocusedTest", value.key, keep);
          }}
          onMenu={(node) => {
            if (!node || isController(node.value)) return;
            void showContextMenu(contextMenu("testing/item/context", menuOf(node.value), { context: contextOfTest(node.value), args: [argumentOf(node.value)], without: "inline" }));
          }}
        />
      )}
    </div>
  );
}

const button = (icon: string, title: string, command: string) => (
  <button type="button" class="action-button" title={title} aria-label={title} onClick={() => void executeCommand(command)}>
    <Codicon name={icon} />
  </button>
);

export function TestingActions() {
  const running = results.value.some(({ ended }) => !ended) && resultsVersion.value >= 0;
  return (
    <>
      {controllers.value.some(({ refreshable }) => refreshable) && button("refresh", t("Refresh Tests"), "testing.refreshTests")}
      {running ? button("debug-stop", t("Cancel Test Run"), "testing.cancelRun") : anyProfile("run") && button("run-all", t("Run All Tests"), "testing.runAll")}
      {!running && anyProfile("debug") && button("debug-alt", t("Debug All Tests"), "testing.debugAll")}
      {!running && anyProfile("coverage") && button("run-all-coverage", t("Run All Tests with Coverage"), "testing.coverageAll")}
      <button
        type="button"
        class="action-button"
        title={t("More Actions...")}
        aria-label={t("More Actions")}
        aria-haspopup="menu"
        onClick={() => {
          const item = (label: string, command: string, checked?: boolean): ContextMenuItem => ({ label, checked, command });
          void showContextMenu([
            item(t("Run Failed Tests Again"), "testing.reRunFailTests"),
            item(t("Repeat the Last Run"), "testing.reRunLastRun"),
            ...(controllers.peek().some(({ profiles }) => profiles.some(({ continuous }) => continuous)) ? [item(t("Run Again When Something Changes"), "testing.toggleContinuousRun", !!continuousFor(undefined))] : []),
            "-",
            item(t("Select Default Test Profiles..."), "testing.selectDefaultTestProfiles"),
            item(t("Configure Test Profiles..."), "testing.configureProfile"),
            "-",
            item(t("Show Output"), "testing.showMostRecentOutput"),
            item(t("Clear All Results"), "testing.clearTestResults"),
            item(t("Collapse All Tests"), "testing.collapseAll"),
          ]);
        }}
      >
        <Codicon name="ellipsis" />
      </button>
    </>
  );
}

/** For the badge of the view: those that failed, or what the setting says. */
export function badgeCount(what: string): number {
  void version();
  if (what !== "failed" && what !== "passed" && what !== "skipped") return 0;
  return summary(controllers.value.flatMap(({ nodes }) => [...nodes.values()]))[what];
}
