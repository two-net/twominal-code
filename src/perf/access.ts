// What `npm run access` has the app do (SRS ACC-1 to ACC-5). It opens each view
// as a user would, and looks at it in one way: what axe-core finds, where the
// keys lead, what is out of sight when all is larger, or which texts cannot be
// translated. The script (scripts/access/run.mjs) says which, and judges.

import type { AxeResults } from "axe-core";
import { monaco } from "../editor-core/monaco";
import { join } from "../base/paths";
import { writeFile } from "../platform/ipc";
import { openHarness } from "../workbench/agents/harness/harnessService";
import { openReview } from "../workbench/agents/review/reviewService";
import { agentHost, openAgentsPage, openThreads, showThread } from "../workbench/agents/agentsService";
import { openAsText } from "../workbench/accessibility/readAsText";
import { commandLabel, executeCommand, titledCommands } from "../workbench/commands";
import { declaredCommands } from "../workbench/extensions/commandPoints";
import { configuration } from "../workbench/config/configuration";
import { allSettings } from "../workbench/config/schema";
import { breakpoints } from "../workbench/debug/debugService";
import { editors } from "../workbench/editor/editors";
import { openExtensionPage } from "../workbench/extensions/extensionPages";
import { ACTIVITY_BAR_WIDTH, EDITOR_MIN_WIDTH, layout, SIDEBAR_MIN } from "../workbench/layout/layout";
import { notifications } from "../workbench/notifications/notifications";
import { PdfInput } from "../workbench/pdf/pdfInput";
import { quickInput } from "../workbench/quickinput/quickinput";
import { addController, controllers, TestController } from "../workbench/testing/tests";
import { addResult, TestResult } from "../workbench/testing/results";
import { openPanel } from "../workbench/views/views";
import { repl } from "../workbench/debug/repl";
import { testKey } from "../extension-host/protocol/tests";
import { searchModel } from "../workbench/search/searchModel";
import { workspaceFolder } from "../workbench/workspace";
import { painted, sleep, until } from "./frames";

export interface AccessTask {
  /** `access-` and the name of a check. */
  scenario: string;
  result: string;
  /** Only these views. */
  only?: readonly string[];
}
/** What is wrong, in one line, and where. */
export interface Finding {
  what: string;
  where: string;
}
type Open = (path: string, line?: number) => Promise<monaco.editor.ICodeEditor>;

const run = (command: string, ...args: unknown[]) => executeCommand(command, ...args);
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const there = (selector: string) => until(() => find(selector), `${selector} is there`);

// ---- The views ----

interface View {
  open: (open: Open) => unknown;
  /** Where it is. */
  root: string;
  /** Takes away what would be in the way of the next one. */
  close?: () => unknown;
}

const SIDE = '[data-part="sidebar"]';
const PANEL = '[data-part="panel"]';
const EDITOR = '[data-part="editor"]';

async function thread() {
  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  const made = agents.create("scripted", workspaceFolder()!);
  void made.submit([{ type: "text", text: "think The file may be empty.\nsay **Done** with `src/files.ts`, see [the list](https://example.com).\nplan\nusage\nwrite made.txt Hello" }]);
  // It asks before it writes.
  await until(() => made.status.peek() === "permission", "the agent asks", 60_000);
  return made;
}

/** Tests as an extension has them: only then there is a view for them. */
function makeTests(): void {
  if (controllers.peek().length) return;
  const nothing = () => Promise.resolve();
  const controller = new TestController("access", "twominal.access", { run: nothing, resolve: nothing, refresh: nothing, configure: nothing, setDefault: () => undefined, cancel: () => undefined, coverage: () => Promise.resolve([]), forget: () => undefined });
  controller.label = "Access";
  controller.profiles = [{ handle: 1, label: "Run", kind: "run", isDefault: true, continuous: true, configurable: false }];
  const keys = ["one", "two", "three"].map((id) => testKey(["access", id]));
  controller.apply(keys.map((key, i) => ({ key, info: { label: `adds ${i + 1} numbers`, tags: [], resolvable: false, busy: false } })));
  addController(controller);
  const result = new TestResult("Run: all tests", "run");
  addResult(result);
  result.setState(keys[0]!, "passed", 12, []);
  result.setState(keys[1]!, "failed", 1400, [{ text: "expected 3 to be 4", argument: undefined }]);
}

