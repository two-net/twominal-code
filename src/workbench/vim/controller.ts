// Vim mode on the workbench's editors (SRS VIM-1, VIM-2, VIM-7 to VIM-9).
// One controller for each editor takes its keys, gives them to the mappings
// and then to the engine, and shows the mode in the cursor. This module brings
// the engine with it, so only vimContribution.ts imports it, when Vim mode is on.

import { signal } from "@preact/signals";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { ICodeEditorService } from "monaco-editor/editor/browser/services/codeEditorService";
import { ILanguageFeaturesService } from "monaco-editor/editor/common/services/languageFeatures";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { t } from "../../base/l10n";
import { isMac } from "../../base/os";
import { monaco } from "../../editor-core/monaco";
import { settings } from "../../editor-core/settings";
import { VimAdapter, type Pos } from "../../editor-core/vim/adapter";
import { addKeyCommand, Vim } from "../../editor-core/vim/engine";
import { contextValue, createEditorKey } from "../../editor-core/vim/internals";
import { enterVim, feedKeys, forgetCommand, keyOf, leaveVim, pressKey, toNormalMode } from "../../editor-core/vim/keys";
import "../../editor-core/vim/surround";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { editors } from "../editor/editors";
import { jumping, recordJump } from "../editor/history";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { keybindingService } from "../services";
import { installClipboard, withClipboard } from "./clipboard";
import { showCommandLine } from "./commandLine";
import { defaultKeymap } from "./defaultKeymap";
import { defineExCommands } from "./exCommands";
import { KeyMatcher, readKeymap, type Action, type Keymap, type MappedCommand, type Mapping } from "./keymap";
import { handlesKey, VIM_KEYMAP, VIM_LEADER, VIM_TIMEOUT } from "./vimMode";

/** How long a formatter may hold back the keys typed after `=`. */
const FORMAT_TIMEOUT = 5000;
const NONE: readonly Mapping[] = [];
const MODE_CLASSES = ["vim-normal", "vim-visual", "vim-insert", "vim-replace", "vim-operator"];

/** Changes with every mode, pending key and recording, for the status bar. */
export const statusTick = signal(0);

let keymap: Keymap = readKeymap(defaultKeymap, undefined, "\\").keymap;

/** What a key that Vim leaves alone does in Insert mode, for keys that had to wait. */
const EDITING_KEYS: Record<string, string> = {
  "<BS>": "deleteLeft", "<Del>": "deleteRight", "<Tab>": "tab",
  "<Left>": "cursorLeft", "<Right>": "cursorRight", "<Up>": "cursorUp", "<Down>": "cursorDown",
  "<Home>": "cursorHome", "<End>": "cursorEnd",
};

const toPosition = ({ line, ch }: Pos): monaco.IPosition => ({ lineNumber: line + 1, column: ch + 1 });

