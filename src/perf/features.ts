// What `npm run features` has the app do: the parts of the workbench, its looks
// and its motion (SRS WB, TH, FNT and ANI), where only a real window shows
// whether they are there. The page does it with the commands and the keys that
// a user has, and looks at what is drawn. The script (scripts/features/run.mjs)
// makes the project, changes files from outside, and looks at the disk and at Git.

import { motionLevel } from "../base/motion";
import { isMac, isWindows } from "../base/os";
import { join } from "../base/paths";
import { fontFamilies } from "../editor-core/fontFeatures";
import { fontFeatures, joinedCells } from "../editor-core/fontProbe";
import { monaco } from "../editor-core/monaco";
import { textFiles } from "../editor-core/textFiles";
import { appQuit, readTextFile, stat } from "../platform/ipc";
import { agentHost, openThreads, showThread } from "../workbench/agents/agentsService";
import { frameAttachment, labelOf, partsOf, selectionAttachment } from "../workbench/agents/context";
import { openHarness } from "../workbench/agents/harness/harnessService";
import { executeCommand, titledCommands } from "../workbench/commands";
import { configuration } from "../workbench/config/configuration";
import { launchChoices, refreshLaunchChoices } from "../workbench/debug/debugService";
import { editors, inputPath, isDirty } from "../workbench/editor/editors";
import { explorer } from "../workbench/explorer/explorer";
import { installFromVsix } from "../workbench/extensions/extensionsService";
import { recommendations } from "../workbench/extensions/recommendations";
import { deleteFiles } from "../workbench/files/fileOperations";
import { sendKey } from "../workbench/keybindings/dispatcher";
import { notifications } from "../workbench/notifications/notifications";
import { PdfInput } from "../workbench/pdf/pdfInput";
import { product } from "../workbench/product";
import { currentSlot, SLOT_SETTINGS } from "../workbench/themes/themeService";
import { currentQuickInput } from "../workbench/quickinput/quickinput";
import { repositoryFor } from "../workbench/scm/scmService";
import { loadTasks } from "../workbench/tasks/taskService";
import { allTerminals, createTerminal } from "../workbench/terminal/terminalService";
import { VideoInput } from "../workbench/video/videoInput";
import { fullScreen } from "../workbench/window/windowState";
import { workspaceFolder } from "../workbench/workspace";
import { ask, type CrashTask } from "./crash";
import { painted, sleep, until } from "./frames";

type Open = (path: string, line?: number) => Promise<monaco.editor.ICodeEditor>;
interface Doing {
  task: CrashTask;
  open: Open;
}

const run = (command: string, ...args: unknown[]) => executeCommand(command, ...args);
const file = (path: string) => join(workspaceFolder()!, path);
const all = (selector: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(selector)].filter((element) => element.getBoundingClientRect().width > 0 && !element.closest("[data-leaving]"));
const one = (selector: string, within?: ParentNode) => all(selector, within)[0];
const box = (selector: string) => one(selector)?.getBoundingClientRect();
const there = (selector: string) => until(() => one(selector), `${selector} is there`);
/** Until everything is where it stays: a slow machine takes longer than the motion is meant to. What turns for ever does not count. */
const atRest = () => until(() => !document.getAnimations().some(({ playState, effect }) => playState === "running" && Number.isFinite(Number(effect?.getComputedTiming().endTime))), "nothing moves any more");

function check(holds: unknown, what: string, found?: unknown): asserts holds {
  if (!holds) throw new Error(`${what}${found === undefined ? "" : `: ${JSON.stringify(found)}`}`);
}
const same = (found: unknown, wanted: unknown, what: string) => check(JSON.stringify(found) === JSON.stringify(wanted), what, { found, wanted });

/** Whether a file can be edited now: its tab is there a moment before its editor. */
const isEdited = (path: string) => editors.activeCodeEditor()?.getModel()?.uri.fsPath === file(path);

/** Writes in a box as somebody does, and presses Enter. */
async function answer(input: HTMLInputElement, text: string, enter = true): Promise<void> {
  input.focus();
  input.value = text;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await painted();
  if (enter) sendKey(input, "Enter");
}
/** Presses a key in the window, for the keybindings. */
function press(key: string, modifiers: KeyboardEventInit, target: Element = document.activeElement ?? document.body): void {
  const event = new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, ...modifiers, bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(event, "keyCode", { value: key.toUpperCase().charCodeAt(0) });
  target.dispatchEvent(event);
}

// ---- The window (WB-1) ----

const PARTS = [
  { part: "activitybar", toggle: "workbench.action.toggleActivityBarVisibility" },
  { part: "sidebar", toggle: "workbench.action.toggleSidebarVisibility", sash: "vertical", size: "width", towards: 1 },
  { part: "panel", toggle: "workbench.action.togglePanel", sash: "horizontal", size: "height", towards: -1 },
  { part: "statusbar", toggle: "workbench.action.toggleStatusbarVisibility" },
] as const;

async function parts({ open }: Doing) {
  await open("src/files.ts");
  await run("workbench.view.explorer");
  await run("workbench.actions.view.problems");
  await sleep(500);
  const shown = () => ["activitybar", "sidebar", "editor", "panel", "statusbar"].filter((part) => box(`[data-part="${part}"]`));
  same(shown(), ["activitybar", "sidebar", "editor", "panel", "statusbar"], "Not every part is there");
  for (const { part, toggle, ...resizable } of PARTS) {
    const at = `[data-part="${part}"]`;
    const editor = () => box('[data-part="editor"]')!;
    const before = editor();
    await run(toggle);
    await until(() => !box(at), `${part} is hidden`);
    await sleep(300);
    await atRest();
    check(editor().width * editor().height > before.width * before.height, `The editor does not take the place of ${part}`);
    await run(toggle);
    await until(() => box(at), `${part} is shown again`);
    await sleep(300);
    await atRest();
    if (!("sash" in resizable)) continue;
    // With the mouse, as far as it goes: 60 pixels.
    const { size, towards } = resizable;
    const first = box(at)![size];
    const edge = () =>
      all(`.sash-${resizable.sash}`).find((one) => {
        const [line, place] = [one.getBoundingClientRect(), box(at)!];
        return size === "width" ? Math.abs(line.left - place.right) < 8 : Math.abs(line.top - place.top) < 8;
      });
    await until(edge, `${part} has something to drag`);
    const sash = edge()!;
    const { left, top } = sash.getBoundingClientRect();
    const pointer = (type: string, by: number) => sash.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: left + (size === "width" ? by : 0), clientY: top + (size === "height" ? by : 0) }));
    // Only a real pointer can be captured.
    sash.setPointerCapture = sash.releasePointerCapture = () => undefined;
    pointer("pointerdown", 0);
    pointer("pointermove", 60 * towards);
    pointer("pointerup", 60 * towards);
    await painted();
    check(Math.abs(box(at)![size] - first - 60) < 2, `${part} has not become larger`, { before: first, after: box(at)![size] });
  }
  return `${shown().length} parts are shown, hidden and shown again, and two of them resized`;
}