const VIEWS: Record<string, View> = {
  Explorer: { open: async (open) => (await open("src/files.ts"), run("workbench.view.explorer")), root: SIDE },
  Search: {
    open: async () => {
      await run("workbench.view.search");
      searchModel.showDetails.value = true;
      searchModel.replaceActive.value = true;
      searchModel.pattern.value = "collect12";
      await searchModel.search();
      await until(() => searchModel.matchCount.peek() > 0, "something is found");
    },
    root: SIDE,
  },
  "Source Control": { open: async () => (await run("workbench.view.scm"), there(`${SIDE} [role="treeitem"]`)), root: SIDE },
  "Run and Debug": {
    open: async (open) => {
      await open("src/files.ts");
      if (!breakpoints.source.peek().length) await run("editor.debug.action.toggleBreakpoint");
      await run("workbench.view.debug");
    },
    root: SIDE,
  },
  Extensions: { open: async () => (await run("workbench.view.extensions"), sleep(1500)), root: SIDE },
  Testing: { open: async () => (makeTests(), await run("workbench.view.extension.test"), there(`${SIDE} .testing-icon`)), root: SIDE },
  Agents: { open: async () => (showThread(await thread()), openThreads()), root: '[data-part="auxiliarybar"]', close: () => (layout.auxiliaryBarVisible.value = false) },
  Problems: { open: async (open) => (await open("broken.json"), await run("workbench.actions.view.problems"), there(`${PANEL} [role="treeitem"]`)), root: PANEL },
  Output: { open: () => openPanel("workbench.panel.output"), root: PANEL },
  "Debug Console": { open: () => (repl.output(undefined, { category: "stderr", output: "It failed\n" }), openPanel("workbench.panel.repl")), root: PANEL },
  "Test Results": { open: () => (makeTests(), openPanel("workbench.panel.testResults")), root: PANEL },
  Terminal: { open: async () => (await run("workbench.action.terminal.new"), await run("workbench.action.terminal.split"), sleep(1500)), root: PANEL },
  "Title bar": { open: () => undefined, root: '[data-part="titlebar"]' },
  "Status bar": { open: () => undefined, root: '[data-part="statusbar"]' },
  "Activity bar": { open: () => undefined, root: '[data-part="activitybar"]' },
  Editor: { open: (open) => open("src/big.ts", 100), root: EDITOR },
  Find: {
    open: async (open) => ((await open("src/files.ts")).focus(), await run("editor.action.startFindReplaceAction"), there(".find-widget.visible")),
    root: ".find-widget",
    close: () => run("closeFindWidget"),
  },
  "Changes of a file": { open: async (open) => (await open("src/changed.ts"), await run("git.openChange"), sleep(2000)), root: EDITOR },
  Settings: { open: async () => (await run("workbench.action.openSettings2"), there(".setting-item")), root: EDITOR },
  "Keyboard Shortcuts": { open: async () => (await run("workbench.action.openGlobalKeybindings"), there(".keybinding-row:not(.header)")), root: EDITOR },
  "Key recorder": {
    open: async () => {
      await run("workbench.action.openGlobalKeybindings");
      await there(".keybinding-row:not(.header)");
      // The box for searching gets the focus first.
      await sleep(500);
      find(".keybinding-row:not(.header)")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await there(".keybinding-recorder");
    },
    root: ".keybinding-recorder",
    close: () => key("Escape"),
  },
  "Page of an extension": { open: async () => (openExtensionPage("vscode.git", false), sleep(1500)), root: EDITOR },
  "Running extensions": { open: () => run("workbench.action.showRuntimeExtensions"), root: EDITOR },
  Trust: { open: () => run("workbench.trust.manage"), root: EDITOR },
  Import: { open: () => run("workbench.action.importVSCodeSettings"), root: EDITOR },
  "Agents page": { open: () => openAgentsPage(), root: EDITOR },
  Harness: { open: async () => (openHarness(), sleep(500)), root: EDITOR },
  "Review of changes": { open: () => openReview(agentHost().threads.peek()[0]!), root: EDITOR },
  Notebook: { open: async () => (await editors.openFile(join(workspaceFolder()!, "notes.ipynb"), { preview: false }), await there(".cell-status, .notebook-cell, [data-cell]").catch(() => undefined), sleep(1000)), root: EDITOR },
  Picture: { open: async () => (await editors.openFile(join(workspaceFolder()!, "picture.svg"), { preview: false }), sleep(500)), root: EDITOR },
  PDF: { open: () => openPdf(false), root: EDITOR },
  "Outline of a PDF": { open: () => openPdf(true), root: EDITOR },
  Video: { open: async () => (await editors.openFile(join(workspaceFolder()!, "clip.mp4"), { preview: false }), there(".video-toolbar .video-place:enabled")), root: EDITOR },
  "A video that cannot be played": { open: async () => (await editors.openFile(join(workspaceFolder()!, "junk.mp4"), { preview: false }), there(".video-message")), root: EDITOR },
  "Text of a view": { open: () => openAsText({ name: "Output", text: "one\ntwo\n" }), root: EDITOR },
  Commands: { open: async () => (void run("workbench.action.showCommands"), there(".quick-input [role=option]")), root: ".quick-input", close: () => run("workbench.action.closeQuickOpen") },
  "Go to a file": { open: async () => (void quickInput.show("big"), there(".quick-input [role=option]")), root: ".quick-input", close: () => run("workbench.action.closeQuickOpen") },
  "A question": {
    open: async () => (void quickInput.input({ prompt: "A name", value: "x", validate: () => "It is taken" }), there(".quick-input input")),
    root: ".quick-input",
    close: () => run("workbench.action.closeQuickOpen"),
  },
  Notifications: {
    open: async () => {
      notifications.error("Something is wrong", { sticky: true, source: "A test", actions: [{ label: "Try Again", run: () => undefined }] });
      notifications.notify("info", "Something takes long", { sticky: true, progress: "running" });
      await run("notifications.showList");
      await there(".notification");
    },
    root: ".notifications-center, .notifications-toasts, .notifications",
    close: () => run("notifications.clearAll"),
  },
};

