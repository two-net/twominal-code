// What the workbench keeps for every window: `workbench` in the file
// `<data>/state.json`, which the user can read and change (SRS ARC-6). What
// belongs to one workspace is in its session (`session.ts`). Nothing is kept
// in the web view's own storage, where nobody would find it.

import { appStateRead, appStateWrite, errorMessage, onAppStateChanged } from "../../platform/ipc";
import { mainLog } from "../output/output";

/** What there is. README.md says the same. */
export type AppStateKey =
  /** The ids of the commands that the palette ran, the last one first. */
  | "recentCommands"
  /** When the extension registry was last asked about updates (`at`), and the newer versions it had (`updates`). */
  | "extensionUpdates"
  /** The version of each agent that was last installed without being asked for, or tried (`version`), and when (`at`). */
  | "agentUpdates";

const values = new Map<string, unknown>();
const put = (key: string, value: unknown) => void (value === undefined || value === null ? values.delete(key) : values.set(key, value));

/** Reads it, and hears from then on of what other windows change. `label` is this window's. */
export async function startAppState(label: string): Promise<void> {
  await onAppStateChanged(({ window, key, value }) => {
    if (window !== label) put(key, value);
  });
  for (const [key, value] of Object.entries(await appStateRead())) put(key, value);
}

export const appState = {
  /** As it is in the file, where the user may have changed it: look at what it is before using it. */
  get: (key: AppStateKey): unknown => values.get(key),
  /** Undefined takes it away. */
  set(key: AppStateKey, value: unknown): void {
    put(key, value);
    // It holds in this window even so.
    void appStateWrite(key, value).catch((error: unknown) => mainLog.warn(`Cannot keep ${key}: ${errorMessage(error)}`));
  },
};
