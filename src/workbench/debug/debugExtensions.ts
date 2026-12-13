// What extensions know about debugging, for the debug service (SRS EXT-6):
// the extension host fills this in. Without one, nothing is known.

import type { AdapterLaunch } from "../../platform/ipc";
import type { ResolveStep, SessionData } from "../../extension-host/protocol/debug";
import type { DapTransport } from "./dapClient";
import type { LaunchConfig } from "./launchConfig";

export interface DebugExtensions {
  /** Configurations to begin a launch.json with, or those for the workspace as it is now. */
  provide(type: string, dynamic: boolean, folder: string | undefined): Promise<LaunchConfig[]>;
  /** The types of those that run now, with configurations for the workspace as it is. */
  dynamicTypes(): Promise<string[]>;
  /** Completes a configuration. Undefined: do not start. Null: do not start, and show what it is from. */
  resolve(step: ResolveStep, type: string, folder: string | undefined, configuration: Partial<LaunchConfig>): Promise<Partial<LaunchConfig> | null | undefined>;
  /** An adapter that an extension starts, or listens to. Undefined: no extension cares, so the app starts `launch`. */
  connect(session: SessionData, launch: AdapterLaunch | undefined): Promise<DapTransport | undefined>;
}

export let debugExtensions: DebugExtensions = {
  provide: async () => [],
  dynamicTypes: async () => [],
  resolve: async (_step, _type, _folder, configuration) => configuration,
  connect: async () => undefined,
};
export function setDebugExtensions(extensions: DebugExtensions): void {
  debugExtensions = extensions;
}