async function openPdf(outline: boolean): Promise<void> {
  const { input } = await editors.openFile(join(workspaceFolder()!, "form.pdf"), { preview: false });
  await there(".pdf-view .annotationLayer input");
  if (input instanceof PdfInput) input.pane.value = { shown: outline, part: "outline", width: 200 };
  if (outline) await there('.pdf-pane [role="treeitem"]');
  else await run("twominal.pdf.find");
}

// ---- Names, roles and contrast ----

/** Rules about pages of the web that say nothing about an app. */
const NOT_HERE = [
  // A row says in words what it shows as a letter or an icon.
  "label-content-name-mismatch",
  "landmark-banner-is-top-level", "landmark-complementary-is-top-level", "landmark-contentinfo-is-top-level", "landmark-main-is-top-level",
  "landmark-no-duplicate-banner", "landmark-no-duplicate-contentinfo", "landmark-no-duplicate-main",
  "page-has-heading-one", "region", "landmark-one-main", "landmark-unique", "bypass", "document-title", "html-has-lang", "heading-order", "empty-heading"];

async function axe(root: HTMLElement): Promise<Finding[]> {
  const { default: tool } = await import("axe-core");
  const found: AxeResults = await tool.run(
    // The terminal draws its text, and the editor's has the colours of the theme's author.
    { include: [root], exclude: [".view-lines", ".xterm-screen", ".minimap", ".monaco-editor .margin", ".sticky-widget", "iframe"] },
    { resultTypes: ["violations"], rules: Object.fromEntries(NOT_HERE.map((id) => [id, { enabled: false }])) },
  );
  return found.violations.flatMap(({ id, help, nodes }) =>
    nodes.map(({ html, any }) => ({ what: `${id}: ${help}${id === "color-contrast" ? ` (${any[0]?.message.replace(/^Element has insufficient color contrast of /, "").replace(/\. Expected.*/, "")})` : ""}`, where: html.slice(0, 200) })),
  );
}

