// One integrated terminal: an xterm.js view joined to a program. Mostly that
// is one in a pty of the terminal service (src-tauri/src/terminal.rs); an
// extension can stand in for it (SRS EXT-6). The view lives in its own
// element, which the panel moves in and out of the page, so switching panels
// keeps the terminal as it was.

import { computed, signal, type Signal } from "@preact/signals";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type IBuffer, type ILink } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import { t } from "../../base/l10n";
import { caretBlinks, motionLevel } from "../../base/motion";
import { isMac } from "../../base/os";
import { shellName } from "../../base/shells";
import { fontAdvance, joinedCells } from "../../editor-core/fontProbe";
import { featureSettingsFor } from "../../editor-core/fonts";
import { screenReaderActive } from "../accessibility/screenReader";
import {
  errorMessage,
  stat,
  terminalKill,
  terminalProcess,
  terminalResize,
  terminalSpawn,
  terminalWrite,
  type TerminalProcessInfo,
} from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { keybindingService } from "../services";
import { activeTheme } from "../themes/themeService";
import { resolveColor } from "../themes/workbenchColors";
import type { ItemIcon } from "../ui/FileIcon";
import { findPathCandidates, formatTerminalMessage, formatTitle, programName, resolveOutputPath, WEB_LINK, webLinksIn } from "./terminalModel";
import { fontWithFeatures, redrawNewAtlas, renderers } from "./terminalGlyphs";
import { LigatureFinder, longestLigature } from "./terminalLigatures";
import { changesFor } from "./environment";
import { newNonce, ShellIntegration } from "./shellIntegration";
import { terminalTheme } from "./terminalTheme";

/** What stands in for a program: somebody else says what is in the terminal. */
export interface PseudoProgram {
  /** The terminal is there, in this size if it was shown already. */
  open(size: { cols: number; rows: number } | undefined, terminal: PseudoTerminal): void;
  input(data: string): void;
  resize(cols: number, rows: number): void;
  /** The terminal is gone. */
  close(): void;
}

/** What such a program can do. */
export interface PseudoTerminal {
  write(text: string): void;
  exit(code: number | undefined): void;
  rename(name: string): void;
  /** Keeps it in this size, or lets it fill its place again. */
  size(size: { cols: number; rows: number } | undefined): void;
}

/** A program as the terminal uses it. */
interface Program {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  look?(): Promise<TerminalProcessInfo>;
}

/** Why a terminal is not there any more. */
export type CloseReason = "process" | "user" | "extension";