const report = (what: string) => (err: unknown) => mainLog.error(`Vim mode: ${what}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);

export class VimController {
  cm: VimAdapter | undefined;
  private readonly adapters = new WeakMap<monaco.editor.ITextModel, VimAdapter>();
  private readonly disposables: monaco.IDisposable[];
  private readonly matcher: KeyMatcher;
  private readonly visualCursor: monaco.editor.IEditorDecorationsCollection;
  private readonly modeKey: monaco.editor.IContextKey<string>;
  private hideCommandLine: (() => void) | undefined;
  /** What an input method has composed outside Insert mode. */
  private composed: string | undefined;
  /** The last key that neither Vim nor a mapping took; Monaco then types it. */
  private passed: string | undefined;
  private mouseDown = false;
  /** The find widget has selected its match. */
  private found = false;
  private clipScheduled = false;

  constructor(readonly editor: monaco.editor.ICodeEditor) {
    this.visualCursor = editor.createDecorationsCollection();
    this.modeKey = createEditorKey(editor, "vim.mode");
    this.matcher = new KeyMatcher({
      mappings: () => this.mappings(),
      timeout: () => configuration.get<number>(VIM_TIMEOUT) ?? 1000,
      press: (key) => inOrder((c) => void c.press(key), this),
      run: (action) => inOrder((c) => c.run(action), this),
      pendingChanged: () => this.changed(),
    });
    this.disposables = [
      editor.onKeyDown((e) => this.onKeyDown(e)),
      editor.onWillChangeModel(() => this.leaveModel()),
      editor.onDidChangeModel(() => this.enterModel()),
      editor.onMouseDown(() => (this.mouseDown = true)),
      editor.onMouseUp(() => {
        this.mouseDown = false;
        this.scheduleClip();
      }),
      editor.onDidChangeCursorSelection((e) => {
        this.found = !e.selection.isEmpty() && !editor.hasTextFocus() && contextValue(editor, "findWidgetVisible") === true;
        this.showVisualCursor();
        if (!this.cm?.curOp) this.scheduleClip();
      }),
      editor.onDidBlurEditorWidget(() => {
        this.mouseDown = false;
        this.matcher.reset();
      }),
      editor.onDidFocusEditorWidget(() => statusTick.value++),
      editor.onDidFocusEditorText(() => this.leaveFind()),
      // The workbench sets all options again when a tab or a setting changes.
      editor.onDidChangeConfiguration((e) => {
        if (e.hasChanged(monaco.editor.EditorOption.cursorStyle)) queueMicrotask(() => this.showCursor());
      }),
    ];
    this.enterModel();
  }

  /** Lets go of an editor that is gone. */
  abandon(): void {
    for (const d of this.disposables) d.dispose();
    this.matcher.reset();
    this.hideCommandLine?.();
    this.cm?.detach();
    this.cm = undefined;
  }

  /** Gives the editor back as it was. */
  dispose(): void {
    const { cm } = this;
    this.leaveModel();
    this.abandon();
    if (cm) leaveVim(cm);
    this.modeKey.reset();
    this.editor.getContainerDomNode().classList.remove(...MODE_CLASSES);
    this.editor.updateOptions({ cursorStyle: this.configuredStyle() });
  }

  // ---- The file shown ----

  private enterModel(): void {
    const model = this.editor.getModel();
    if (!model) {
      this.changed();
      return;
    }
    let cm = this.adapters.get(model);
    if (cm) cm.attach();
    else {
      cm = new VimAdapter(this.editor);
      this.adapters.set(model, cm);
      cm.host = { format: (_, range) => this.format(model, range), save: () => void executeCommand("workbench.action.files.save") };
      enterVim(cm);
      // After its own listeners, which keep the mode.
      const update = () => this.changed();
      for (const event of ["vim-mode-change", "vim-command-done", "vim-keypress"]) cm.on(event, update);
      cm.on("vim-mode-change", (e) => this.modeChanged(e as { mode: string }));
      cm.on("jump", (from, to) => {
        if (editors.activeCodeEditor() === this.editor) recordJump(toPosition(from as Pos), toPosition(to as Pos));
      });
    }
    this.cm = cm;
    this.hideCommandLine = showCommandLine(cm);
    this.changed();
    // A place and selection that the tab had before come back after the file.
    const shown = cm;
    queueMicrotask(() => {
      if (this.cm !== shown || shown.model.isDisposed()) return;
      if (shown.state.vim?.visualMode) toNormalMode(shown);
      this.clip();
      this.changed();
    });
  }

  private leaveModel(): void {
    const { cm } = this;
    if (!cm) return;
    this.matcher.reset();
    this.composed = undefined;
    this.visualCursor.clear();
    if (!cm.model.isDisposed()) toNormalMode(cm);
    this.hideCommandLine?.();
    cm.state.dialog = null;
    cm.detach();
    this.cm = undefined;
  }

  // ---- Keys ----

  private onKeyDown(event: monaco.IKeyboardEvent): void {
    const { cm } = this;
    const e = event.browserEvent;
    this.passed = undefined;
    // 229 is a key that an input method works on.
    if (!cm || e.metaKey || e.isComposing || e.keyCode === 229) return;
    // The second key of a chord belongs to the chord.
    if (keybindingService().inChordMode) return;
    const key = keyOf(cm, e);
    if (!key) return;
    const wanted = handlesKey(key);
    if (wanted === false) return;
    const insert = !!cm.state.vim?.insertMode;
    // New file and Quick Open, where Ctrl is what ⌘ is on a Mac.
    if (wanted === undefined && !insert && !isMac() && /^<C-[np]>$/.test(key)) return;
    const take = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (holds.size) {
      take();
      // A way out, should what it waits for never come.
      if (key === "<C-c>") release(this);
      else queue.push((c) => c.replay(key));
      return;
    }
    // Also closes the find widget, a peek view and the like, if nothing in Vim is under way.
    const idle = key === "<Esc>" && !insert && !cm.state.vim?.visualMode && !this.matcher.pending && !this.isBusy();
    if (this.handle(key) && !idle) take();
    else this.passed = key;
  }

  /** True if the key has been used. */
  private handle(key: string): boolean {
    return this.matcher.feed(key) || this.press(key);
  }

  /** A key that had to wait. Nobody else will type it now. */
  replay(key: string): void {
    if (this.handle(key)) return;
    const { cm } = this;
    if (!cm?.state.vim?.insertMode) return;
    const text = key === "<Space>" ? " " : key === "<CR>" ? "\n" : key;
    if ([...text].length === 1) cm.type(text);
    else if (EDITING_KEYS[key]) cm.trigger(EDITING_KEYS[key]);
  }

  press(key: string): boolean {
    const { cm } = this;
    if (!cm) return false;
    if (cm.state.vim?.insertMode && this.pressInSuggestions(key)) return true;
    try {
      return withClipboard(cm, key, () => this.guard(cm, () => pressKey(cm, key)), hold);
    } finally {
      this.changed();
    }
  }

  /** The engine forgets its state when a command fails. The editor must go on. */
  private guard(cm: VimAdapter, run: () => boolean): boolean {
    try {
      return run();
    } catch (err) {
      report("a command failed")(err);
      cm.signal("vim-mode-change", { mode: "normal" });
      return true;
    }
  }

  /** `<C-n>` and `<C-p>` complete, as in Vim; `<C-y>` and `<C-e>` accept and refuse (SRS VIM-8). */
  private pressInSuggestions(key: string): boolean {
    const { editor, cm } = this;
    if (cm?.state.vim?.inputState.keyBuffer.length) return false;
    const open = contextValue(editor, "suggestWidgetVisible") === true;
    const command = {
      "<C-n>": open ? "selectNextSuggestion" : "editor.action.triggerSuggest",
      "<C-p>": open ? "selectPrevSuggestion" : "editor.action.triggerSuggest",
      "<C-y>": open ? "acceptSelectedSuggestion" : undefined,
      "<C-e>": open ? "hideSuggestWidget" : undefined,
    }[key];
    if (!command) return false;
    editor.trigger("vim", command, {});
    return true;
  }

  /** A command has begun: an operator, a register or the first key of two. */
  private isBusy(): boolean {
    const vim = this.cm?.state.vim;
    if (!vim) return false;
    const { inputState } = vim;
    return !!(inputState.keyBuffer.length || inputState.operator || inputState.registerName || inputState.prefixRepeat.length || vim.expectLiteralNext);
  }

  private mappings(): readonly Mapping[] {
    const vim = this.cm?.state.vim;
    // The engine matches those of Insert mode.
    if (!vim || vim.insertMode || vim.expectLiteralNext) return NONE;
    // A count may come before a mapping. Anything else is the engine's command.
    if (!/^([1-9]\d*)?$/.test(vim.inputState.keyBuffer.join(""))) return NONE;
    if (vim.visualMode) return keymap.visual;
    return vim.inputState.operator ? keymap.operatorPending : keymap.normal;
  }

  run(action: Action): void {
    const { cm } = this;
    if (!cm) return;
    if ("commands" in action) runCommands(cm, action.commands);
    else
      this.guard(cm, () => {
        feedKeys(cm, action.keys);
        return true;
      });
    this.changed();
  }

  // ---- Text that does not come as keys: input methods, dead keys, paste ----

  /** Monaco's typing commands. False leaves them to Monaco. */
  takeInput(command: string, args: Record<string, unknown>): boolean {
    const { cm } = this;
    const vim = cm?.state.vim;
    if (!cm || !vim) return false;
    const text = typeof args.text === "string" ? args.text : "";
    if (holds.size && command === "type") {
      for (const character of text) queue.push((c) => c.replay(character === " " ? "<Space>" : character));
      return true;
    }
    if (vim.insertMode) {
      if (command !== "type" || cm.state.overwrite) return false;
      // Through the adapter, so that `.` repeats what was typed and not what the editor made of it.
      cm.type(text);
      return true;
    }
    switch (command) {
      case "type":
        // Its key was offered to Vim before.
        if (text !== this.passed && this.composed === undefined) this.pressText(text);
        return true;
      case "compositionStart":
        this.composed = "";
        return true;
      case "compositionType":
      case "replacePreviousChar": {
        const before = this.composed ?? "";
        const replaced = Number(args.replacePrevCharCnt ?? args.replaceCharCnt ?? 0);
        this.composed = before.slice(0, Math.max(0, before.length - replaced)) + text;
        return true;
      }
      case "compositionEnd": {
        const composed = this.composed ?? "";
        this.composed = undefined;
        this.pressText(composed);
        return true;
      }
      case "paste":
        // At the cursor, or in place of the selection. The mode stays Normal either way.
        cm.vimOperation(() => {
          this.editor.trigger("keyboard", "paste", args);
          if (cm.state.vim?.visualMode) toNormalMode(cm);
        });
        this.clip();
        return true;
      default:
        return false;
    }
  }

  private pressText(text: string): void {
    for (const character of text) this.handle(character === " " ? "<Space>" : character);
  }

  // ---- What the mode looks like ----

  /** `normal`, `visual line`, `insert`…, or `operator` between an operator and its motion. */
  get mode(): string {
    const vim = this.cm?.state.vim;
    if (!vim) return "";
    if (this.isAsking) return "normal";
    if (vim.inputState.operator && !vim.visualMode && !vim.insertMode) return "operator";
    return vim.mode ?? "normal";
  }

  /** `:s///c` selects the match that it asks about. That is not Visual mode. */
  private get isAsking(): boolean {
    const { vim, dialog } = this.cm?.state ?? {};
    return !!vim?.exMode && !!dialog?.querySelector("input");
  }

  /** The keys of a command that is not complete. */
  get pendingKeys(): string {
    const vim = this.cm?.state.vim;
    return ((vim?.insertMode ? "" : vim?.status) ?? "") + this.matcher.pending;
  }

  private modeChanged({ mode }: { mode: string }): void {
    if (mode === "insert" || mode === "replace") return;
    // What belongs to typing goes with it.
    for (const command of ["hideSuggestWidget", "closeParameterHints", "editor.action.inlineSuggest.hide"]) {
      if (this.editor.getModel()) this.editor.trigger("vim", command, {});
    }
  }

  changed(): void {
    this.modeKey.set(this.mode);
    this.showCursor();
    this.showVisualCursor();
    statusTick.value++;
  }

  private configuredStyle(): monaco.editor.IEditorOptions["cursorStyle"] {
    return settings().get("editor.cursorStyle") ?? "line";
  }

  private showCursor(): void {
    const mode = this.mode.split(" ")[0];
    const { classList } = this.editor.getContainerDomNode();
    for (const name of MODE_CLASSES) classList.toggle(name, name === `vim-${mode}`);
    const style = !mode || mode === "insert" ? this.configuredStyle() : mode === "replace" ? "underline" : "block";
    if (this.editor.getRawOptions().cursorStyle !== style) this.editor.updateOptions({ cursorStyle: style });
  }

  /**
   * In Visual mode the cursor is on the last character selected. Monaco has it
   * after that, so it is hidden there and drawn as a decoration.
   */
  private showVisualCursor(): void {
    const { cm } = this;
    const vim = cm?.state.vim;
    if (cm && this.isAsking) {
      const asked = (this.editor.getSelections() ?? []).filter((s) => !s.isEmpty());
      this.visualCursor.set(asked.map((range) => ({ range, options: { inlineClassName: "vim-asked-match" } })));
      return;
    }
    if (!cm || !vim?.visualMode || vim.insertMode || cm.model.isDisposed()) {
      this.visualCursor.clear();
      return;
    }
    const { line, ch } = cm.clipPos(vim.sel.head);
    const atEnd = ch >= cm.getLine(line).length;
    this.visualCursor.set([
      {
        range: new monaco.Range(line + 1, ch + 1, line + 1, ch + (atEnd ? 1 : 2)),
        options: atEnd
          ? { showIfCollapsed: true, after: { content: " ", inlineClassName: "vim-visual-cursor" } }
          : { inlineClassName: "vim-visual-cursor" },
      },
    ]);
  }

  /** Back from the find widget, the cursor is at the match. A key must not act on it as on a selection. */
  private leaveFind(): void {
    const { cm } = this;
    const selection = this.editor.getSelection();
    if (!this.found || !cm || !selection) return;
    this.found = false;
    if (cm.state.vim?.insertMode) return;
    this.editor.setPosition(selection.getStartPosition());
  }

  /** In Normal mode the cursor is on a character, not after the last. A click or another command may put it there. */
  private scheduleClip(): void {
    if (this.clipScheduled) return;
    this.clipScheduled = true;
    queueMicrotask(() => {
      this.clipScheduled = false;
      if (!this.mouseDown) this.clip();
    });
  }

  private clip(): void {
    const { cm } = this;
    const vim = cm?.state.vim;
    if (!cm || !vim || vim.insertMode || vim.visualMode || cm.curOp || cm.model.isDisposed()) return;
    const selections = this.editor.getSelections() ?? [];
    if (selections.length !== 1 || !selections[0].isEmpty()) return;
    const { line, ch } = cm.getCursor();
    if (ch > 0 && ch >= cm.getLine(line).length) cm.vimOperation(() => cm.setCursor(line, ch - 1));
  }

  // ---- Formatting ----

  /** `=` uses the language's formatter. */
  private format(model: monaco.editor.ITextModel, range: monaco.Range): boolean {
    const provider = StandaloneServices.get(ILanguageFeaturesService).documentRangeFormattingEditProvider.ordered(model)[0];
    if (!provider) return false;
    hold(formatRange(provider, model, range));
    return true;
  }
}