// ---- The editor (WB-4) ----

async function editor({ open }: Doing) {
  const write = (into: monaco.editor.ICodeEditor, text: string) => into.trigger("keyboard", "type", { text });
  const tabs = () => all(".tab").map((tab) => tab.textContent!.trim());
  await open("src/files.ts");
  await open("src/big.ts");
  same(tabs().length, 2, "Two files do not have two tabs");
  // Beside each other, and one above the other.
  await run("workbench.action.splitEditorRight");
  await run("workbench.action.splitEditorDown");
  await until(() => all(".editor-group").length === 3, "there are three groups");
  await sleep(300);
  const [first, second, third] = all(".editor-group").map((group) => group.getBoundingClientRect());
  check(second!.left >= first!.right - 1 && third!.top >= second!.bottom - 1 && Math.abs(third!.left - second!.left) < 2, "The groups are not beside and beneath each other", [first, second, third]);
  while (editors.groups.peek().length > 1) await run("workbench.action.closeGroup");

  const code = await open("scratch.ts");
  const model = code.getModel()!;
  const set = (text: string) => (model.setValue(text), code.setPosition({ lineNumber: 1, column: 1 }), code.focus());
  // Several cursors: one for each place with the same word.
  set("one two\none two\none two\n");
  for (let i = 0; i < 3; i++) await run("editor.action.addSelectionToNextFindMatch");
  same(code.getSelections()!.length, 3, "There are not three cursors");
  write(code, "1");
  same(model.getValue(), "1 two\n1 two\n1 two\n", "Not every cursor writes");

  // Find and replace with a regular expression, in the widget.
  set("a1 b22\nc333\n");
  await run("editor.action.startFindReplaceAction");
  await there(".find-widget.visible");
  const [find, replace] = all(".find-widget textarea") as HTMLTextAreaElement[];
  check(find && replace, "There are no boxes to find and replace");
  const regex = one('.find-widget .codicon-regex')!;
  if (regex.getAttribute("aria-checked") !== "true") regex.click();
  const put = (into: HTMLTextAreaElement, text: string) => (into.focus(), (into.value = text), into.dispatchEvent(new InputEvent("input", { bubbles: true })));
  put(find, "([a-z])(\\d+)");
  put(replace, "$2$1");
  await sleep(400);
  await run("editor.action.replaceAll");
  same(model.getValue(), "1a 22b\n333c\n", "It does not replace with a regular expression");
  await run("closeFindWidget");

  // Folding, and brackets that belong together.
  set("function f() {\n  if (true) {\n    f();\n  }\n}\nf();\n");
  await sleep(1500);
  const lines = () => all(".editor-group.active .view-line").length;
  const unfolded = lines();
  await run("editor.foldAll");
  await until(() => lines() < unfolded, "the function is folded");
  await run("editor.unfoldAll");
  await until(() => lines() === unfolded, "it is unfolded");
  code.setPosition({ lineNumber: 1, column: 14 });
  await until(() => one(".bracket-match"), "the brackets are marked");
  await run("editor.action.jumpToBracket");
  same([code.getPosition()!.lineNumber, code.getPosition()!.column], [5, 1], "It does not go to the other bracket");
  // A new line begins where the one before does, and one more within a block.
  set("function g() {");
  code.setPosition({ lineNumber: 1, column: 15 });
  write(code, "\n");
  write(code, "g();");
  same(model.getLineContent(2), `${" ".repeat(model.getOptions().indentSize)}g();`, "A new line is not indented");

  // Undo has no end: a step for each of a thousand changes, and back again.
  set("");
  for (let i = 0; i < 1000; i++) {
    // One character: a space after a word begins a step of its own.
    write(code, String(i % 10));
    code.pushUndoStop();
  }
  const written = model.getValue();
  for (let i = 0; i < 1000; i++) code.trigger("keyboard", "undo", null);
  same([written.length, model.getValue().length], [1000, 0], "Not everything is undone");
  for (let i = 0; i < 1000; i++) code.trigger("keyboard", "redo", null);
  check(model.getValue() === written, "Not everything is done again");
  code.setValue("");
  await run("workbench.action.files.save");
  return "tabs, splits, three cursors, replacing, folding, brackets, indentation, and 1000 changes undone";
}

// ---- Files (WB-2, WB-5) and finding them (WB-6) ----

async function files({ task, open }: Doing) {
  // By their names: the icon of a file from a font, as Seti's, is a letter of the row too.
  const rows = () => all('[role="tree"] [role="treeitem"] .explorer-label').map((label) => label.textContent!.trim());
  const row = (name: string) => until(() => rows().some((one) => one.startsWith(name)), `the Explorer has ${name}`);
  const gone = (name: string) => until(() => !rows().some((one) => one.startsWith(name)), `${name} is gone from the Explorer`);
  const select = async (path: string) => explorer.select([(await explorer.model!.reveal(file(path)))!]);
  await run("workbench.view.explorer");
  same(product.target?.kind, "folder", "The folder is not open as a workspace");
  await row("src");

  // Made, renamed, moved and deleted in the Explorer.
  await explorer.startNew(true, explorer.model!.root);
  await there(".explorer-input");
  await answer(one(".explorer-input") as HTMLInputElement, "made");
  await row("made");
  await select("made");
  await explorer.startNew(false);
  await there(".explorer-input");
  await answer(one(".explorer-input") as HTMLInputElement, "first.txt");
  await until(() => isEdited("made/first.txt"), "the new file is open");
  const opened = textFiles.byUri(editors.activeCodeEditor()!.getModel()!.uri.toString())!;
  opened.model.setValue("kept");
  await select("made/first.txt");
  explorer.startRename();
  await there(".explorer-input");
  await answer(one(".explorer-input") as HTMLInputElement, "second.txt");
  await row("second.txt");
  await explorer.drop([file("made/second.txt")], explorer.model!.find(file("src"))!, false);
  await until(() => isEdited("src/second.txt"), "the editor goes with its file");
  same(editors.activeCodeEditor()!.getModel()!.getValue(), "kept", "What was not saved is lost with the move");
  await run("workbench.action.files.save");
  same(await readTextFile(file("src/second.txt")), "kept", "The moved file was not saved");
  // For good, so that nothing of this is left in the user's trash.
  same(await deleteFiles([file("made")], false), [], "The folder was not deleted");
  await gone("made");

  // Changed by somebody else.
  const shown = await open("outside.txt");
  await ask(task, "outside");
  await row("from-outside.txt");
  await gone("goes-outside.txt");
  await until(() => shown.getModel()!.getValue() === "changed outside\n", "the open file has its new text");

  // Found by name, by command, by line and by symbol.
  const quick = async (command: string) => {
    void run(command);
    await there(".quick-input input");
    return one(".quick-input input") as HTMLInputElement;
  };
  const choices = () => all(".quick-input [role=option]").map((option) => option.textContent!);
  await answer(await quick("workbench.action.quickOpen"), "bigts", false);
  await until(() => choices()[0]?.includes("big.ts"), "the file is found by some of its letters");
  sendKey(document.activeElement!, "Enter");
  // It takes the focus a frame later, which would close a box that is open by then.
  await until(() => isEdited("src/big.ts") && !editors.activeGroup.peek().focusRequested, "the file is open");
  await answer(await quick("workbench.action.gotoLine"), ":42");
  await until(() => editors.activeCodeEditor()!.getPosition()!.lineNumber === 42, "the cursor is in line 42");
  await answer(await quick("workbench.action.quickOpen"), "@collect3", false);
  await until(() => choices().some((text) => text.includes("collect3")), "the symbol is found");
  sendKey(document.activeElement!, "Enter");
  await until(() => /function collect3\b/.test(editors.activeCodeEditor()!.getModel()!.getLineContent(editors.activeCodeEditor()!.getPosition()!.lineNumber)), "the cursor is at the symbol");
  await quick("workbench.action.showCommands");
  await until(() => currentQuickInput.peek()?.items.peek().length, "commands are listed");
  const listed = new Set(currentQuickInput.peek()!.items.peek().map(({ label }) => label));
  const missing = titledCommands().filter(({ title }) => ![...listed].some((label) => label.includes(title)));
  // Some are only there while what they are for is.
  check(listed.size > 300, "The palette has too few commands", { listed: listed.size, missing: missing.length });
  await run("workbench.action.closeQuickOpen");
  return `files are made, renamed, moved and deleted, changes from outside are seen, and ${listed.size} commands are listed`;
}