export interface TerminalLaunch {
  /** In place of a program. */
  pseudo?: PseudoProgram;
  /** The program; the user's shell if none. */
  shell?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string | null>;
  /** The environment is only `env`. */
  strictEnv?: boolean;
  /** The profile's name, shown until the program's own name is known. */
  name?: string;
  icon?: ItemIcon;
  /** The icon's colour, by its id in the theme. */
  color?: string;
  /** A fixed title (a task's name, say). */
  title?: string;
  /** Keep the terminal when its program ends: `true`, the message to show, or one made from the exit code. */
  waitOnExit?: boolean | string | ((code: number | null) => string | boolean);
  /** Text written before the program's output (a task's "Executing task" line). */
  preamble?: string;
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
  private ligatures: { joiner: number; finder: LigatureFinder } | undefined;
  private longestLigature = 0;
  private pixelRatio = window.devicePixelRatio;
  private opened = false;
  private program: Program | undefined;
  private starting: Promise<void> | undefined;
  /** The system between us and the program draws the screen: Windows does. */
  private keepsScreen = false;
  private pendingInput: string[] = [];
  private disposed = false;
  private processTimer: ReturnType<typeof setTimeout> | undefined;
  private resizeFrame = 0;
  private readonly observer: ResizeObserver;
  /** Bumped by relaunch, so the last program's output and exit are ignored. */
  private generation = 0;
  private readonly launchState: Signal<TerminalLaunch>;
  private readonly dataListeners = new Set<(text: string) => void>();
  private readonly exitListeners = new Set<(code: number | null) => void>();
  /** It was ended before its program had started. */
  private unwanted = false;
  private fixedSize: { cols: number; rows: number } | undefined;
  /** Set when it is gone. */
  closeReason: CloseReason | undefined;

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
  /** Something was typed in it, by whoever. */
  readonly interacted = signal(false);
  /** What its shell says of what it runs, if it may. */
  readonly integration = signal<ShellIntegration | undefined>(undefined);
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
    return formatTitle(template, { process, cwd: this.cwd.value }) || process || t("Terminal");
  });

  constructor(
    launch: TerminalLaunch,
    private readonly host: TerminalHost,
  ) {
    this.launchState = signal(launch);
    this.cwd.value = launch.cwd;
    this.element.className = "terminal-host";
    // Keys go to the shell first; see onKey.
    this.element.setAttribute("data-own-keys", "");
    this.xterm = new Terminal({ ...terminalOptions(), allowProposedApi: true });
    this.xterm.loadAddon(this.fit);
    this.xterm.loadAddon(this.search);
    this.xterm.loadAddon(new Unicode11Addon());
    this.xterm.unicode.activeVersion = "11";
    this.xterm.loadAddon(new WebLinksAddon((event, uri) => this.openLink(event, () => void openUrl(uri)), { urlRegex: WEB_LINK }));
    this.xterm.registerLinkProvider({ provideLinks: (line, callback) => void this.fileLinks(line).then(callback) });
    this.xterm.registerLinkProvider({ provideLinks: (line, callback) => void this.otherLinks(line).then(callback, () => callback(undefined)) });
    this.xterm.attachCustomKeyEventHandler((e) => this.onKey(e));
    this.xterm.onData((data) => this.sendData(data));
    this.xterm.onBinary((data) => this.sendData(data));
    this.xterm.onResize(({ cols, rows }) => {
      this.program?.resize(cols, rows);
    });
    this.xterm.onSelectionChange(() => {
      const selected = this.xterm.hasSelection();
      this.hasSelection.value = selected;
      if (selected && settingValue("terminal.integrated.copyOnSelection", false)) void writeText(this.xterm.getSelection());
    });
    this.xterm.onRender(() => this.onRendered());
    this.xterm.buffer.onBufferChange((buffer) => (this.altBuffer.value = buffer.type === "alternate"));
    this.search.onDidChangeResults(({ resultIndex, resultCount }) => (this.findResults.value = { index: resultIndex, count: resultCount }));
    this.element.addEventListener("contextmenu", (e) => this.onContextMenu(e));
    this.observer = new ResizeObserver(() => this.scheduleFit());
    this.observer.observe(this.element);
  }

  /** An icon and a colour, for one that has none of its own. */
  look({ icon, color }: Pick<TerminalLaunch, "icon" | "color">): void {
    const launch = this.launchState.peek();
    this.launchState.value = { ...launch, icon: launch.icon ?? icon, color: launch.color ?? color };
  }

  /** Puts the view into `parent` (the panel's pane), opening it the first time. */
  attach(parent: HTMLElement): void {
    if (this.disposed) return;
    const first = !this.opened;
    if (this.element.parentElement !== parent) parent.appendChild(this.element);
    if (!this.opened) {
      this.opened = true;
      openMeasuredInPage(this.xterm, this.element);
      this.xterm.textarea?.addEventListener("focus", () => this.host.focused(this, true));
      this.xterm.textarea?.addEventListener("blur", () => this.host.focused(this, false));
      this.loadRenderer();
      this.applyFontFeatures();
    }
    this.fitNow();
    this.xterm.refresh(0, this.xterm.rows - 1);
    // One that started without being seen did not know its size.
    if (first) this.program?.resize(this.xterm.cols, this.xterm.rows);
    void this.start();
  }

  detach(): void {
    this.element.remove();
  }

  /** How the program was started; a task terminal's changes with each run. */
  get launch(): TerminalLaunch {
    return this.launchState.value;
  }

  /** The program's output, as text, while it runs. */
  onData(listener: (text: string) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  /** The program ended, or the terminal closed while it ran (code null). */
  onExit(listener: (code: number | null) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  /** Whether its program still runs. */
  get running(): boolean {
    return this.exitCode.peek() === undefined && !this.disposed;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Writes to the view only, as VS Code writes its task notices. */
  writeNotice(text: string): void {
    this.xterm.write(text);
  }

  /** Runs another program in this terminal (a task reusing it), ending the last one if it still runs. */
  async relaunch(launch: TerminalLaunch): Promise<void> {
    this.generation++;
    this.program?.kill();
    this.program = undefined;
    this.pendingInput = [];
    this.exitCode.value = undefined;
    this.processName.value = undefined;
    this.pid.value = null;
    this.unwanted = false;
    this.applyMotion();
    this.launchState.value = launch;
    this.cwd.value = launch.cwd;
    this.starting = this.spawn();
    await this.starting;
  }

  /** Ends the program; the terminal stays, as a task's does. */
  terminate(): void {
    if (this.program) this.program.kill();
    else if (this.running) this.unwanted = true;
    // Nobody else says that this one has ended.
    if (this.launch.pseudo) this.exited(null);
  }

  /** Starts the program, once; text sent before then waits for it. */
  start(): Promise<void> {
    this.starting ??= this.spawn();
    return this.starting;
  }

  private async spawn(): Promise<void> {
    const { shell, args, cwd, env, strictEnv, preamble, pseudo } = this.launch;
    const generation = this.generation;
    if (preamble) this.xterm.write(preamble);
    if (pseudo) return this.open(pseudo);
    const decoder = new TextDecoder();
    const { changes, script } = strictEnv ? { changes: [], script: "" } : changesFor(cwd);
    const nonce = newNonce();
    let integration: ShellIntegration | undefined;
    if (!strictEnv && settingValue("terminal.integrated.shellIntegration.enabled", true)) {
      integration = new ShellIntegration(nonce);
      this.integration.value = integration;
    }
    try {
      const spawned = await terminalSpawn(
        { shell, args, cwd, env, strictEnv, changes, integration: integration && { nonce, env: script }, cols: this.xterm.cols, rows: this.xterm.rows },
        (bytes) => {
          if (generation !== this.generation) return;
          this.output(bytes);
          if (!this.dataListeners.size && !integration) return;
          const text = decoder.decode(bytes, { stream: true });
          for (const listener of [...this.dataListeners]) listener(text);
          if (integration) this.heed(integration, text);
        },
        (code) => {
          if (generation === this.generation) this.exited(code);
        },
      );
      if (this.disposed || generation !== this.generation) {
        void terminalKill(spawned.id);
        return;
      }
      if (!spawned.integrated) this.integration.value = integration = undefined;
      if (spawned.windowsBuild) {
        this.keepsScreen = true;
        this.xterm.options.windowsPty = { backend: "conpty", buildNumber: spawned.windowsBuild };
      }
      const { id } = spawned;
      const program: Program = {
        write: (data) => void terminalWrite(id, data).catch(() => undefined),
        resize: (cols, rows) => void terminalResize(id, cols, rows).catch(() => undefined),
        kill: () => void terminalKill(id).catch(() => undefined),
        look: () => terminalProcess(id),
      };
      this.program = program;
      if (this.unwanted) program.kill();
      this.pid.value = spawned.pid;
      this.shell.value = spawned.shell;
      this.args = spawned.args;
      this.host.titleChanged();
      // The size may have changed while it started.
      program.resize(this.xterm.cols, this.xterm.rows);
      for (const data of this.pendingInput.splice(0)) program.write(data);
      this.pollProcess();
    } catch (err) {
      if (generation !== this.generation) return;
      const program = shell ?? t("the default shell");
      this.xterm.write(`\x1b[31m${t("The terminal process failed to launch: {0} ({1}).", errorMessage(err), program)}\x1b[0m\r\n`);
      this.exitCode.value = -1;
      if (!this.launch.waitOnExit) this.launch.waitOnExit = true;
      for (const listener of [...this.exitListeners]) listener(-1);
    }
  }

  /** Has an extension, or whoever it is, fill the terminal. */
  private open(pseudo: PseudoProgram): void {
    const generation = this.generation;
    const now = <A extends unknown[]>(run: (...args: A) => void) => (...args: A) => {
      if (generation === this.generation && !this.disposed) run(...args);
    };
    this.integration.value = undefined;
    this.pid.value = null;
    this.program = { write: (data) => pseudo.input(data), resize: (cols, rows) => pseudo.resize(cols, rows), kill: () => pseudo.close() };
    pseudo.open(this.opened ? { cols: this.xterm.cols, rows: this.xterm.rows } : undefined, {
      write: now((text) => {
        this.xterm.write(text);
        for (const listener of [...this.dataListeners]) listener(text);
      }),
      exit: now((code) => this.exited(code ?? null)),
      rename: now((title) => (this.launchState.value = { ...this.launchState.peek(), title })),
      size: now((size) => {
        this.fixedSize = size;
        if (size) this.xterm.resize(size.cols, size.rows);
        else this.fitNow();
      }),
    });
    for (const data of this.pendingInput.splice(0)) pseudo.input(data);
  }

  private heed(integration: ShellIntegration, text: string): void {
    integration.read(text);
    const cwd = integration.cwd.peek();
    if (cwd && cwd !== this.cwd.peek()) {
      this.cwd.value = cwd;
      this.host.titleChanged();
    }
  }

  /** Runs a command line at the prompt, ending what runs there now. `key` is what it is known by when it starts. */
  execute(line: string, key: string): void {
    const integration = this.integration.peek();
    if (!integration) return this.sendText(line, true);
    if (integration.execution.peek()) this.sendData("\x03");
    integration.expect(key);
    this.sendText(line, true);
  }

  private output(bytes: Uint8Array): void {
    this.xterm.write(bytes);
    // The foreground program changes as commands start and end, which shows in the output.
    clearTimeout(this.processTimer);
    this.processTimer = setTimeout(() => this.pollProcess(), 300);
  }

  private pollProcess(): void {
    if (!this.program?.look || this.disposed) return;
    void this.program
      .look()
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

  private exited(code: number | null): void {
    if (this.disposed || this.exitCode.peek() !== undefined) return;
    this.program = undefined;
    this.integration.peek()?.end(code ?? undefined);
    this.integration.value = undefined;
    this.exitCode.value = code;
    for (const listener of [...this.exitListeners]) listener(code);
    const launch = this.launch;
    const wait = typeof launch.waitOnExit === "function" ? launch.waitOnExit(code) : launch.waitOnExit;
    if (wait) {
      if (typeof launch.waitOnExit === "function") {
        // As VS Code's task terminals: the exit code when it failed, then the message.
        if (code !== null && code !== 0) {
          const commandLine = `${this.shell.peek() ?? launch.shell ?? ""}${this.args.map((a) => ` '${a}'`).join()}`;
          this.xterm.write(formatTerminalMessage(launch.pseudo ? t("The terminal process terminated with exit code: {0}.", code) : t('The terminal process "{0}" terminated with exit code: {1}.', commandLine, code)));
        }
        if (typeof wait === "string") this.xterm.write(formatTerminalMessage(wait, true));
      } else {
        const message = typeof wait === "string" ? wait : t("Press any key to close the terminal.");
        this.xterm.write(`\r\n\x1b[1m${message}\x1b[0m\r\n`);
      }
      this.xterm.options.cursorBlink = false;
      return;
    }
    this.host.exited(this, code);
  }

  /** Sends data to the program as typed: keys, escape sequences. */
  sendData(data: string): void {
    this.interacted.value = true;
    if (this.exitCode.peek() !== undefined) {
      // Any key closes a terminal that waits after its program ended.
      if (this.launch.waitOnExit) this.host.exited(this, this.exitCode.peek() ?? null);
      return;
    }
    if (!this.program) {
      this.pendingInput.push(data);
      void this.start();
      return;
    }
    this.program.write(data);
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
    const links = (await this.filesIn(text)).map(
      ({ start, length, open }): ILink => ({
        range: { start: { x: start + 1, y: lineNumber }, end: { x: start + length, y: lineNumber } },
        text: text.slice(start, start + length),
        decorations: { pointerCursor: true, underline: true },
        activate: (event) => this.openLink(event, open),
      }),
    );
    return links.length ? links : undefined;
  }

  private async filesIn(text: string): Promise<FoundLink[]> {
    const base = this.cwd.peek() ?? this.launch.cwd;
    const links: FoundLink[] = [];
    for (const match of findPathCandidates(text).slice(0, 10)) {
      const path = resolveOutputPath(match.path, base);
      if (!path || !(await isFile(path))) continue;
      const { start, end, line = 1, column = 1 } = match;
      const selection = { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column };
      links.push({ start, length: end - start, open: () => void editors.openFile(path, { preview: false, selection }) });
    }
    return links;
  }

  /** The links in the last lines of the output, the newest first. Each text is there once. */
  async detectedLinks(): Promise<DetectedLink[]> {
    const buffer = this.xterm.buffer.active;
    const lines: string[] = [];
    for (let row = buffer.length - 1; row >= 0 && buffer.length - row <= LINES_WITH_LINKS; row--) {
      if (buffer.getLine(row)?.isWrapped) continue;
      const { text } = wrappedLine(buffer, row);
      if (text) lines.push(text);
    }
    const found = await Promise.all(
      lines.map(async (text) => {
        const web = webLinksIn(text).map(({ start, url }) => ({ start, length: url.length, kind: "web" as const, open: () => void openUrl(url) }));
        const files = (await this.filesIn(text)).map((link) => ({ ...link, kind: "file" as const }));
        const others = (await Promise.all([...linkSources].map((source) => source(this, text).catch(() => [])))).flat().map((link) => ({ ...link, kind: "other" as const }));
        return [...web, ...files, ...others].sort((a, b) => b.start - a.start).map(({ start, length, kind, open }) => ({ text: text.slice(start, start + length), kind, open }));
      }),
    );
    const seen = new Set<string>();
    return found.flat().filter(({ text }) => !seen.has(text) && seen.add(text));
  }

  /** Links that others find in a line, which may go over several rows. */
  private async otherLinks(row: number): Promise<ILink[] | undefined> {
    if (!linkSources.size) return undefined;
    const { text, places } = wrappedLine(this.xterm.buffer.active, row - 1);
    if (!text.trim()) return undefined;
    const found = (await Promise.all([...linkSources].map((source) => source(this, text)))).flat();
    return found.flatMap(({ start, length, tooltip, open }): ILink[] => {
      const from = places[start];
      const to = places[start + length - 1];
      if (!from || !to) return [];
      return [{ range: { start: from, end: to }, text: text.slice(start, start + length), decorations: { pointerCursor: true, underline: true }, activate: (event) => this.openLink(event, open), hover: () => (this.element.title = tooltip ?? ""), leave: () => this.element.removeAttribute("title") }];
    });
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
    // A clipboard with no text, such as a screenshot, still pastes empty brackets, as in VS Code: an agent
    // such as Grok's then reads the image from the clipboard itself.
    if (text || this.xterm.modes.bracketedPasteMode) this.xterm.paste(text);
    this.focus();
  }

  focus(): void {
    this.xterm.focus();
  }

  /** The program in it, once it is known which. */
  async shellPath(): Promise<string | undefined> {
    await this.starting;
    return this.shell.peek() ?? this.launch.shell;
  }

  clear(): void {
    if (!this.keepsScreen) return this.xterm.clear();
    // Windows knows what is on the screen, and goes on writing where it was. So the shell clears that, if it can.
    const asks = this.integration.peek();
    if (asks && !asks.execution.peek() && ["pwsh", "powershell", "bash"].includes(shellName(this.shell.peek() ?? ""))) this.sendData("\x0c");
    this.xterm.write("\x1b[3J");
  }

  /** Shows the find box, filled with the selection if there is one. */
  showFind(): void {
    if (this.xterm.hasSelection()) {
      const selected = this.xterm.getSelection();
      if (selected.trim() && !selected.includes("\n")) this.findQuery.value = selected;
    }
    this.findVisible.value = true;
  }

  toggleFindOption(name: "regex" | "wholeWord" | "caseSensitive"): void {
    this.findOptions.value = { ...this.findOptions.peek(), [name]: !this.findOptions.peek()[name] };
    if (this.findVisible.peek()) this.find(false, true);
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

  /** All that it has written and still keeps, as text. Lines that were too long for a row are whole again. */
  outputText(): string {
    const buffer = this.xterm.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row)!;
      const text = line.translateToString(!buffer.getLine(row + 1)?.isWrapped);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }

  /** The settings changed: font, cursor, colours and the like. */
  applySettings(): void {
    const options = terminalOptions();
    for (const [key, value] of Object.entries(options)) {
      (this.xterm.options as Record<string, unknown>)[key] = value;
    }
    if (!this.webgl && this.opened) this.loadRenderer();
    if (this.webgl && settingValue<string>("terminal.integrated.gpuAcceleration", "auto") === "off") this.unloadRenderer(this.webgl);
    this.applyFontFeatures();
    this.scheduleFit();
  }

  /** The motion level changed, or the cursor comes to rest or wakes. */
  applyMotion(): void {
    const { cursorBlink, smoothScrollDuration } = motionOptions();
    this.xterm.options.cursorBlink = cursorBlink && this.exitCode.peek() === undefined;
    this.xterm.options.smoothScrollDuration = smoothScrollDuration;
  }

  /** Ligatures and the font's other features, from the settings. */
  private applyFontFeatures(): void {
    if (!this.opened) return;
    const { font, features, ligatures } = terminalFont();
    // The glyphs take it from here: those in the page, and those on xterm's canvas.
    this.element.style.fontFeatureSettings = features;
    const finder = ligatures ? ligatureFinder(font, features) : undefined;
    if (finder !== this.ligatures?.finder) {
      if (this.ligatures) this.xterm.deregisterCharacterJoiner(this.ligatures.joiner);
      this.ligatures = finder && { finder, joiner: this.xterm.registerCharacterJoiner((text) => finder.ranges(text, this.longestLigature)) };
      this.xterm.refresh(0, this.xterm.rows - 1);
    }
    this.measureLigatures();
  }

  /** Ligatures only as long as they stay in their cells, which depend on the size and the screen. */
  private measureLigatures(): void {
    const screen = this.xterm.element?.querySelector(".xterm-screen");
    if (!screen || !this.ligatures) return;
    const characterWidth = fontAdvance(terminalFont().font) * (this.xterm.options.fontSize ?? 12);
    const longest = longestLigature(characterWidth, screen.getBoundingClientRect().width / this.xterm.cols);
    if (longest === this.longestLigature) return;
    this.longestLigature = longest;
    this.xterm.refresh(0, this.xterm.rows - 1);
  }

  private onRendered(): void {
    if (this.webgl) redrawNewAtlas(this.xterm, this.webgl);
    // Moved to a screen with other pixels, and so other cells.
    if (this.pixelRatio !== window.devicePixelRatio) {
      this.pixelRatio = window.devicePixelRatio;
      this.measureLigatures();
    }
  }

  private loadRenderer(): void {
    const setting = settingValue<string>("terminal.integrated.gpuAcceleration", "auto");
    if (setting === "off" || (setting === "auto" && webglFailed)) return;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        // Fall back to the DOM renderer for good.
        webglFailed = true;
        this.unloadRenderer(webgl);
      });
      this.xterm.loadAddon(webgl);
      renderers.add(webgl);
      this.webgl = webgl;
    } catch {
      webglFailed = true;
      this.webgl = undefined;
    }
  }

  private unloadRenderer(webgl: WebglAddon): void {
    renderers.delete(webgl);
    webgl.dispose();
    if (this.webgl === webgl) this.webgl = undefined;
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
      if (this.fixedSize) this.xterm.resize(this.fixedSize.cols, this.fixedSize.rows);
      else this.fit.fit();
    } catch {
      // Not measured yet.
    }
    this.measureLigatures();
  }

  dispose(reason: CloseReason = "user"): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeReason = reason;
    this.integration.peek()?.end(undefined);
    if (this.exitCode.peek() === undefined) for (const listener of [...this.exitListeners]) listener(null);
    clearTimeout(this.processTimer);
    cancelAnimationFrame(this.resizeFrame);
    this.observer.disconnect();
    this.program?.kill();
    this.program = undefined;
    if (this.webgl) renderers.delete(this.webgl);
    this.xterm.dispose();
    this.element.remove();
  }
}

