// Updates of the installed agents by themselves (SRS UPD-2). Every window
// looks, but the registry is asked at most once a day for all of them, and
// only if an agent from it is installed. What cannot be verified waits for the
// user on the Agents page (SEC-5). An agent that runs keeps its version until
// it is started again.

import { uncheckedReason } from "../../agent-host/catalog";
import { object } from "../../agent-host/protocol/read";
import { errorMessage } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { mainLog } from "../output/output";
import { appState } from "../session/appState";
import { agentHost, output } from "./agentsService";

export const AUTO_UPDATE_SETTING = "twominal.agents.autoUpdate";
/** The first look waits until the start is done (PERF-1). */
const AFTER_START = 30_000;
const HOURLY = 60 * 60 * 1000;
const DAY = 24 * HOURLY;

const isOn = () => settingValue<unknown>(AUTO_UPDATE_SETTING, true) === true;

const tries = () => object(appState.get("agentUpdates")) ?? {};

/** Whether a window went for this version in the last day: it is still at it, or it failed. */
function tried(id: string, version: string): boolean {
  const last = object(tries()[id]);
  const age = typeof last?.at === "number" ? Date.now() - last.at : -1;
  // A clock that went back must not hold an update up for good.
  return last?.version === version && age >= 0 && age < DAY;
}

/** Installs the newer versions that can be verified. Nobody asked for it, so what goes wrong only goes to the log. */
export async function updateAgents(): Promise<void> {
  const { catalog } = agentHost();
  const ids = catalog.entries.peek().flatMap((entry) => (entry.installed ? [entry.id] : []));
  if (!isOn() || !ids.length) return;
  await catalog.loadRegistry();
  // What cannot be reached now would only fail, and then wait for a day.
  if (catalog.offline.peek()) return;
  for (const id of ids) {
    // As it is by now: one before it may have taken minutes.
    const entry = catalog.entry(id);
    if (!isOn() || !entry?.installed || !entry.update || uncheckedReason(entry.registry?.source) || tried(id, entry.update)) continue;
    const { name, update, installed } = entry;
    appState.set("agentUpdates", { ...tries(), [id]: { version: update, at: Date.now() } });
    try {
      await catalog.install(id, false, (line) => output(name).appendLine(line));
      mainLog.info(`Updated agent ${id} from ${installed.version} to ${update}`);
    } catch (error) {
      mainLog.warn(`Cannot update agent ${id} from ${installed.version} to ${update}: ${errorMessage(error)}`);
    }
  }
}

/** Once the window is up: the first look a while later, then the hourly ones. */
export function afterStartAgentUpdates(): () => void {
  const look = () => void updateAgents().catch((error) => mainLog.warn(`Cannot look for updates of agents: ${errorMessage(error)}`));
  let hourly: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    look();
    hourly = setInterval(look, HOURLY);
  }, AFTER_START);
  return () => {
    clearTimeout(first);
    clearInterval(hourly);
  };
}
