// One integrated terminal: an xterm.js view joined to a pty in the terminal
// service (src-tauri/src/terminal.rs). The view lives in its own element,
// which the panel moves in and out of the page, so switching panels keeps
// the terminal as it was.

import { computed, signal } from "@preact/signals";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ILink, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import { isMac } from "../../base/os";
import {
  errorMessage,
  stat,
  terminalKill,
  terminalProcess,
  terminalResize,
  terminalSpawn,
  terminalWrite,
} from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { keybindingService } from "../services";
import { ansiTheme, findPathCandidates, formatTitle, programName, resolveOutputPath } from "./terminalModel";

export interface TerminalLaunch {
  /** The program; the user's shell if none. */
  shell?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string | null>;
  /** The profile's name, shown until the program's own name is known. */
  name?: string;
  icon?: string;
  /** A fixed title (a task's name, say). */
  title?: string;
  /** Keep the terminal when its program ends: `true`, or the message to show. */
  waitOnExit?: boolean | string;
}

/** What an instance needs from the terminal service. */
export interface TerminalHost {
  /** Whether a key the workbench binds goes to the workbench, not the shell. */
  skipsShell(commandId: string): boolean;
  focused(instance: TerminalInstance, focused: boolean): void;
  exited(instance: TerminalInstance, code: number | null): void;
  contextMenu(instance: TerminalInstance, e: MouseEvent): void;
  titleChanged(): void;
}

const FIND_DECORATIONS = {
  matchOverviewRuler: "#d18616",
  activeMatchColorOverviewRuler: "#a0a0a0",
  matchBackground: undefined as string | undefined,
  activeMatchBackground: undefined as string | undefined,
};

/** Set once WebGL fails, so later terminals go straight to the DOM renderer. */
let webglFailed = false;
let nextId = 1;

export class TerminalInstance {
  readonly id = nextId++;
  /** The element the view draws into; the panel places it. */
  readonly element = document.createElement("div");
  readonly xterm: Terminal;
  private readonly fit = new FitAddon();
  private readonly search = new SearchAddon({ highlightLimit: 1000 });
  private webgl: WebglAddon | undefined;
  private opened = false;
  private ptyId: number | undefined;
  private starting: Promise<void> | undefined;
  private pendingInput: string[] = [];
  private disposed = false;
  private processTimer: ReturnType<typeof setTimeout> | undefined;
  private resizeFrame = 0;
  private readonly observer: ResizeObserver;

  /** The program that runs, as the service resolved it, and its arguments. */
  readonly shell = signal<string | undefined>(undefined);
  args: string[] = [];
  readonly pid = signal<number | null>(null);
  /** The program in the foreground ("zsh", "node"). */
  readonly processName = signal<string | undefined>(undefined);
  /** The shell's current folder, as last seen. */
  readonly cwd = signal<string | undefined>(undefined);
  /** A name the user gave it. */
  readonly userTitle = signal<string | undefined>(undefined);
  /** The exit code once the program ends (null when there is none). */
  readonly exitCode = signal<number | null | undefined>(undefined);
  readonly hasSelection = signal(false);
  readonly altBuffer = signal(false);

  readonly findVisible = signal(false);
  readonly findQuery = signal("");
  readonly findOptions = signal<{ regex: boolean; caseSensitive: boolean; wholeWord: boolean }>({
    regex: false,
    caseSensitive: false,
    wholeWord: false,
  });
  readonly findResults = signal<{ index: number; count: number } | undefined>(undefined);

  readonly title = computed(() => {
    const fixed = this.userTitle.value ?? this.launch.title;
    if (fixed) return fixed;
    configuration.version.value;
    const process = this.processName.value ?? this.launch.name ?? programName(this.shell.value ?? "");
    const template = settingValue<string>("terminal.integrated.tabs.title", "${process}");
    return formatTitle(template, { process, cwd: this.cwd.value }) || process || "Terminal";
  });