// ---- Keys ----

const TABBABLE = 'a[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable="true"]';
const isSeen = (element: Element) => {
  const { width, height } = element.getBoundingClientRect();
  return width > 0 && height > 0 && (element as HTMLElement).checkVisibility({ visibilityProperty: true, opacityProperty: false });
};
const tabbable = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) => element.tabIndex >= 0 && !element.matches(":disabled, [inert] *") && isSeen(element) && !(element.matches("input[type=radio]:not(:checked)") && document.querySelector(`input[type=radio][name="${(element as HTMLInputElement).name}"]:checked`)));

/** A key as the web view gives it. False: the app has done something with it. */
function key(name: string, shiftKey = false): boolean {
  const target = document.activeElement ?? document.body;
  const make = (type: string) => {
    const event = new KeyboardEvent(type, { key: name, code: name, shiftKey, bubbles: true, cancelable: true, composed: true });
    const codes: Record<string, number> = { Tab: 9, Enter: 13, Escape: 27, " ": 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, F6: 117 };
    Object.defineProperty(event, "keyCode", { value: codes[name] ?? 0 });
    return event;
  };
  const left = target.dispatchEvent(make("keydown"));
  target.dispatchEvent(make("keyup"));
  return left;
}

const describe = (element: Element | null): string => {
  if (!element || element === document.body) return "nothing";
  const { tagName, className, id } = element as HTMLElement;
  const name = element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.textContent?.trim().slice(0, 40) ?? "";
  return `${tagName.toLowerCase()}${id ? `#${id}` : ""}${typeof className === "string" && className ? `.${className.trim().split(/\s+/).join(".")}` : ""} “${name}”`;
};

/** How an element and what is around it look: where the focus is has to make a difference here. */
function look(element: HTMLElement): string {
  const looks: string[] = [];
  const add = (one: Element, pseudo?: string) => {
    const { outlineStyle, outlineWidth, outlineColor, boxShadow, borderColor, borderWidth, backgroundColor, color, opacity, textDecorationLine, display, content } = getComputedStyle(one, pseudo);
    looks.push([outlineStyle === "none" ? "" : `${outlineStyle} ${outlineWidth} ${outlineColor}`, boxShadow, borderColor, borderWidth, backgroundColor, color, opacity, textDecorationLine, display, content].join());
  };
  for (let at: Element | null = element, i = 0; at && i < 4; at = at.parentElement, i++) (add(at), add(at, "::before"), add(at, "::after"));
  // A list shows it at its current row.
  const active = element.getAttribute("aria-activedescendant");
  const row = active && document.getElementById(active);
  const inner = row || element.querySelector(".focused");
  if (inner) for (const one of [inner, ...[...inner.querySelectorAll("*")].slice(0, 3)]) (add(one), add(one, "::before"), add(one, "::after"));
  for (const child of [...element.children].slice(0, 5)) add(child);
  return looks.join("|");
}

/** An editor or a terminal shows its cursor, and a box for text does, too. */
const hasCursor = (element: Element) => element.matches("textarea, input:not([type=checkbox], [type=radio], [type=button], [type=range]), [contenteditable=true], .native-edit-context, iframe, webview");