// ---- The terminal (WB-8) ----

async function terminal() {
  const first = await createTerminal();
  await sleep(2500);
  await run("workbench.action.terminal.focus");
  await run("workbench.action.terminal.split");
  await until(() => all(".terminal-pane").length === 2, "there are two panes");
  await sleep(1000);
  const [left, right] = all(".terminal-pane").map((pane) => pane.getBoundingClientRect());
  check(right!.left >= left!.right - 2 && Math.abs(left!.top - right!.top) < 2, "The panes are not beside each other", [left, right]);
  await run("workbench.action.terminal.new");
  await until(() => allTerminals.peek().length === 3 && all(".terminal-tab").length === 3, "there are three terminals");
  // PowerShell may lose a key that comes before its first prompt.
  await until(() => allTerminals.peek().every(({ integration }) => !integration.peek() || integration.peek()!.ready.peek()), "each shell has its prompt");
  await sleep(500);
  // Each is a shell of its own.
  const mark = isWindows() ? "Set-Content -Encoding ascii" : "echo";
  for (const [i, one] of allTerminals.peek().entries()) one.sendText(isWindows() ? `${mark} shell-${i}.txt $PID` : `${mark} $$ > shell-${i}.txt`, true);
  const numbers: string[] = [];
  for (let i = 0; i < 3; i++) {
    const path = file(`shell-${i}.txt`);
    for (let n = 0; n < 200 && !(await stat(path).then(({ size }) => size > 0, () => false)); n++) await sleep(100);
    numbers.push(((await readTextFile(path)) ?? "").trim());
  }
  check(new Set(numbers).size === 3 && numbers.every((number) => /^\d+$/.test(number)), "The terminals are not three shells", numbers);
  const { shell } = first;
  await run("workbench.action.terminal.killAll");
  await until(() => !allTerminals.peek().length, "the terminals are closed");
  return { shell: shell.peek(), text: "three terminals, two of them side by side, each with a shell of its own" };
}

// ---- Source control (WB-9) ----