  constructor(
    readonly launch: TerminalLaunch,
    private readonly host: TerminalHost,
  ) {
    this.cwd.value = launch.cwd;
    this.element.className = "terminal-host";
    // Keys go to the shell first; see onKey.
    this.element.setAttribute("data-own-keys", "");
    this.xterm = new Terminal({ ...terminalOptions(), allowProposedApi: true });
    this.xterm.loadAddon(this.fit);
    this.xterm.loadAddon(this.search);
    this.xterm.loadAddon(new Unicode11Addon());
    this.xterm.unicode.activeVersion = "11";
    this.xterm.loadAddon(new WebLinksAddon((event, uri) => this.openLink(event, () => void openUrl(uri))));
    this.xterm.registerLinkProvider({ provideLinks: (line, callback) => void this.fileLinks(line).then(callback) });
    this.xterm.attachCustomKeyEventHandler((e) => this.onKey(e));
    this.xterm.onData((data) => this.sendData(data));
    this.xterm.onBinary((data) => this.sendData(data));
    this.xterm.onResize(({ cols, rows }) => {
      if (this.ptyId !== undefined) void terminalResize(this.ptyId, cols, rows).catch(() => undefined);
    });
    this.xterm.onSelectionChange(() => {
      const selected = this.xterm.hasSelection();
      this.hasSelection.value = selected;
      if (selected && settingValue("terminal.integrated.copyOnSelection", false)) void writeText(this.xterm.getSelection());
    });
    this.xterm.buffer.onBufferChange((buffer) => (this.altBuffer.value = buffer.type === "alternate"));
    this.search.onDidChangeResults(({ resultIndex, resultCount }) => (this.findResults.value = { index: resultIndex, count: resultCount }));
    this.element.addEventListener("contextmenu", (e) => this.onContextMenu(e));
    this.observer = new ResizeObserver(() => this.scheduleFit());
    this.observer.observe(this.element);
  }

  /** Puts the view into `parent` (the panel's pane), opening it the first time. */
  attach(parent: HTMLElement): void {
    if (this.disposed) return;
    if (this.element.parentElement !== parent) parent.appendChild(this.element);
    if (!this.opened) {
      this.opened = true;
      this.xterm.open(this.element);
      this.xterm.textarea?.addEventListener("focus", () => this.host.focused(this, true));
      this.xterm.textarea?.addEventListener("blur", () => this.host.focused(this, false));
      this.loadRenderer();
    }
    this.fitNow();
    this.xterm.refresh(0, this.xterm.rows - 1);
    void this.start();
  }

  detach(): void {
    this.element.remove();
  }

  /** Starts the program, once; text sent before then waits for it. */
  start(): Promise<void> {
    this.starting ??= this.spawn();
    return this.starting;
  }

  private async spawn(): Promise<void> {
    const { shell, args, cwd, env } = this.launch;
    try {
      const spawned = await terminalSpawn(
        { shell, args, cwd, env, cols: this.xterm.cols, rows: this.xterm.rows },
        (bytes) => this.output(bytes),
        (code) => this.onExit(code),
      );
      if (this.disposed) {
        void terminalKill(spawned.id);
        return;
      }
      this.ptyId = spawned.id;
      this.pid.value = spawned.pid;
      this.shell.value = spawned.shell;
      this.args = spawned.args;
      this.host.titleChanged();
      // The size may have changed while it started.
      void terminalResize(spawned.id, this.xterm.cols, this.xterm.rows).catch(() => undefined);
      for (const data of this.pendingInput.splice(0)) void terminalWrite(spawned.id, data).catch(() => undefined);
      this.pollProcess();
    } catch (err) {
      const program = shell ?? "the default shell";
      this.xterm.write(`\x1b[31mThe terminal process failed to launch: ${errorMessage(err)} (${program}).\x1b[0m\r\n`);
      this.exitCode.value = -1;
      this.launch.waitOnExit = true;
    }
  }

  private output(bytes: Uint8Array): void {
    this.xterm.write(bytes);
    // The foreground program changes as commands start and end, which shows in the output.
    clearTimeout(this.processTimer);
    this.processTimer = setTimeout(() => this.pollProcess(), 300);
  }