/** Where the arrow keys lead somewhere, by the role of what has the focus or is around it. */
const ARROWS: Record<string, readonly string[]> = {
  tree: ["ArrowDown", "ArrowUp"],
  listbox: ["ArrowDown", "ArrowUp"],
  grid: ["ArrowDown", "ArrowUp"],
  list: ["ArrowDown", "ArrowUp"],
  tablist: ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"],
  toolbar: ["ArrowRight", "ArrowLeft"],
};
const ROW = '[role="treeitem"], [role="option"], [role="row"], [role="tab"], [role="listitem"][tabindex]';

async function keys(root: HTMLElement): Promise<Finding[]> {
  const found: Finding[] = [];
  const stops = tabbable().filter((element) => root.contains(element));
  if (!stops.length) return [{ what: "Tab reaches nothing", where: describe(root) }];
  if (stops.length > 40) found.push({ what: `Tab stops ${stops.length} times`, where: stops.slice(0, 60).map(describe).filter((_, i) => i % 12 === 0).join(", ") });
  const lists = new Set<Element>();
  for (const stop of stops.slice(0, 80)) {
    if (!stop.isConnected || !isSeen(stop)) continue;
    stop.focus();
    await painted();
    const now = document.activeElement as HTMLElement;
    if (now === document.body) {
      found.push({ what: "It cannot have the focus", where: describe(stop) });
      continue;
    }
    if (now !== stop && !stop.contains(now)) continue;
    const { top, left, bottom, right } = now.getBoundingClientRect();
    if (!hasCursor(now) && (bottom <= 0 || right <= 0 || top >= innerHeight || left >= innerWidth)) found.push({ what: "It has the focus and is out of sight", where: describe(now) });
    if (!hasCursor(now)) {
      const focused = look(now);
      now.blur();
      const blurred = look(now);
      now.focus();
      if (focused === blurred) found.push({ what: "Nothing shows that it has the focus", where: describe(now) });
    }
    const list = now.closest('[role="tree"], [role="listbox"], [role="grid"], [role="tablist"], [role="list"], [role="toolbar"]');
    const rows = list ? [...list.querySelectorAll(ROW)].filter(isSeen) : [];
    if (list && rows.length > 1 && !lists.has(list) && (now === list || now.matches(ROW))) {
      lists.add(list);
      const place = () => `${describe(document.activeElement)} ${document.activeElement?.getAttribute("aria-activedescendant") ?? ""}`;
      let moved = false;
      for (const name of ARROWS[list.getAttribute("role")!] ?? []) {
        const before = place();
        key(name);
        await painted();
        moved ||= place() !== before;
        if (document.activeElement === document.body) found.push({ what: `${name} loses the focus`, where: describe(list) });
      }
      if (!moved) found.push({ what: "The arrow keys lead nowhere", where: describe(list) });
    }
  }
  return found;
}