async function git({ open }: Doing) {
  const code = await open("src/files.ts");
  await until(() => repositoryFor(file("src/files.ts")), "the repository is known");
  const repository = repositoryFor(file("src/files.ts"))!;
  code.executeEdits("features", [{ range: new monaco.Range(1, 1, 1, 1), text: "// looked at\n" }]);
  await run("workbench.action.files.save");
  await run("workbench.view.scm");
  const rows = () => all('[data-part="sidebar"] [role="treeitem"]').map((row) => row.textContent!.trim());
  await until(() => rows().some((row) => /files\.ts.*M$/.test(row)), "the view shows the changed file");
  // What changed, line by line.
  await run("git.openChange", monaco.Uri.file(file("src/files.ts")));
  await there(".monaco-diff-editor .line-insert, .monaco-diff-editor .insert-sign");
  // A picture is no text: what it was and what it is are side by side, and a large one is as small as its half needs.
  await run("git.openChange", monaco.Uri.file(file("drawn.png")));
  const pictures = () => all(".image-diff-side img") as HTMLImageElement[];
  await until(() => pictures().length === 2 && pictures().every(({ naturalWidth }) => naturalWidth), "both versions of the picture are there");
  const [before, after] = pictures();
  check(before!.naturalWidth === 32 && after!.naturalWidth > 32, "They are other pictures", pictures().map(({ naturalWidth }) => naturalWidth));
  const places = [before!, after!].map((picture) => [picture, picture.closest(".image-diff-side")!].map((element) => element.getBoundingClientRect()));
  const isInside = ([inner, outer]: DOMRect[]) => inner!.left >= outer!.left && inner!.right <= outer!.right && inner!.top >= outer!.top && inner!.bottom <= outer!.bottom;
  check(places.every(isInside) && places[0]![1]!.right <= places[1]![1]!.left, "The pictures are not in their halves", places);
  check(Math.abs(places[0]![1]!.width - places[1]![1]!.width) < 2, "The halves are not equal", places);
  await repository.stage(["src/files.ts"]);
  await until(() => repository.groups.peek().index.length === 1, "it is staged");
  await until(() => rows().some((row) => /^Staged Changes/.test(row)), "the view has the staged change");
  // Only this: something else has changed as well.
  check(await repository.commit("Looked at"), "It was not committed");
  check(await repository.createBranch("other"), "There is no new branch");
  await until(() => one('[data-part="statusbar"]')!.textContent!.includes("other"), "the status bar has the new branch");
  check(await repository.checkout("main"), "It does not switch back");
  await until(() => repository.head.peek().branch === "main", "the branch is main");

  // The commit is not on the remote yet: the Graph shows it, in the colours of the branch and of its upstream.
  const button = () => one('[data-part="sidebar"] .scm-commit');
  const subjects = () => all('[data-part="sidebar"] .scm-graph-item .scm-graph-subject').map((subject) => subject.textContent);
  const badges = () => all('[data-part="sidebar"] .scm-graph-badge');
  await until(() => subjects()[0] === "Outgoing Changes" && subjects()[1] === "Looked at" && badges().length === 2, "the Graph has what is to be pushed");
  same(
    badges().map((badge) => badge.textContent),
    ["main", "origin/main"],
    "The Graph has other badges",
  );
  const colours = badges().map((badge) => getComputedStyle(badge).backgroundColor);
  check(colours.every((colour) => /^rgb\(/.test(colour)) && colours[0] !== colours[1], "The badges are not in colour", colours);
  // A straight lane is no wider than nothing.
  const lanes = [...document.querySelectorAll('[data-part="sidebar"] .scm-graph-lanes path')].map((path) => getComputedStyle(path).stroke);
  check(lanes.length > 0 && lanes.every((stroke) => /^rgb\(/.test(stroke)), "The lanes are not in colour", lanes);
  // With something else changed, the button commits. The status bar syncs.
  check(/Commit/.test(button()?.textContent ?? ""), "The button does not commit", button()?.textContent);
  const sync = () => all('[data-part="statusbar"] .statusbar-item').find((item) => /0↓ 1↑/.test(item.textContent ?? ""));
  await until(sync, "the status bar has the commit to push");
  sync()!.click();
  await until(() => repository.head.peek().ahead === 0 && subjects()[0] === "Looked at", "the commit is pushed");
  return "a change is shown, compared, also that of a picture, staged and committed, the branch switched, and the commit shown in the Graph in colour and pushed";
}

// ---- Settings, keys and a project of VS Code's (WB-10 to WB-12) ----

async function settings({ task, open }: Doing) {
  const code = await open("src/files.ts");
  const indent = () => code.getModel()!.getOptions().tabSize;
  // `.vscode/settings.json` counts, over the user's.
  same([indent(), configuration.get("editor.tabSize")], [3, 3], "The workspace's settings do not count");
  await refreshLaunchChoices();
  check(launchChoices.peek().some(({ name }) => name === "Start the program"), "launch.json is not read", launchChoices.peek());
  check((await loadTasks()).tasks.some(({ label }) => label === "say hello"), "tasks.json is not read");
  await until(() => recommendations.peek().some(({ id }) => id.toLowerCase() === "nobody.nothing"), "extensions.json is read");
  await run("workbench.action.tasks.runTask", "say hello");
  for (let i = 0; i < 200 && !(await stat(file("task.txt")).then(({ size }) => size > 0, () => false)); i++) await sleep(100);
  check((await readTextFile(file("task.txt")))?.includes("hello"), "The task did not run");

  // In the settings screen, for the user.
  const screen = async (key: string) => {
    await run("workbench.action.openSettings2");
    await there(".setting-item");
    await answer(one(".settings-editor input, [data-part=editor] input[type=text], [data-part=editor] input[type=search]") as HTMLInputElement, key, false);
    await there(`.setting-item[data-key="${key}"]`);
    return one(`.setting-item[data-key="${key}"]`)!;
  };
  const key = "editor.formatOnPaste";
  const value = configuration.get<boolean>(key);
  (await screen(key)).querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
  await until(() => configuration.get(key) === !value, "the setting has changed");
  same(JSON.parse((await readTextFile(join(product.paths.userDir, "settings.json")))!)[key], !value, "The setting is not in the user's file");
  // As text, also when somebody else writes it. Nothing has to start again.
  const shown = await open("src/files.ts");
  check(shown.getOption(monaco.editor.EditorOption.lineNumbers).renderType !== 0, "There are no line numbers");
  await ask(task, "settings");
  await until(() => shown.getOption(monaco.editor.EditorOption.lineNumbers).renderType === 0, "the new setting applies");
  await until(() => shown.getModel()!.getOptions().tabSize === 5, "the workspace's new setting applies");

  // A key that VS Code has, and the same for something else.
  shown.focus();
  const palette = { shiftKey: true, [isMac() ? "metaKey" : "ctrlKey"]: true };
  press("p", palette, document.body);
  await there(".quick-input input");
  await run("workbench.action.closeQuickOpen");
  await ask(task, "keys");
  await sleep(1000);
  const visible = !!box('[data-part="sidebar"]');
  press("p", palette, document.body);
  await until(() => !!box('[data-part="sidebar"]') !== visible, "the key does what the user wants now");
  check(!one(".quick-input input"), "The key still does what it did");
  return ".vscode has a say, settings change in the screen and as text at once, and a key does something else";
}

// ---- The looks (TH-4) ----

/** How light a colour is, from 0 to 1. */
function lightness(colour: string): number {
  const [r = 0, g = 0, b = 0] = (colour.match(/[\d.]+/g) ?? []).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / (colour.startsWith("color(") ? 1 : 255);
}
/** What is behind an element: the first thing around it that is not seen through. */
function behind(element: Element): string {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at);
    if (!/^transparent$|, 0\)$|\/ 0\)$/.test(backgroundColor)) return backgroundColor;
  }
  throw new Error("There is nothing behind it.");
}

async function looks({ task, open }: Doing) {
  await installFromVsix(`${task.result}.looks.vsix`);
  await open("src/files.ts");
  await run("workbench.view.explorer");
  await createTerminal();
  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  const thread = agents.create("scripted", workspaceFolder()!);
  await thread.submit([{ type: "text", text: "say hello" }]);
  showThread(thread);
  openThreads();
  showThread(thread);
  const page = async () => lightness(String(await run("looks.background")));
  const at = async (selector: string) => (await there(selector), lightness(behind(one(selector)!)));
  // Without the status bar: it is violet in both of the app's own themes.
  const surfaces: Record<string, () => Promise<number>> = {
    "the activity bar": () => at('[data-part="activitybar"]'),
    "the side bar": () => at('[data-part="sidebar"]'),
    "the tabs": () => at(".tab.active"),
    "the panel": () => at('[data-part="panel"]'),
    "the terminal": async () => lightness(hex((allTerminals.peek()[0] as unknown as { xterm: { options: { theme: { background: string } } } }).xterm.options.theme.background)),
    "the Agents view": () => at(".agent-transcript"),
    "the editor": async () => (await open("src/files.ts"), at(".editor-group.active .monaco-editor .view-lines")),
    "the Harness": async () => (openHarness(), at(".harness")),
    "Settings": async () => (await run("workbench.action.openSettings2"), at(".setting-item")),
    "the palette": async () => {
      void run("workbench.action.showCommands");
      const found = await at(".quick-input input");
      await run("workbench.action.closeQuickOpen");
      return found;
    },
    "a notification": async () => {
      notifications.info("A test");
      const found = await at(".notification");
      await run("notifications.clearAll");
      return found;
    },
    "a page of an extension": page,
    // The system draws its dialogs as it says here.
    "dialogs of the system": async () => (matchMedia("(prefers-color-scheme: dark)").matches ? 0 : 1),
    "the splash screen": async () => {
      const screen = document.body.appendChild(Object.assign(document.createElement("div"), { id: "splash" }));
      const found = lightness(behind(screen));
      screen.remove();
      return found;
    },
  };
  const times: number[] = [];
  for (const mode of ["light", "dark", "light"] as const) {
    const before = performance.now();
    await run(`twominal.appearance.use${mode === "dark" ? "Dark" : "Light"}`);
    await until(() => (lightness(behind(one('[data-part="sidebar"]')!)) < 0.5) === (mode === "dark"), `the window is ${mode}`);
    times.push(Math.round(performance.now() - before));
    await sleep(800);
    for (const [name, look] of Object.entries(surfaces)) {
      const found = await look();
      check(mode === "dark" ? found < 0.35 : found > 0.65, `In ${mode}, ${name} has another colour`, found);
    }
  }
  // A second is meant for a user's computer. GitHub's need most of it for the same.
  check(Math.max(...times) < (task.slow ? 5000 : 1000), "It takes too long, in milliseconds", times);
  return `${Object.keys(surfaces).length} places follow the appearance, after at most ${Math.max(...times)} ms`;
}
const hex = (colour: string) => (/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.test(colour) ? `rgb(${[1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)).join(", ")})` : colour);