/**
 * Opens a terminal with its font measured in the page. xterm would rather use
 * an OffscreenCanvas, but WebKit does not give one the fonts the user
 * installed, so the cells would have the width of another font. It falls back
 * to the page when there is no such canvas.
 */
function openMeasuredInPage(xterm: Terminal, parent: HTMLElement): void {
  const scope = globalThis as { OffscreenCanvas?: unknown };
  const { OffscreenCanvas } = scope;
  scope.OffscreenCanvas = undefined;
  try {
    xterm.open(parent);
  } finally {
    scope.OffscreenCanvas = OffscreenCanvas;
  }
}

/** A link that somebody else finds in a line of a terminal. */
export interface FoundLink {
  start: number;
  length: number;
  tooltip?: string;
  open(): void;
}
/** A link in the output, to choose from a list. */
export interface DetectedLink {
  text: string;
  kind: "web" | "file" | "other";
  open(): void;
}
/** How many rows of the output are searched for a list of links. */
const LINES_WITH_LINKS = 1000;
/** Who looks for links, besides the terminal. */
export const linkSources = new Set<(terminal: TerminalInstance, line: string) => Promise<FoundLink[]>>();

/** The line that a row belongs to, with the place of each character in it, counted from 1. */
function wrappedLine(buffer: IBuffer, row: number): { text: string; places: { x: number; y: number }[] } {
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
  let text = "";
  const places: { x: number; y: number }[] = [];
  for (let y = first; y === first || buffer.getLine(y)?.isWrapped; y++) {
    const line = buffer.getLine(y);
    for (let x = 0; line && x < line.length; x++) {
      const cell = line.getCell(x);
      // The second half of a wide character has no width.
      if (!cell?.getWidth()) continue;
      const characters = cell.getChars() || " ";
      text += characters;
      for (let i = 0; i < characters.length; i++) places.push({ x: x + 1, y: y + 1 });
    }
  }
  const { length } = text.trimEnd();
  return { text: text.slice(0, length), places: places.slice(0, length) };
}