/** What is not about one view: the way around the window, and where the focus goes when its place closes. */
async function around(open: Open): Promise<Finding[]> {
  const found: Finding[] = [];
  await open("src/files.ts");
  await run("workbench.view.explorer");
  await run("workbench.actions.view.problems");
  (await open("src/files.ts")).focus();
  const part = () => document.activeElement?.closest("[data-part]")?.getAttribute("data-part") ?? "nothing";
  const seen = [part()];
  for (let i = 0; i < 12 && (i === 0 || seen.at(-1) !== seen[0]); i++) {
    await run("workbench.action.focusNextPart");
    await sleep(50);
    seen.push(part());
  }
  const parts = [...document.querySelectorAll("[data-part]")].filter(isSeen).map((element) => element.getAttribute("data-part")!);
  for (const missing of parts.filter((one) => !seen.includes(one))) found.push({ what: "F6 does not lead there", where: missing });
  if (seen.at(-1) !== seen[0]) found.push({ what: "F6 does not come back", where: seen.join(" → ") });

  const closing: [string, () => unknown, () => unknown][] = [
    ["the side bar", () => run("workbench.view.explorer"), () => run("workbench.action.toggleSidebarVisibility")],
    ["the panel", () => run("workbench.actions.view.problems"), () => run("workbench.action.togglePanel")],
    ["the terminal", () => run("workbench.action.terminal.focus"), () => run("workbench.action.terminal.toggleTerminal")],
    ["the Command Palette", () => void run("workbench.action.showCommands"), () => run("workbench.action.closeQuickOpen")],
    ["Settings", () => run("workbench.action.openSettings2"), () => run("workbench.action.closeActiveEditor")],
    ["the list of notifications", () => run("notifications.showList"), () => run("notifications.hideList")],
    ["all editors", () => open("src/files.ts"), () => run("workbench.action.closeAllEditors")],
  ];
  for (const [what, show, hide] of closing) {
    await show();
    await sleep(600);
    if (document.activeElement === document.body) found.push({ what: "It does not get the focus", where: what });
    await hide();
    await sleep(400);
    if (document.activeElement === document.body) found.push({ what: "The focus is lost when it closes", where: what });
  }
  return found;
}

// ---- Zoom ----

const scrolls = (element: Element, across: boolean) => {
  const { overflowX, overflowY } = getComputedStyle(element);
  return across ? /auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth : /auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight;
};
/** Whether a user can bring it into sight. */
function canScroll(element: Element, across: boolean): boolean {
  for (let at = element.parentElement; at; at = at.parentElement) if (scrolls(at, across) || at.matches(".monaco-scrollable-element, [data-virtual]")) return true;
  return false;
}

const CONTROLS = 'button, a[href], input, select, textarea, [role="tab"], [role="treeitem"], [role="checkbox"], [role="button"]';

function zoomed(root: HTMLElement): Finding[] {
  const found: Finding[] = [];
  const area = find(EDITOR)?.getBoundingClientRect();
  // Two side bars at their least can leave it less. Either can be closed.
  const bars = [...document.querySelectorAll(".part-sidebar")].filter(isSeen).length;
  if (area && area.width < EDITOR_MIN_WIDTH - 1 && innerWidth - ACTIVITY_BAR_WIDTH - bars * SIDEBAR_MIN >= EDITOR_MIN_WIDTH) found.push({ what: `The editor is only ${Math.round(area.width)} wide, in a window of ${innerWidth}`, where: EDITOR });
  const edges = ({ left, top, right, bottom }: Pick<DOMRect, "left" | "top" | "right" | "bottom">) => [left, top, right, bottom].map(Math.round).join(" ");
  const { left, top, right, bottom } = root.getBoundingClientRect();
  if (right > innerWidth + 1 || bottom > innerHeight + 1 || left < -1 || top < -1) found.push({ what: `It is beyond the edge of the window (${edges(root.getBoundingClientRect())} in ${innerWidth} × ${innerHeight})`, where: describe(root) });
  for (const element of root.querySelectorAll<HTMLElement>(CONTROLS)) {
    if (!isSeen(element) || element.closest(".view-lines, .minimap, .xterm, [aria-hidden=true]") || element.matches(".inputarea, .native-edit-context")) continue;
    const rect = element.getBoundingClientRect();
    // Something around it may cut it off before the window does.
    const cut = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(at);
      const box = at.getBoundingClientRect();
      if (/hidden|clip/.test(overflowX)) [cut.left, cut.right] = [Math.max(cut.left, box.left), Math.min(cut.right, box.right)];
      if (/hidden|clip/.test(overflowY)) [cut.top, cut.bottom] = [Math.max(cut.top, box.top), Math.min(cut.bottom, box.bottom)];
    }
    const across = rect.left >= cut.right - 2 || rect.right <= cut.left + 2;
    const down = rect.top >= cut.bottom - 2 || rect.bottom <= cut.top + 2;
    if ((across && !canScroll(element, true)) || (down && !canScroll(element, false))) found.push({ what: `It is out of sight, and nothing scrolls there (${edges(rect)}, cut off at ${edges(cut)})`, where: describe(element) });
  }
  return [...found, ...cutOff(root)];
}