// ---- Ligatures (FNT-1, FNT-2, FNT-4) ----

const LINE = "const f = (a) => a !== 1 && a >= 0;";

async function fonts({ open }: Doing) {
  // Does the font that an element has, with the features that it has, join the characters?
  const joins = (element: Element, text = "=>") => {
    const { fontFamily, fontFeatureSettings } = getComputedStyle(element);
    return joinedCells(fontFamily, fontFeatureSettings, text).some(Boolean);
  };
  const ligatures = (on: boolean, key = "editor.fontLigatures") => configuration.update(key, on, "user").then(() => sleep(500));
  const code = await open("ligatures.ts");
  same(code.getModel()!.getLineContent(1), LINE, "The line is another one");
  const line = () => one(".editor-group.active .view-line")!;
  check(fontFamilies(getComputedStyle(line()).fontFamily)[0] === "Cascadia Code", "The font is another one", getComputedStyle(line()).fontFamily);
  /** Where each character is drawn, and where the cursor would be. */
  const places = () => {
    const found: number[] = [];
    const walker = document.createTreeWalker(line(), NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (let i = 0; i < node.textContent!.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        found.push(range.getBoundingClientRect().left);
      }
    return { drawn: found, cursor: [...LINE].map((_, i) => code.getScrolledVisiblePosition({ lineNumber: 1, column: i + 1 })!.left) };
  };
  const steps = async () => {
    const found: string[] = [];
    code.setPosition({ lineNumber: 1, column: 1 });
    code.focus();
    for (let i = 0; i < LINE.length; i++) {
      await run("cursorRightSelect");
      found.push(code.getModel()!.getValueInRange(code.getSelection()!));
      await run("cursorRight");
    }
    return found.join("");
  };
  check(joins(line()), "The editor has no ligatures");
  const withThem = places();
  same(withThem.drawn.length, LINE.length, "Not every character can be found");
  same(await steps(), LINE, "The cursor does not stop at every character");
  await ligatures(false);
  check(!joins(line()), "The editor still has ligatures");
  const offered = fontFeatures("Cascadia Code");
  check(["zero", "ss19"].every((tag) => offered.includes(tag)), "What the font can do is not found", offered);
  const without = places();
  const off = [...withThem.drawn.map((x, i) => x - without.drawn[i]!), ...withThem.cursor.map((x, i) => x - without.cursor[i]!)].map(Math.abs);
  check(Math.max(...off) < 1, "With ligatures something is elsewhere, in pixels", Math.max(...off));
  await ligatures(true);

  // In the terminal: what it draws as one.
  const shell = await createTerminal();
  await sleep(2500);
  shell.sendText(isWindows() ? `Write-Output '${LINE}'` : `echo '${LINE}'`, true);
  const { xterm } = shell as unknown as { xterm: { buffer: { active: { length: number; getLine(y: number): { translateToString(trim: boolean): string } | undefined } }; _core: { _characterJoinerService: { getJoinedCharacters(row: number): [number, number][] } } } };
  const row = () => Array.from({ length: xterm.buffer.active.length }, (_, y) => y).find((y) => xterm.buffer.active.getLine(y)!.translateToString(true) === LINE);
  await until(() => row() !== undefined, "the terminal shows the line");
  const joined = () => xterm._core._characterJoinerService.getJoinedCharacters(row()!).map(([from, to]) => LINE.slice(from, to));
  same(joined(), ["=>", "!==", "&&", ">="], "The terminal joins other characters");
  // A switch of its own.
  await ligatures(false, "terminal.integrated.fontLigatures.enabled");
  same([joined(), joins(line())], [[], true], "The switch for the terminal does not only count there");
  await ligatures(true, "terminal.integrated.fontLigatures.enabled");

  // In what an agent writes and in the diff of what it changes, and in the editor's diff.
  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  const thread = agents.create("scripted", workspaceFolder()!);
  showThread(thread);
  void thread.submit([{ type: "text", text: `say \`a => b\`\nwrite ligatures.ts ${LINE.replace("1", "2")}` }]);
  await until(() => thread.status.peek() === "permission", "the agent asks", 60_000);
  for (const [where, selector] of [["a transcript", ".agent-transcript code"], ["a diff of an agent", ".agent-diff-text"]] as const) {
    await there(selector);
    check(joins(one(selector)!), `${where} has no ligatures`);
  }
  thread.pending.peek()[0]!.answer({ type: "reject" });
  code.executeEdits("features", [{ range: new monaco.Range(1, 12, 1, 13), text: "b" }]);
  await run("workbench.action.files.save");
  await until(() => repositoryFor(file("ligatures.ts"))?.groups.peek().workingTree.length, "Git has the change");
  await run("git.openChange", monaco.Uri.file(file("ligatures.ts")));
  await there(".monaco-diff-editor .view-line");
  check(all(".monaco-diff-editor .view-line").every((one) => joins(one)), "The editor's diff has no ligatures");
  return "ligatures are drawn in the editor, the terminal, a transcript and diffs, and nothing is elsewhere for them";
}

// ---- Motion (ANI-1 to ANI-3) ----

async function motion({ open }: Doing) {
  await open("src/files.ts");
  await open("src/changed.ts");
  await open("src/big.ts");
  await run("workbench.view.explorer");
  await run("workbench.actions.view.problems");
  await sleep(1500);
  const changes: [what: string, act: () => unknown, where: string][] = [
    ["closing the side bar", () => run("workbench.action.toggleSidebarVisibility"), ".part-sidebar"],
    ["opening the side bar", () => run("workbench.action.toggleSidebarVisibility"), ".part-sidebar"],
    ["closing the panel", () => run("workbench.action.togglePanel"), ".part-panel"],
    ["opening the panel", () => run("workbench.action.togglePanel"), ".part-panel"],
    ["switching tabs", () => run("workbench.action.previousEditor"), ".tab"],
    ["reordering tabs", () => run("workbench.action.moveEditorLeftInGroup"), ".tab"],
    ["creating a split", () => run("workbench.action.splitEditorRight"), ".editor-group"],
    ["closing a split", () => run("workbench.action.closeGroup"), ".motion-cover"],
    ["opening the palette", () => void run("workbench.action.showCommands"), ".quick-input"],
    ["a notification", () => (void run("workbench.action.closeQuickOpen"), notifications.info("A test")), ".notification"],
    // To the one that is not in use: the system may have either.
    ["switching the appearance", () => run(currentSlot.peek() === "dark" ? "twominal.appearance.useLight" : "twominal.appearance.useDark"), ".motion-cover"],
  ];
  /**
   * Whether something moves there, in the frames after `act`. While nothing
   * does, it goes on looking: the appearance comes from the system, on a slow
   * machine after many frames. How long that may take is for `looks` to say.
   */
  const moves = async (act: () => unknown, where: string) => {
    const seen = new Set<string>();
    const note = (target: Element) => seen.add(target.closest(where) || target.querySelector(where) ? where : target.className);
    // What starts counts as well: between two frames of a slow machine it may be over.
    const { animate } = Element.prototype;
    Element.prototype.animate = function (...how) {
      note(this);
      return animate.apply(this, how);
    };
    try {
      void act();
      for (let i = 0, last = performance.now() + 10_000; i < 12 || (!seen.has(where) && performance.now() < last); i++) {
        await painted();
        for (const animation of document.getAnimations()) {
          const { target } = animation.effect as KeyframeEffect;
          if (animation.playState === "running" && target && !/infinite/i.test(String(animation.effect!.getTiming().iterations))) note(target);
        }
      }
    } finally {
      Element.prototype.animate = animate;
    }
    await sleep(400);
    return seen;
  };
  for (const [what, act, where] of changes) {
    const seen = await moves(act, where);
    check(seen.has(where), `Nothing moves for ${what}`, [...seen]);
  }
  await run("twominal.appearance.useDark");
  await run("notifications.clearAll");

  // Scrolling has a smooth way, which can be switched (ANI-2).
  const code = await open("src/big.ts");
  const scrolled = async () => {
    code.setScrollTop(0);
    await sleep(400);
    code.setScrollTop(4000, monaco.editor.ScrollType.Smooth);
    const seen = new Set<number>();
    for (let i = 0; i < 15; i++) (await painted(), seen.add(code.getScrollTop()));
    return [...seen];
  };
  await configuration.update("editor.smoothScrolling", true, "user");
  await sleep(300);
  // A slow machine draws few frames in its 125 ms, and now and then none.
  const onTheWay = (tops: readonly number[]) => tops.some((top) => top > 0 && top < 4000);
  let steps = await scrolled();
  for (let i = 0; i < 4 && !onTheWay(steps); i++) steps = await scrolled();
  check(onTheWay(steps), "Smooth scrolling has no steps", steps);
  await configuration.update("editor.smoothScrolling", false, "user");
  await sleep(300);
  const jump = await scrolled();
  check(jump.length === 1, "Scrolling has steps without the setting", jump);
  // And so has the caret.
  for (const value of ["on", "off"] as const) {
    await configuration.update("editor.cursorSmoothCaretAnimation", value, "user");
    // Not with `one`: a caret may have no width.
    const caret = () => document.querySelector(".editor-group.active .monaco-editor .cursors-layer > .cursor");
    const glides = () => parseFloat(getComputedStyle(caret() ?? document.body).transitionDuration) > 0;
    check(caret(), "There is no caret");
    await until(() => glides() === (value === "on"), `the caret ${value === "on" ? "glides" : "jumps"}`);
  }

  // What an agent says comes bit by bit, and each of its states has a shape of its own (ANI-3).
  const agents = agentHost();
  await until(() => agents.catalog.entry("scripted"), "the agent is known");
  const thread = agents.create("scripted", workspaceFolder()!);
  showThread(thread);
  const shapes: Record<string, string> = {};
  /** The sign that is drawn for a state: the character of the icon's font, and whether it moves. */
  const note = async (state: string) => {
    await until(() => thread.status.peek() === state && one(`[data-part="auxiliarybar"] .agent-status-${state}`), `the state is ${state}`);
    const sign = one(`[data-part="auxiliarybar"] .agent-status-${state}`)!;
    shapes[state] = getComputedStyle(sign, "::before").content;
    return sign.getAnimations({ subtree: true }).length > 0;
  };
  void thread.submit([{ type: "text", text: "stream 4\nwrite made.txt Hello" }]);
  check(await note("busy"), "The sign of an agent at work does not move");
  const lengths = new Set<number>();
  for (const last = Date.now() + 2500; Date.now() < last; await painted()) lengths.add(one(".agent-transcript")?.textContent?.length ?? 0);
  check(lengths.size > 20, "The text does not come bit by bit", lengths.size);
  check(await note("permission"), "The sign of an agent that asks does not move");
  thread.pending.peek()[0]!.answer({ type: "reject" });
  await note("idle");
  same(new Set(Object.values(shapes)).size, 3, "Two states have the same sign");

  // And with motion off, nothing of it moves.
  await configuration.update("twominal.motion.level", "off", "user");
  await until(() => motionLevel.peek() === "off", "motion is off");
  same([...(await moves(() => run("workbench.action.toggleSidebarVisibility"), ".part-sidebar"))], [], "Something moves with motion off");
  return `${changes.length} changes are animated, text streams in ${lengths.size} steps, and each state has its own sign`;
}

// ---- The next start (WB-16, TH-7) ----

async function leave({ task, open }: Doing) {
  // It brings a theme, "Quiet", in which the editor is a light red.
  await installFromVsix(`${task.result}.looks.vsix`);
  await open("src/files.ts");
  const code = await open("src/changed.ts", 20);
  await run("workbench.action.splitEditorRight");
  await open("src/big.ts", 300);
  code.getModel()!.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "// not saved\n" }]);
  await run("twominal.appearance.useLight");
  await configuration.update(SLOT_SETTINGS.light, "Quiet", "user");
  await until(() => now().colour === "rgb(255, 238, 238)", "the theme is used");
  // One from here, and one as `twc` asks for it while the app runs.
  await run("workbench.action.newWindow");
  await ask(task, "folder");
  await sleep(4000);
  return now();
}
function now() {
  return {
    groups: editors.groups.peek().map((group) => group.editors.peek().map(({ input }) => inputPath(input)!.split(/[\\/]/).at(-1))),
    line: editors.activeCodeEditor()?.getPosition()?.lineNumber,
    unsaved: textFiles.files.peek().filter(({ dirty }) => dirty.peek()).map(({ model }) => model.getLineContent(1)),
    colour: behind(one(".editor-group.active .monaco-editor .view-lines")!),
    mode: configuration.get("twominal.appearance.mode"),
  };
}