let lastFinder: { font: string; features: string; finder: LigatureFinder } | undefined;

/** The ligatures of a font; every terminal has the same one, and shares what it found. */
function ligatureFinder(font: string, features: string): LigatureFinder {
  if (lastFinder?.font !== font || lastFinder.features !== features) {
    lastFinder = { font, features, finder: new LigatureFinder((run) => joinedCells(font, features, run)) };
  }
  return lastFinder.finder;
}

function findDecorations(): ISearchOptions["decorations"] {
  const theme = activeTheme.peek();
  return {
    ...FIND_DECORATIONS,
    matchBackground: resolveColor(theme, "terminal.findMatchHighlightBackground"),
    activeMatchBackground: resolveColor(theme, "terminal.findMatchBackground"),
  };
}

/** The font of every terminal: its family list, its features, and whether to look for ligatures. */
function terminalFont(): { font: string; features: string; ligatures: boolean } {
  const font = settingValue("terminal.integrated.fontFamily", "") || settingValue("editor.fontFamily", "monospace");
  const ligatures = settingValue("terminal.integrated.fontLigatures.enabled", true);
  const switched = ligatures && (settingValue("terminal.integrated.fontLigatures.featureSettings", "") || true);
  return { font, features: featureSettingsFor(font, switched), ligatures };
}

