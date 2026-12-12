// What the window and the extension host offer each other (SRS ARC-2). Only
// types: the window's side is in src/workbench/extensions/host, the host's in
// node/.
//
// Objects of the extension API go through `SharedTypes`, so each side has its
// own class for an address, a position or a range.

/** One extension, as the window found it. */
export interface ExtensionData {
  /** As its author wrote it: publisher.name. */
  id: string;
  path: string;
  builtin: boolean;
  /** The manifest with its texts put in, for `Extension.packageJSON`. */
  manifest: Readonly<Record<string, unknown>>;
}

export interface FolderData {
  uri: UriLike;
  name: string;
}

/** An address. Each side has the class of its own package. */
export interface UriLike {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
  readonly fsPath: string;
  toString(skipEncoding?: boolean): string;
}

export interface InitData {
  app: { name: string; version: string; uriScheme: string; language: string; sessionId: string };
  extensions: readonly ExtensionData[];
  workspace: {
    /** None without a folder. Names what is kept for the workspace. */
    id?: string;
    name?: string;
    /** The `.code-workspace` file. */
    file?: UriLike;
    folders: readonly FolderData[];
    trusted: boolean;
  };
  paths: {
    /** Holds `extension-state/` and `extension-storage/`. */
    data: string;
    /** Likewise, for the workspace. */
    workspaceData?: string;
    logs: string;
  };
}

/** What an extension has done so far, for Running Extensions. */
export interface ExtensionStats {
  id: string;
  /** What started it: an activation event, or another extension's id. */
  reason: string;
  state: "activating" | "active" | "failed";
  /** Milliseconds: reading its program, and its `activate()` until that was done. */
  loadTime: number;
  activateTime: number;
  /** Milliseconds it kept the host busy, all in all and at most at once. */
  busyTime: number;
  longest: number;
  error?: string;
}

export type LogLevelName = "trace" | "debug" | "info" | "warn" | "error";

export interface HostServices {
  lifecycle: {
    /** Comes first, and once. Done when the host takes everything else; what starts with the window then starts by itself. */
    start(init: InitData): Promise<void>;
    /** Lets every extension clean up. */
    stop(): Promise<void>;
  };
  extensions: {
    /** Starts the extensions that wait for this. Done when all have started, or could not. */
    activateByEvent(event: string): Promise<void>;
    /** Extensions were enabled or disabled. Gives the ids of those that only a restart ends. */
    change(added: readonly ExtensionData[], removed: readonly string[]): Promise<string[]>;
    stats(): Promise<ExtensionStats[]>;
  };
  commands: {
    run(id: string, args: unknown[]): Promise<unknown>;
  };
}

export interface WindowServices {
  commands: {
    onRegistered(id: string): void;
    onUnregistered(id: string): void;
    run(id: string, args: unknown[]): Promise<unknown>;
    all(): Promise<string[]>;
  };
  extensions: {
    /** Its state has changed. */
    onStats(stats: ExtensionStats): void;
  };
  log: {
    /** A line for the Extension Host's log. */
    onLine(level: LogLevelName, text: string, extension?: string): void;
  };
}

/** What the thread beside the host says, also while an extension keeps the host from saying anything. */
export type WatchdogMessage =
  /** The host does not answer, because of this extension if that could be found out. */
  | { kind: "blocked"; seconds: number; extension?: string }
  | { kind: "running" };