// ---- Steps that have to wait ----

// Reading the clipboard, formatting and the commands for files take a moment.
// The keys typed meanwhile must come after them, in the editor that has the
// keyboard by then: `:vs<CR>` and `ZZ` go to another.

const holds = new Set<Promise<void>>();
let queue: ((controller: VimController) => void)[] = [];

const current = (): VimController | undefined => focusedController() ?? controllerOf(editors.activeCodeEditor());

/** Runs now, or after what has to wait. */
function inOrder(step: (controller: VimController) => void, controller: VimController): void {
  if (holds.size) queue.push(step);
  else step(controller);
}

/** Keeps back later keys until `wait` is done. */
function hold(wait: Promise<void>): void {
  const done = wait.catch(report("a step failed"));
  holds.add(done);
  void done.then(() => {
    // False if it was given up in the meantime, and the keys with it.
    if (!holds.delete(done)) return;
    while (!holds.size && queue.length) {
      const step = queue.shift()!;
      const controller = current();
      if (controller) step(controller);
    }
    current()?.changed();
  });
}

function release(controller: VimController): void {
  holds.clear();
  queue = [];
  if (controller.cm) toNormalMode(controller.cm);
  controller.changed();
}

async function formatRange(provider: monaco.languages.DocumentRangeFormattingEditProvider, model: monaco.editor.ITextModel, range: monaco.Range): Promise<void> {
  const source = new monaco.CancellationTokenSource();
  const version = model.getVersionId();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      source.cancel();
      resolve(undefined);
    }, FORMAT_TIMEOUT);
  });
  try {
    const { tabSize, insertSpaces } = model.getOptions();
    const edits = await Promise.race([Promise.resolve(provider.provideDocumentRangeFormattingEdits(model, range, { tabSize, insertSpaces }, source.token)), tooLong]);
    if (!edits || model.isDisposed() || model.getVersionId() !== version) return;
    model.pushStackElement();
    model.pushEditOperations([], edits.map((e) => ({ range: e.range, text: e.text })), () => null);
    model.pushStackElement();
  } finally {
    clearTimeout(timer);
    source.dispose();
  }
}