  private pollProcess(): void {
    if (this.ptyId === undefined || this.disposed) return;
    void terminalProcess(this.ptyId)
      .then((info) => {
        let changed = false;
        if (info.name && info.name !== this.processName.peek()) {
          this.processName.value = info.name;
          changed = true;
        }
        if (info.cwd && info.cwd !== this.cwd.peek()) {
          this.cwd.value = info.cwd;
          changed = true;
        }
        if (changed) this.host.titleChanged();
      })
      .catch(() => undefined);
  }

  private onExit(code: number | null): void {
    if (this.disposed) return;
    this.ptyId = undefined;
    this.exitCode.value = code;
    const wait = this.launch.waitOnExit;
    if (wait) {
      const message = typeof wait === "string" ? wait : "Press any key to close the terminal.";
      this.xterm.write(`\r\n\x1b[1m${message}\x1b[0m\r\n`);
      this.xterm.options.cursorBlink = false;
      return;
    }
    this.host.exited(this, code);
  }

  /** Sends data to the program as typed: keys, escape sequences. */
  sendData(data: string): void {
    if (this.exitCode.peek() !== undefined) {
      // Any key closes a terminal that waits after its program ended.
      if (this.launch.waitOnExit) this.host.exited(this, this.exitCode.peek() ?? null);
      return;
    }
    if (this.ptyId === undefined) {
      this.pendingInput.push(data);
      void this.start();
      return;
    }
    void terminalWrite(this.ptyId, data).catch(() => undefined);
  }

  /** Sends text as if typed; with `run`, ends it with Enter. Lines use bracketed paste when the shell asks for it. */
  sendText(text: string, run: boolean): void {
    const multiline = /\r|\n/.test(text);
    if (multiline && this.xterm.modes.bracketedPasteMode) {
      this.sendData(`\x1b[200~${text.replace(/\r?\n/g, "\r")}\x1b[201~`);
    } else {
      this.sendData(text.replace(/\r?\n/g, "\r"));
    }
    if (run) this.sendData("\r");
  }