// ---- PDFs (WB-17) ----

/** How many pixels of what is drawn in an element are as wanted. */
function pixels(canvas: HTMLCanvasElement, wanted: (red: number, green: number, blue: number) => boolean): number {
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 128 && wanted(data[i]!, data[i + 1]!, data[i + 2]!)) count++;
  return count;
}

async function pdf({ task }: Doing) {
  const show = async (name: string, options: Parameters<typeof editors.openFile>[1] = {}) => {
    const { input } = await editors.openFile(file(name), { preview: false, ...options });
    check(input instanceof PdfInput, `${name} does not open in the PDF viewer`, input.kind);
    await until(() => input.pages.peek(), `the pages of ${name} are there`);
    await until(() => one(".page .textLayer .endOfContent", input.element!), `the first page of ${name} is drawn`).catch(async (error: Error) => {
      // A window that nobody can see draws nothing.
      const frame = await Promise.race([painted().then(() => "frames"), sleep(1000).then(() => "no frames")]);
      const page = input.element!.querySelector(".page");
      throw new Error(`${error.message} ${JSON.stringify([frame, document.visibilityState, document.hasFocus(), page?.className, page?.innerHTML.slice(0, 400)])}`);
    });
    return input;
  };
  const view = (input: PdfInput) => input.element!;
  const word = (input: PdfInput, text: string) => all(".textLayer span", view(input)).find((span) => span.textContent!.includes(text));

  // A font that is not in the file, its characters by a table, and a picture that a program in WebAssembly decodes.
  const exotic = await show("exotic.pdf");
  const paper = one(".canvasWrapper canvas", view(exotic)) as HTMLCanvasElement;
  const red = pixels(paper, (r, g, b) => r > 150 && g < 80 && b < 80) / (paper.width * paper.height);
  check(Math.abs(red - (100 * 100) / (612 * 792)) < 0.001, "The picture in JPEG 2000 is not drawn", red);
  check(word(exotic, "你好"), "The Chinese text is not there");
  await run("workbench.action.closeActiveEditor");

  const spec = await show("spec.pdf");
  same(spec.pages.peek()!.count, 60, "Not all pages are there");
  // The outline, and all pages in small.
  await run("twominal.pdf.showOutline");
  const chapter = () => all('.pdf-pane [role="treeitem"]', view(spec)).find((row) => row.textContent!.includes("Chapter 3"));
  await until(chapter, "the outline is there");
  (chapter()!.firstElementChild ?? chapter()!).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await until(() => spec.pages.peek()!.page.peek() === 41, "the outline leads to page 41");
  await run("twominal.pdf.showPages");
  await until(() => all(".pdf-small-picture canvas", view(spec)).length >= 3, "the pages are there in small");
  same(one(".pdf-small-page.active", view(spec))?.textContent, "41", "Another page is marked");
  await run("twominal.pdf.togglePane");
  // Finding, over pages that were not drawn yet.
  await run("actions.find");
  await there(".pdf-find input");
  await answer(one(".pdf-find input") as HTMLInputElement, "needle", false);
  const results = () => one(".pdf-find .terminal-find-results", view(spec))?.textContent;
  // From the page on that the user is on, and then from the start.
  await until(() => results() === "3 of 3" && spec.pages.peek()!.page.peek() === 50, "the one on page 50 is found");
  await run("twominal.pdf.findNext");
  const found = 5;
  await until(() => results() === "1 of 3" && spec.pages.peek()!.page.peek() === found && one(".textLayer .highlight.selected", view(spec)), "the one on page 5 is shown");
  await run("twominal.pdf.hideFind");
  // Selecting for an agent.
  const span = word(spec, "needle")!;
  document.getSelection()!.selectAllChildren(span);
  await until(() => spec.selection(), "something is selected");
  same(labelOf(selectionAttachment()!), `spec.pdf, p. ${found}`, "An agent would get something else");
  // Zooming.
  const { width } = one(".page", view(spec))!.getBoundingClientRect();
  spec.focus();
  await run("twominal.pdf.zoomIn");
  await until(() => one(".page", view(spec))!.getBoundingClientRect().width > width, "the pages are larger");
  await run("twominal.pdf.fitWidth");

  // Another program writes the file: it is read again, and the user stays where they are.
  await until(() => spec.pages.peek()!.page.peek() === found, "the page is the same");
  await ask(task, "pdf");
  await until(() => spec.pages.peek()?.count === 61, "the new pages are there");
  await until(() => spec.pages.peek()!.page.peek() === found, "it is on the page that it was on");

  // Two copies of a form next to each other: their fields have the same ids.
  await run("workbench.action.closeAllEditors");
  const form = await show("form.pdf");
  await run("workbench.action.splitEditorRight");
  const copy = await show("copy.pdf");
  const fields = (input: PdfInput) => all("[data-element-id]", view(input)) as (HTMLInputElement | HTMLSelectElement)[];
  const values = (input: PdfInput) => fields(input).map((field) => ("checked" in field && ["checkbox", "radio"].includes(field.type) ? field.checked : field.value));
  await until(() => fields(form).length === 9 && fields(copy).length === 9, "both forms have their fields");
  const before = values(copy);
  const named = (input: PdfInput, name: string) => fields(input).filter((field) => field.name === name);
  const type = (field: Element, text: string) => {
    (field as HTMLInputElement).focus();
    (field as HTMLInputElement).value = text;
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  type(named(form, "name")[0]!, "Ann Example");
  type(named(form, "twice")[0]!, "both");
  same(named(form, "twice").map(({ value }) => value), ["both", "both"], "A field in two places has two values");
  named(form, "agree")[0]!.click();
  named(form, "colour")[1]!.click();
  same(values(copy), before, "Filling in one form has changed the other one");
  const filled = values(form);
  editors.setActiveGroup(editors.groups.peek()[0]!);
  form.focus();
  await run("undo");
  await until(() => (named(form, "colour")[0] as HTMLInputElement).checked, "the choice is undone");
  check(!(named(form, "colour")[1] as HTMLInputElement).checked, "Two choices are ticked");
  await run("redo");
  await until(() => (named(form, "colour")[1] as HTMLInputElement).checked, "the choice is there again");
  same(values(form), filled, "Redo gives something else");
  same(values(copy), before, "Undo has changed the other form");
  check(isDirty(form) && !isDirty(copy), "Another file has changes");
  // The other form, too, by a click into it and one in the first one.
  named(copy, "agree")[0]!.click();
  same(values(form), filled, "Filling in the other form has changed the first one");
  editors.setActiveGroup(editors.groups.peek()[0]!);
  await run("workbench.action.files.save");
  await until(() => !isDirty(form), "the form is saved");
  return `60 pages with an outline, finding, selecting, reading again, and two forms`;
}

// ---- Videos (WB-18) ----

/** The keys of the player that are tried, with their codes and numbers. */
const PLAYER_KEYS = { " ": ["Space", 32], ".": ["Period", 190], ",": ["Comma", 188], ArrowRight: ["ArrowRight", 39], Home: ["Home", 36], f: ["KeyF", 70], Escape: ["Escape", 27] } as const;
/** The clips have a colour for each second. Nearly, as they are compressed. */
const COLOURS = ["black", "blue", "lime", "cyan", "red", "magenta", "yellow", "white"];

async function video({ task, open }: Doing) {
  const show = async (name: string) => {
    const { input } = await editors.openFile(file(name), { preview: false });
    check(input instanceof VideoInput, `${name} does not open in the player`, input.kind);
    await until(() => input.player.ready.peek() || input.player.problem.peek(), `${name} is loaded`);
    return input;
  };
  const key = (name: keyof typeof PLAYER_KEYS) => {
    const [code, keyCode] = PLAYER_KEYS[name];
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: name, code, keyCode, bubbles: true, cancelable: true, composed: true }));
  };
  /** The colour in the middle of what an agent would get. */
  const colour = async () => {
    const frame = await frameAttachment();
    check(frame?.kind === "frame", "There is no picture for an agent");
    const picture = new Image();
    picture.src = `data:${frame.mimeType};base64,${frame.data}`;
    await picture.decode();
    const canvas = new OffscreenCanvas(picture.width, picture.height).getContext("2d")!;
    canvas.drawImage(picture, 0, 0);
    const [red, green, blue] = canvas.getImageData(picture.width / 2, picture.height / 2, 1, 1).data;
    return COLOURS[(red! > 128 ? 4 : 0) + (green! > 128 ? 2 : 0) + (blue! > 128 ? 1 : 0)];
  };
  const isAt = (input: VideoInput, from: number, to: number, what: string) => check(input.player.time.peek() >= from && input.player.time.peek() < to, what, input.player.time.peek());

  // All kinds, and to the right picture in each. From one second to the next is one picture.
  for (const [name, seconds] of [["clip.webm", 3], ["clip.mov", 6], ["clip.m4v", 6], ["clip.mp4", 6]] as const) {
    const input = await show(name);
    const { player } = input;
    check(player.ready.peek() && !player.noPicture.peek(), `${name} cannot be played`, player.problem.peek());
    check(Math.abs(player.duration.peek() - seconds) < 0.15, `${name} has another length`, player.duration.peek());
    same(await colour(), "red", `${name} does not begin with its first picture`);
    await player.goTo(1.95);
    same(await colour(), "lime", `${name} shows another picture at 1.95 seconds`);
    await player.step(1);
    same(await colour(), "blue", `The next picture of ${name} is another`);
    isAt(input, 2, 2.1, `The next picture of ${name} is not the next one`);
    await player.step(-1);
    same(await colour(), "lime", `The picture before in ${name} is another`);
    isAt(input, 1.9, 2, `The picture before in ${name} is not the one before`);
  }

  // The first picture lasts two seconds, and the others a tenth of one: none is left out.
  const screen = (await show("screen.mp4")).player;
  for (const [by, colours] of [[1, ["lime", "blue", "yellow", "magenta", "cyan", "white"]], [-1, ["cyan", "magenta", "yellow", "blue", "lime", "red"]]] as const) {
    for (const wanted of colours) {
      await screen.step(by);
      same(await colour(), wanted, "A picture is left out");
    }
  }

  // With the keys.
  const input = await show("clip.mp4");
  const { player } = input;
  player.set({ muted: true });
  input.focus();
  await until(() => document.activeElement?.matches(".video-area"), "the picture has the focus");
  key("Home");
  await until(() => player.time.peek() === 0, "Home goes to the start");
  key(" ");
  await until(() => player.isPlaying.peek() && player.time.peek() > 1.2, "it plays");
  key(" ");
  await until(() => !player.isPlaying.peek(), "it stops");
  const stopped = player.time.peek();
  await sleep(300);
  check(Math.abs(player.time.peek() - stopped) < 0.15, "It goes on after it was stopped", [stopped, player.time.peek()]);
  await player.goTo(2.95);
  key(".");
  await until(() => player.time.peek() >= 3, "the key goes to the next picture");
  same(await colour(), "yellow", "The key goes to another picture");
  await sleep(200);
  key(",");
  await until(() => player.time.peek() < 3, "the key goes to the picture before");
  const frame = (await frameAttachment())!;
  same(labelOf(frame), "clip.mp4, 0:02.9", "An agent would get something else");
  same(partsOf(frame).map((part) => part.type), ["image", "link"], "An agent does not get the time");

  // Another tab, and back.
  await player.goTo(2.5);
  await open("src/files.ts");
  await until(() => !player.ready.peek(), "it lets go of the file");
  await show("clip.mp4");
  same([player.time.peek(), await colour()], [2.5, "blue"], "It is not where it was");

  // Another program makes the file again.
  await ask(task, "video");
  await until(() => player.duration.peek() > 7.5, "the new video is there");
  same([player.time.peek(), await colour()], [2.5, "white"], "It shows another picture of the new video");
  same(all(".video-area video").length, 1, "The old one is still there");

  // The whole screen.
  input.focus();
  key("f");
  await until(() => fullScreen.peek(), "the window fills the screen");
  await sleep(1000);
  const { width, height } = box(".video-view.full")!;
  same([width, height], [innerWidth, innerHeight], "The video does not fill the window");
  const corners = [[2, 2], [innerWidth - 3, 2], [2, innerHeight - 3], [innerWidth - 3, innerHeight - 3], [2, innerHeight / 2]] as const;
  for (const [x, y] of corners) check(document.elementFromPoint(x, y)?.closest(".video-view.full"), "Something lies over the video", [x, y, document.elementFromPoint(x, y)?.className]);
  key("Escape");
  await until(() => !fullScreen.peek() && !one(".video-view.full"), "Escape leaves the full screen");
  check(player.ready.peek() && one(".video-toolbar"), "The player is not there after that");

  const junk = await show("junk.mp4");
  same(junk.player.problem.peek(), { kind: "format" }, "It is not said that a file cannot be played");
  same(all(".video-message button").length, 2, "There is nothing to do about it");
  await run("twominal.video.openAsText");
  await until(() => editors.activeCodeEditor()?.getModel()?.getValue().includes("This is no video."), "it is there as a text");
  return "four kinds of files, from picture to picture, the keys, a file that is made again, and full screen";
}

const SCENARIOS: Record<string, (doing: Doing) => unknown> = {
  parts,
  editor,
  files,
  terminal,
  git,
  settings,
  looks,
  fonts,
  motion,
  leave,
  pdf,
  video,
  back: () => sleep(1500).then(now),
};

/** Does what the folder's `perf.json` says. */
export async function features(task: CrashTask, open: Open, say: (result: object) => Promise<unknown>): Promise<void> {
  try {
    // Extensions come after the window.
    await sleep(2000);
    await say({ result: await SCENARIOS[task.scenario.replace("features-", "")]!({ task, open }) });
    if (task.scenario === "features-leave") await appQuit();
  } catch (error) {
    await say({ error: error instanceof Error ? `${error.message}\n${error.stack}` : String(error) });
  }
}