/** Texts that end at an edge without a sign that there is more. */
function cutOff(root: HTMLElement): Finding[] {
  const found: Finding[] = [];
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    if (element.closest(".view-lines, .minimap, .xterm, .monaco-editor, textarea, svg")) continue;
    const own = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    if (!own || !isSeen(element)) continue;
    const { overflowX, textOverflow } = getComputedStyle(element);
    if (/hidden|clip/.test(overflowX) && textOverflow !== "ellipsis" && element.scrollWidth > element.clientWidth + 1) found.push({ what: "Its text is cut off", where: describe(element) });
  }
  return found;
}

// ---- Texts that cannot be translated ----

/** What is not the app's own words: code, names that users and other programs give, and Monaco's parts, which have a translation of their own. */
const OTHERS = ".view-lines, .minimap, .xterm, .monaco-editor, .codicon, kbd, .keys, code, pre, .agent-markdown, script, style, iframe, .pdf-pages, [data-names]";
/** What shows such names, also where a label around it repeats them. */
const GIVEN = [
  ".explorer-label, .tab-description, .search-file-name, .search-file-dir, .search-preview, .search-hit, .scm-name, .scm-folder, .scm-graph-subject, .scm-graph-author, .scm-graph-badge-name, .debug-bp-name, .debug-bp-dir, .tree-label, .repl-text",
  ".problems-file-name, .problems-file-dir, .problems-message, .problems-source, .notification-message, .quick-input-item-label .highlight",
  ".agent-plain, .agent-tool-title, .agent-diff-text, .agent-path, .agent-option, .agents-card h3, .agents-card-text > p, .agent-plan li > span, .agent-thread-switch > span, .extensions-name, .extensions-publisher, .extension-page-title > h1, .extension-page-title > p, .extension-page-body dd",
  ".setting-category, .setting-name, .keybinding-cell.when",
].join(", ");
/** What this check writes itself. */
const SAID = ["A name", "It is taken", "Something is wrong", "Something takes long", "A test", "Try Again", "Access", "Run: all tests", "Output"];
/** Names of keys, and Monaco's marks for its own texts. */
const KEYS = /[⌃⌥⇧⌘](Enter|Tab|Space|Escape|Backspace|Delete|Home|End|PageUp|PageDown|F\d+|NumPad\d)|\b(Del|Enter|Tab|Space|Escape|Backspace|Delete|Home|End|PageUp|PageDown|(Up|Down|Left|Right)Arrow|NumPad\d|F\d+)\b|［[^］]*］/g;
/** The system writes it, in its own way. */
const TIMES = /\b\d{1,2}:\d\d(:\d\d)?(\s[AP]M\b)?/g;
/** Git writes them: the address of who made a commit, and its id. */
const COMMITS = /[\w.+-]+@[\w-]+(\.[\w-]+)*|\b[\da-f]{7,40}\b/g;
const MARKED = /⟦[^⟦⟧]*(?:⟦[^⟦⟧]*(?:⟦[^⟦⟧]*⟧[^⟦⟧]*)*⟧[^⟦⟧]*)*⟧/g;