  /** Keys the workbench binds go to the workbench when VS Code would send them there. */
  private onKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown" || e.isComposing) return true;
    const service = keybindingService();
    const keyboardEvent = new StandardKeyboardEvent(e);
    const result = service.softDispatch(keyboardEvent, keyboardEvent.target);
    const chord = result.kind === 1 && settingValue("terminal.integrated.allowChords", true) && e.key !== "Escape";
    const skip =
      result.kind === 2 &&
      !!result.commandId &&
      !settingValue("terminal.integrated.sendKeybindingsToShell", false) &&
      (e.metaKey || this.host.skipsShell(result.commandId));
    if (service.inChordMode || chord || skip) {
      if (service.dispatchEvent(keyboardEvent, keyboardEvent.target)) {
        e.preventDefault();
        e.stopPropagation();
      }
      return false;
    }
    // Shift+Tab stays in the terminal instead of moving focus.
    if (e.key === "Tab" && e.shiftKey) e.preventDefault();
    return true;
  }

  private openLink(event: MouseEvent, open: () => void): void {
    // As in VS Code, a link opens on ⌘-click (Ctrl-click elsewhere).
    if (isMac() ? event.metaKey : event.ctrlKey) open();
  }

  /** Paths in the output, as links to open in the editor. */
  private async fileLinks(lineNumber: number): Promise<ILink[] | undefined> {
    const line = this.xterm.buffer.active.getLine(lineNumber - 1);
    if (!line) return undefined;
    const text = line.translateToString(true);
    const base = this.cwd.peek() ?? this.launch.cwd;
    const links: ILink[] = [];
    for (const match of findPathCandidates(text).slice(0, 10)) {
      const path = resolveOutputPath(match.path, base);
      if (!path || !(await isFile(path))) continue;
      links.push({
        range: { start: { x: match.start + 1, y: lineNumber }, end: { x: match.end, y: lineNumber } },
        text: match.text,
        decorations: { pointerCursor: true, underline: true },
        activate: (event) =>
          this.openLink(event, () => {
            const line = match.line ?? 1;
            const column = match.column ?? 1;
            void editors.openFile(path, {
              preview: false,
              selection: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column },
            });
          }),
      });
    }
    return links.length ? links : undefined;
  }

  private onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    const behavior = settingValue<string>("terminal.integrated.rightClickBehavior", isMac() ? "selectWord" : "copyPaste");
    if (behavior === "nothing") return;
    if (behavior === "paste" || (behavior === "copyPaste" && !this.xterm.hasSelection())) {
      void this.paste();
      return;
    }
    if (behavior === "copyPaste") {
      void this.copySelection().then(() => this.xterm.clearSelection());
      return;
    }
    this.host.contextMenu(this, e);
  }

  async copySelection(): Promise<void> {
    if (this.xterm.hasSelection()) await writeText(this.xterm.getSelection());
  }

  async paste(): Promise<void> {
    const text = await readText().catch(() => "");
    if (text) this.xterm.paste(text);
    this.focus();
  }

  focus(): void {
    this.xterm.focus();
  }

  clear(): void {
    this.xterm.clear();
  }

  /** Shows the find box, filled with the selection if there is one. */
  showFind(): void {
    if (this.xterm.hasSelection()) {
      const selected = this.xterm.getSelection();
      if (selected.trim() && !selected.includes("\n")) this.findQuery.value = selected;
    }
    this.findVisible.value = true;
  }

  hideFind(): void {
    this.findVisible.value = false;
    this.findResults.value = undefined;
    this.search.clearDecorations();
    this.focus();
  }

  find(previous: boolean, incremental = false): boolean {
    const query = this.findQuery.peek();
    if (!query) {
      this.search.clearDecorations();
      this.findResults.value = undefined;
      return false;
    }
    const options: ISearchOptions = {
      ...this.findOptions.peek(),
      incremental: incremental && !previous,
      decorations: findDecorations(),
    };
    try {
      return previous ? this.search.findPrevious(query, options) : this.search.findNext(query, options);
    } catch {
      // An unfinished regular expression.
      return false;
    }
  }

  scrollLines(amount: number): void {
    this.xterm.scrollLines(amount);
  }

  scrollPages(amount: number): void {
    this.xterm.scrollPages(amount);
  }

  /** The settings changed: font, cursor, colours and the like. */
  applySettings(): void {
    const options = terminalOptions();
    for (const [key, value] of Object.entries(options)) {
      (this.xterm.options as Record<string, unknown>)[key] = value;
    }
    if (!this.webgl && this.opened) this.loadRenderer();
    if (this.webgl && settingValue<string>("terminal.integrated.gpuAcceleration", "auto") === "off") {
      this.webgl.dispose();
      this.webgl = undefined;
    }
    this.scheduleFit();
  }

  private loadRenderer(): void {
    const setting = settingValue<string>("terminal.integrated.gpuAcceleration", "auto");
    if (setting === "off" || (setting === "auto" && webglFailed)) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        // Fall back to the DOM renderer for good.
        webglFailed = true;
        webgl.dispose();
        if (this.webgl === webgl) this.webgl = undefined;
      });
      this.xterm.loadAddon(webgl);
      this.webgl = webgl;
    } catch {
      webglFailed = true;
      this.webgl = undefined;
    }
  }

  private scheduleFit(): void {
    if (this.resizeFrame) return;
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = 0;
      this.fitNow();
    });
  }

  private fitNow(): void {
    if (!this.opened || !this.element.isConnected || this.element.clientWidth === 0 || this.element.clientHeight === 0) return;
    try {
      this.fit.fit();
    } catch {
      // Not measured yet.
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.processTimer);
    cancelAnimationFrame(this.resizeFrame);
    this.observer.disconnect();
    if (this.ptyId !== undefined) void terminalKill(this.ptyId).catch(() => undefined);
    this.ptyId = undefined;
    this.xterm.dispose();
    this.element.remove();
  }
}

function findDecorations(): ISearchOptions["decorations"] {
  const style = getComputedStyle(document.body);
  return {
    ...FIND_DECORATIONS,
    matchBackground: style.getPropertyValue("--wb-terminal-find-match").trim() || "#ffb54766",
    activeMatchBackground: style.getPropertyValue("--wb-terminal-find-active").trim() || "#ffb547",
  };
}

