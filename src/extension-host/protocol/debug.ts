// What the window and the extension host tell each other about debugging
// (SRS EXT-6). The window runs the sessions. The host runs the adapters that
// extensions have a say in: those they make, and those they listen to.

import { t } from "../../base/l10n";
import type { Token } from "./rpc";
import type { UriLike } from "./services";

export interface ConfigurationData {
  type: string;
  name: string;
  request: string;
  [key: string]: unknown;
}

export interface SessionData {
  id: string;
  type: string;
  name: string;
  /** The session that it is under. */
  parent?: string;
  /** The folder of the workspace that it is in. */
  folder?: string;
  configuration: ConfigurationData;
}

/** How to reach an adapter. */
export type AdapterData =
  | { kind: "executable"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  /** It listens on the port that replaces `{port}` in its arguments. */
  | { kind: "executableServer"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { kind: "server"; host?: string; port: number }
  | { kind: "pipe"; path: string };

/** In a line of a file, or at a function. Lines and columns count from 0. */
export interface BreakpointData {
  id: string;
  enabled: boolean;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
  place: { uri: UriLike; line: number; column: number } | { functionName: string };
}

/** What the user looks at while a program is stopped. */
export interface StackItemData {
  session: string;
  thread: number;
  frame?: number;
}

export interface StartData {
  parent?: string;
  managedByParent?: boolean;
  compact?: boolean;
  noDebug?: boolean;
  keepUnsaved?: boolean;
  hideToolbar?: boolean;
  hideStatus?: boolean;
  hideView?: boolean;
  /** The run of tests that it is a part of. */
  testRun?: number;
}

/** `first`: variables are as they are written. `last`: they have their values. */
export type ResolveStep = "first" | "last";

export interface HostDebug {
  /** Configurations to begin a launch.json with, or those for the workspace as it is now. */
  provide(type: string, dynamic: boolean, folder: string | undefined, cancel?: Token): Promise<ConfigurationData[]>;
  /** The types that running extensions have configurations for, for the workspace as it is now. */
  dynamicTypes(): Promise<string[]>;
  /** Undefined: do not start. Null: do not start, and open what it was made from. */
  resolve(step: ResolveStep, type: string, folder: string | undefined, configuration: Partial<ConfigurationData>, cancel?: Token): Promise<Partial<ConfigurationData> | null | undefined>;
  /** There is a session. It has not started yet. */
  onSession(session: SessionData): void;
  /**
   * Starts the adapter of a session: `own` if the app knows one, else what an
   * extension has. False if no extension cares about `own`, so that the app
   * can start it.
   */
  startAdapter(session: string, own?: AdapterData): Promise<boolean>;
  /** A protocol message as JSON. */
  onMessage(session: string, message: string): void;
  onStopAdapter(session: string): void;
  onStarted(session: string): void;
  onEnded(session: string): void;
  onRenamed(session: string, name: string): void;
  onCustomEvent(session: string, event: string, body: unknown): void;
  onActive(session: string | undefined, item: StackItemData | undefined): void;
  /** All of them. `seen`: how many changes by extensions are in there. */
  onBreakpoints(breakpoints: BreakpointData[], seen: number): void;
}

export interface WindowDebug {
  /** Done when the session is on its way, or could not start. */
  start(folder: string | undefined, what: string | ConfigurationData, options: StartData): Promise<boolean>;
  /** One session, or all of them. */
  stop(session?: string): Promise<void>;
  request(session: string, command: string, args: unknown): Promise<unknown>;
  /** What the adapter says about a breakpoint. */
  breakpoint(session: string, id: string): Promise<unknown>;
  onRename(session: string, name: string): void;
  onAddBreakpoints(breakpoints: BreakpointData[]): void;
  onRemoveBreakpoints(ids: string[]): void;
  /** Writes into the Debug Console. */
  onPrint(text: string): void;
  onAdapterMessage(session: string, message: string): void;
  onAdapterLog(session: string, text: string): void;
  onAdapterClosed(session: string, code: number | null): void;
}

/** The scheme of sources that only the adapter has. */
export const DEBUG_SCHEME = "debug";

/** An address, and not a path. One letter is a drive. */
export const isAddress = (path: string): boolean => /^[a-z][a-z\d+.-]+:/i.test(path);

/** Where the source is that an adapter names: an address that only its session can open, or a path. */
export function placeOfSource(source: { path?: string; name?: string; sourceReference?: number }, session: string | undefined): { path: string; query?: string } | undefined {
  if (source.sourceReference) {
    const path = source.path || source.name || t("source {0}", source.sourceReference);
    // Two slashes would begin the name of a server.
    return { path: path.replace(/^\/{2,}/, "/"), query: `${session === undefined ? "" : `session=${encodeURIComponent(session)}&`}ref=${source.sourceReference}` };
  }
  return source.path ? { path: source.path } : undefined;
}
