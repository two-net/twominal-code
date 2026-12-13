// What the window and the extension host tell each other about tasks (SRS
// EXT-6). A run of a task has the id that the side gave it that started it.

import type { Token } from "./rpc";

/** An argument, and how the shell is to get it: the API's number. */
export type ShellTextData = string | { value: string; quoting: number };

export type TaskExecutionData =
  | { kind: "process"; process: string; args: string[]; cwd?: string; env?: Record<string, string> }
  | { kind: "shell"; command: ShellTextData; args: ShellTextData[]; cwd?: string; env?: Record<string, string>; executable?: string; shellArgs?: string[] }
  /** The extension fills the terminal. */
  | { kind: "custom" };

export interface TaskData {
  /** The host has the task object, and knows it by this. */
  handle?: number;
  /** The window has it, from a file, and knows it by this. */
  configured?: string;
  name: string;
  source: string;
  definition: { type: string; [key: string]: unknown };
  /** A folder of the workspace by its path, or the API's number. */
  scope?: string | number;
  detail?: string;
  background: boolean;
  group?: { id: string; isDefault?: boolean };
  /** The API's numbers for `reveal` and `panel`. */
  presentation: { reveal?: number; echo?: boolean; focus?: boolean; panel?: number; showReuseMessage?: boolean; clear?: boolean; close?: boolean };
  matchers: string[];
  reevaluateOnRerun?: boolean;
  /** None: only its extension can say what it runs. */
  execution?: TaskExecutionData;
}

export interface HostTasks {
  /** The tasks of a type that the extensions which run now have. */
  provide(type: string, cancel?: Token): Promise<TaskData[]>;
  /** What a task from a file runs. Undefined if no extension knows. */
  resolve(task: TaskData, cancel?: Token): Promise<TaskData | undefined>;
  /** Has the extension make what fills the terminal. It is known as a program by `program` from then on. */
  startCustom(program: string, handle: number, definition: Record<string, unknown>): Promise<void>;
  onStarted(run: string, task: TaskData): void;
  onProcessStarted(run: string, pid: number): void;
  onProcessEnded(run: string, code: number | undefined): void;
  onEnded(run: string): void;
}

export interface WindowTasks {
  /** An extension has tasks of this type, or has none any more. */
  onProvider(type: string, there: boolean): void;
  /** Starts the extensions that have tasks of a type, or of any. Gives the tasks of the files. */
  configured(type?: string): Promise<TaskData[]>;
  /** Done when the task is on its way. */
  execute(run: string, task: TaskData): Promise<void>;
  onTerminate(run: string): void;
}