function texts(root: HTMLElement): Finding[] {
  const found = new Map<string, string>();
  // Settings of extensions, and what they say about them.
  const foreign = new Set(allSettings().flatMap(({ key, extension }) => (extension ? [key] : [])));
  const isForeign = (element: Element) => foreign.has(element.closest<HTMLElement>("[data-key]")?.dataset.key ?? "") || (element.matches(".settings-toc-item.child, .settings-group-title") && [...foreign].some((key) => allSettings().find((one) => one.key === key)!.category.endsWith(element.textContent!.trim())));
  const shown = [...root.querySelectorAll(GIVEN)].flatMap((element) => [element.textContent!.trim(), element.getAttribute("title")?.trim() ?? ""]);
  // The longest first: one can be in another.
  const ofExtensions = titledCommands().filter(({ id }) => declaredCommands.has(id)).map(commandLabel);
  const given = [...new Set([...SAID, ...shown, ...ofExtensions])].filter((text) => text.length > 1 && !text.includes("⟦")).sort((a, b) => b.length - a.length);
  const note = (text: string, where: string) => {
    let left = text.replace(MARKED, " ");
    for (const name of given) left = left.replaceAll(name, " ");
    left = left.replace(KEYS, " ").replace(TIMES, " ").replace(COMMITS, " ").replace(/https?:\/\/\S+|\b[A-Za-z]:\\[\w.\\@-]*|[~.]?\/[\w./@-]+|[\w./-]+\.(ts|json|ipynb|svg|txt)\b|\b[\w-]+(\.[\w-]+)+\b/g, " ").trim();
    if (/[A-Za-z]{2}/.test(left) && !found.has(left)) found.set(left, where);
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node: Node | null = root; node; node = walker.nextNode()) {
    const element = node instanceof Element ? node : node.parentElement!;
    if (element.closest(`${OTHERS}, ${GIVEN}`) || !isSeen(element) || isForeign(element)) continue;
    if (node instanceof Element) for (const name of ["aria-label", "title", "placeholder", "alt", "aria-description", "aria-valuetext"]) note(node.getAttribute(name) ?? "", `${name} of ${describe(node)}`);
    // A sentence can have elements in it: its marks are in the texts around them.
    else if (!/[⟦⟧]/.test(element.textContent ?? "") || !element.closest("p, span, div, label, button")?.textContent?.includes("⟦")) note(node.textContent ?? "", describe(element));
  }
  return [...[...found].map(([text, where]) => ({ what: `Not translated: ${text.slice(0, 120)}`, where })), ...cutOff(root)];
}

// ---- All of it ----

const CHECKS: Record<string, (root: HTMLElement) => Finding[] | Promise<Finding[]>> = { axe, keys, zoom: zoomed, texts };

/** Does what the folder's `perf.json` says. */
export async function access(task: AccessTask, open: Open): Promise<void> {
  const name = task.scenario.replace("access-", "");
  const found: Record<string, Finding[]> = {};
  const say = (result: object) => writeFile(task.result, new TextEncoder().encode(JSON.stringify(result)));
  // Extensions and agents come after the window.
  await sleep(4000);
  const levels = name === "zoom" ? [3, 5] : [0];
  for (const level of levels) {
    if (name === "zoom") {
      const before = innerWidth;
      await configuration.update("window.zoomLevel", level, "user");
      await until(() => innerWidth < before, "the window is zoomed");
      await sleep(500);
    }
    for (const [view, { open: show, root, close }] of Object.entries(VIEWS)) {
      if (task.only?.length && !task.only.includes(view)) continue;
      const about = levels.length > 1 ? `${view}, zoom ${level}` : view;
      try {
        await show(open);
        await sleep(500);
        await painted();
        const element = [...document.querySelectorAll<HTMLElement>(root)].find(isSeen);
        if (!element) throw new Error(`${root} is not there`);
        found[about] = await CHECKS[name]!(element);
      } catch (error) {
        found[about] = [{ what: `It could not be looked at: ${error instanceof Error ? error.message : String(error)}`, where: root }];
      }
      await Promise.resolve(close?.()).catch(() => undefined);
      await say({ progress: about });
    }
  }
  if (name === "keys" && !task.only?.length) found["The way around"] = await around(open).catch((error) => [{ what: String(error), where: "" }]);
  await say({ found });
}
