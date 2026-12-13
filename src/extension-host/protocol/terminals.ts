// What the window and the extension host tell each other about terminals
// (SRS EXT-6). A terminal has the id that the side gave it that made it.

import type { IconData, UriLike } from "./services";
import type { Token } from "./rpc";

export interface SizeData {
  columns: number;
  rows: number;
}

/** Where a new terminal goes. `column` is the API's number. */
export type TerminalPlaceData = { kind: "panel" } | { kind: "editor"; column?: number; preserveFocus: boolean } | { kind: "split"; from: string };

export interface TerminalOptionsData {
  name?: string;
  shell?: string;
  args?: string[];
  cwd?: UriLike;
  env?: Record<string, string | null>;
  strictEnv?: boolean;
  /** Nobody sees it until it is shown. */
  hidden?: boolean;
  /** What stands above the program's output. */
  message?: string;
  icon?: IconData;
  /** An id of the theme. */
  color?: string;
  /** The extension is the program. */
  pseudo?: boolean;
}

export interface TerminalData {
  id: string;
  name: string;
  options: TerminalOptionsData;
}

/** What can be different later. A `pid` that is null: there is no process. */
export interface TerminalChange {
  name?: string;
  pid?: number | null;
  interacted?: boolean;
  /** The kind of shell, such as "zsh". */
  shell?: string;
}

export interface ExecutionData {
  /** What `execute` was given, if that started it. */
  key?: string;
  line: string;
  trusted: boolean;
  cwd?: UriLike;
}

export interface LinkData {
  id: number;
  start: number;
  length: number;
  tooltip?: string;
}

export interface MutatorData {
  name: string;
  /** The API's number: 1 replaces, 2 appends, 3 prepends. */
  type: number;
  value: string;
  atStart: boolean;
  inShell: boolean;
  /** Only in this folder of the workspace. */
  folder?: string;
}
export interface EnvironmentData {
  persistent: boolean;
  description?: string;
  mutators: MutatorData[];
}

export interface HostTerminals {
  onOpened(terminal: TerminalData): void;
  /** `reason` is the API's number. */
  onClosed(id: string, code: number | undefined, reason: number): void;
  onActive(id: string | undefined): void;
  onChanged(id: string, change: TerminalChange): void;
  /** The shell says what it runs, and where it is. Undefined when it does no more. */
  onShell(id: string, shell: { cwd?: UriLike } | undefined): void;
  onStarted(id: string, execution: ExecutionData): void;
  onWritten(id: string, text: string): void;
  onEnded(id: string, code: number | undefined): void;

  // Where the extension is the program.
  onPseudoOpen(id: string, size: SizeData | undefined): void;
  onInput(id: string, text: string): void;
  onSize(id: string, size: SizeData): void;
  onPseudoClose(id: string): void;

  /** What extensions find in a line. */
  links(id: string, line: string, cancel?: Token): Promise<LinkData[]>;
  onLink(id: number): void;
  /** Starts the terminal of a profile. Gives its id. */
  openProfile(profile: string, place: TerminalPlaceData, cancel?: Token): Promise<string>;
}

export interface WindowTerminals {
  create(id: string, options: TerminalOptionsData, place: TerminalPlaceData): Promise<void>;
  onText(id: string, text: string, run: boolean): void;
  onShow(id: string, preserveFocus: boolean): void;
  onHide(id: string): void;
  onDispose(id: string): void;
  /** Runs a command line, ending what runs. It is known by `key` when it starts. */
  onExecute(id: string, line: string, key: string): void;
  /** Somebody wants to know what commands write. */
  onWatch(): void;
  /** Whether somebody looks for links. */
  onLinks(wanted: boolean): void;

  // Where the extension is the program.
  onWrite(id: string, text: string): void;
  onExit(id: string, code: number | undefined): void;
  onName(id: string, name: string): void;
  onFixedSize(id: string, size: SizeData | undefined): void;

  /** What an extension changes in the environment of terminals. */
  onEnvironment(extension: string, changes: EnvironmentData): void;
}