/** The options that animate a terminal: the user's, as far as the motion level goes. */
function motionOptions() {
  return {
    cursorBlink: caretBlinks.peek() && settingValue("terminal.integrated.cursorBlinking", false),
    smoothScrollDuration: motionLevel.peek() === "full" && settingValue("terminal.integrated.smoothScrolling", false) ? 125 : 0,
  };
}

/** xterm options from the settings and the current colours. */
function terminalOptions() {
  const { font, features } = terminalFont();
  const sensitivity = settingValue("terminal.integrated.mouseWheelScrollSensitivity", 1);
  return {
    fontFamily: fontWithFeatures(font, features),
    fontSize: settingValue("terminal.integrated.fontSize", isMac() ? 12 : 14),
    lineHeight: settingValue("terminal.integrated.lineHeight", 1),
    letterSpacing: settingValue("terminal.integrated.letterSpacing", 0),
    fontWeight: settingValue<"normal" | "bold">("terminal.integrated.fontWeight", "normal"),
    fontWeightBold: settingValue<"normal" | "bold">("terminal.integrated.fontWeightBold", "bold"),
    cursorStyle: cursorStyle(settingValue<string>("terminal.integrated.cursorStyle", "block")),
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
    ...motionOptions(),
    customGlyphs: settingValue("terminal.integrated.customGlyphs", true),
    rescaleOverlappingGlyphs: settingValue("terminal.integrated.rescaleOverlappingGlyphs", true),
    screenReaderMode: screenReaderActive.peek(),
    theme: terminalTheme(activeTheme.peek()),
  };
}

/** VS Code says "line" where xterm says "bar". */
function cursorStyle(setting: string): "block" | "underline" | "bar" {
  return setting === "line" ? "bar" : setting === "underline" ? "underline" : "block";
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