/** xterm options from the settings and the current colours. */
function terminalOptions() {
  const fontFamily =
    settingValue("terminal.integrated.fontFamily", "") || settingValue("editor.fontFamily", "Menlo, Monaco, 'Courier New', monospace");
  const sensitivity = settingValue("terminal.integrated.mouseWheelScrollSensitivity", 1);
  return {
    fontFamily,
    fontSize: settingValue("terminal.integrated.fontSize", isMac() ? 12 : 14),
    lineHeight: settingValue("terminal.integrated.lineHeight", 1),
    letterSpacing: settingValue("terminal.integrated.letterSpacing", 0),
    fontWeight: settingValue<"normal" | "bold">("terminal.integrated.fontWeight", "normal"),
    fontWeightBold: settingValue<"normal" | "bold">("terminal.integrated.fontWeightBold", "bold"),
    cursorStyle: cursorStyle(settingValue<string>("terminal.integrated.cursorStyle", "block")),
    cursorBlink: settingValue("terminal.integrated.cursorBlinking", false),
    cursorWidth: settingValue("terminal.integrated.cursorWidth", 1),
    scrollback: settingValue("terminal.integrated.scrollback", 1000),
    minimumContrastRatio: settingValue("terminal.integrated.minimumContrastRatio", 4.5),
    drawBoldTextInBrightColors: settingValue("terminal.integrated.drawBoldTextInBrightColors", true),
    fastScrollSensitivity: settingValue("terminal.integrated.fastScrollSensitivity", 5),
    scrollSensitivity: sensitivity,
    macOptionIsMeta: settingValue("terminal.integrated.macOptionIsMeta", false),
    macOptionClickForcesSelection: settingValue("terminal.integrated.macOptionClickForcesSelection", false),
    rightClickSelectsWord: settingValue<string>("terminal.integrated.rightClickBehavior", isMac() ? "selectWord" : "copyPaste") === "selectWord",
    wordSeparator: settingValue("terminal.integrated.wordSeparators", " ()[]{}',\"`─‘’“”|"),
    smoothScrollDuration: settingValue("terminal.integrated.smoothScrolling", false) ? 125 : 0,
    customGlyphs: settingValue("terminal.integrated.customGlyphs", true),
    rescaleOverlappingGlyphs: settingValue("terminal.integrated.rescaleOverlappingGlyphs", true),
    theme: terminalTheme(),
  };
}

/** VS Code says "line" where xterm says "bar". */
function cursorStyle(setting: string): "block" | "underline" | "bar" {
  return setting === "line" ? "bar" : setting === "underline" ? "underline" : "block";
}

/** Colours from the workbench's, with VS Code's ANSI palette. */
export function terminalTheme(): ITheme {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const style = getComputedStyle(document.body);
  const css = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: css("--wb-panel-bg", dark ? "#17142b" : "#fbf8f3"),
    foreground: css("--wb-fg", dark ? "#f4eee4" : "#1b1830"),
    cursor: css("--wb-accent", dark ? "#ffb547" : "#b8441c"),
    cursorAccent: css("--wb-panel-bg", dark ? "#17142b" : "#fbf8f3"),
    selectionBackground: dark ? "#ffb54747" : "#ffb54759",
    scrollbarSliderBackground: dark ? "rgba(121, 121, 121, 0.4)" : "rgba(100, 100, 100, 0.4)",
    scrollbarSliderHoverBackground: dark ? "rgba(100, 100, 100, 0.7)" : "rgba(100, 100, 100, 0.7)",
    scrollbarSliderActiveBackground: dark ? "rgba(191, 191, 191, 0.4)" : "rgba(0, 0, 0, 0.6)",
    ...ansiTheme(dark ? "dark" : "light"),
  };
}

const fileCache = new Map<string, { file: boolean; at: number }>();

async function isFile(path: string): Promise<boolean> {
  const cached = fileCache.get(path);
  if (cached && Date.now() - cached.at < 5000) return cached.file;
  const file = await stat(path).then(
    (s) => s.kind === "file",
    () => false,
  );
  fileCache.set(path, { file, at: Date.now() });
  if (fileCache.size > 500) fileCache.delete(fileCache.keys().next().value!);
  return file;
}