/** Runs a mapping's commands, one after the other. */
function runCommands(cm: VimAdapter, commands: readonly MappedCommand[]): void {
  forgetCommand(cm);
  void jumping(async () => {
    for (const { command, args } of commands) await executeCommand(command, ...(args === undefined ? [] : [args]));
  }).catch((err) => notifications.error(t("Cannot run the command of a Vim mapping: {0}", err instanceof Error ? err.message : String(err))));
}

// ---- All editors ----

const controllers = new Map<monaco.editor.ICodeEditor, VimController>();

export const controllerOf = (editor: monaco.editor.ICodeEditor | null | undefined): VimController | undefined => (editor ? controllers.get(editor) : undefined);

/** The controller of the editor with the keyboard, if there is one. */
export const focusedController = (): VimController | undefined => controllerOf(StandaloneServices.get(ICodeEditorService).getFocusedCodeEditor());

function control(editor: monaco.editor.ICodeEditor): void {
  // One-line inputs, such as a rename box, are not for Vim.
  if (controllers.has(editor) || (editor as unknown as { isSimpleWidget: boolean }).isSimpleWidget) return;
  controllers.set(editor, new VimController(editor));
  editor.onDidDispose(() => {
    controllers.get(editor)?.abandon();
    controllers.delete(editor);
  });
}

