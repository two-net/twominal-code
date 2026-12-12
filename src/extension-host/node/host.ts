// What the parts of the API have in common: the way to the window, the
// extensions, and what the window said at the start.

import type * as vscode from "vscode";
import type { Remote } from "../protocol/rpc";
import type { InitData, LogLevelName, WindowServices } from "../protocol/services";
import type { Activator } from "./activator";
import type { Extensions } from "./extension";

export interface Host {
  readonly window: Remote<WindowServices>;
  readonly init: InitData;
  readonly extensions: Extensions;
  readonly activator: Activator;
  log(level: LogLevelName, text: string, extension?: string): void;
}

export type Api = typeof vscode;