const TYPING_COMMANDS = ["type", "compositionType", "replacePreviousChar", "compositionStart", "compositionEnd", "paste"];

/** Monaco types through commands that can be replaced. Its own stay as `default:type` and so on. */
function overrideTyping(): monaco.IDisposable[] {
  return TYPING_COMMANDS.map((id) =>
    CommandsRegistry.registerCommand(id, (_, args) => {
      if (focusedController()?.takeInput(id, (args ?? {}) as Record<string, unknown>)) return undefined;
      return executeCommand(`default:${id}`, args);
    }),
  );
}

let installed = false;

/** What the engine needs once, however often Vim mode is turned on. */
function install(): void {
  if (installed) return;
  installed = true;
  installClipboard(hold);
  defineExCommands(hold);
  Vim.defineAction("runCommands", ((cm: VimAdapter, args: { commands: MappedCommand[] }) => runCommands(cm, args.commands)) as never);
}

let removeInsertMappings: (() => void)[] = [];
let reported = "";

/** Reads the mappings from the settings again. */
function loadKeymap(): void {
  const { keymap: read, problems } = readKeymap(defaultKeymap, configuration.get<unknown>(VIM_KEYMAP), configuration.get<string>(VIM_LEADER) ?? "\\");
  keymap = read;
  for (const remove of removeInsertMappings.splice(0)) remove();
  removeInsertMappings = read.insert.map(({ keys, action }) =>
    addKeyCommand({
      keys: keys.join(""),
      context: "insert",
      ...("keys" in action ? { type: "keyToKey", toKeys: action.keys.join("") } : { type: "action", action: "runCommands", actionArgs: { commands: action.commands } }),
    }),
  );
  Vim.setOption("insertModeEscKeysTimeout", configuration.get<number>(VIM_TIMEOUT) ?? 1000);
  const text = problems.join("\n");
  if (text && text !== reported) notifications.warn(t("Some Vim mappings in your settings are left out. {0}", problems.join(" ")));
  reported = text;
}

let active: monaco.IDisposable[] | undefined;

export function enableVim(): void {
  if (active) return;
  install();
  loadKeymap();
  active = [
    ...overrideTyping(),
    configuration.onDidChange((e) => {
      if ([VIM_KEYMAP, VIM_LEADER, VIM_TIMEOUT].some((key) => e.affects(key))) loadKeymap();
    }),
    // An editor is announced before it is complete.
    monaco.editor.onDidCreateEditor((editor) =>
      queueMicrotask(() => {
        if (active && editor.getContainerDomNode()) control(editor);
      }),
    ),
  ];
  for (const editor of monaco.editor.getEditors()) control(editor);
  statusTick.value++;
}

export function disableVim(): void {
  if (!active) return;
  for (const d of active.splice(0)) d.dispose();
  active = undefined;
  for (const controller of controllers.values()) controller.dispose();
  controllers.clear();
  statusTick.value++;
}
