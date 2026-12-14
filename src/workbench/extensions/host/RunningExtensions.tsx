// Running Extensions: which extensions have started, why, and how much of
// the host's time each takes (SRS EXT-8).

import { useEffect } from "preact/hooks";
import type { ExtensionStats } from "../../../extension-host/protocol/services";
import { editors } from "../../editor/editors";
import { openExtensionPage } from "../extensionPages";
import { extensionCatalog } from "../extensionsService";
import { extensionHost, extensionStats, restartExtensions, restartNeeded } from "./hostService";

/** One that kept the others waiting for this long at a time is worth a look. */
const SLOW = 100;

export function openRunningExtensions(): void {
  editors.openInput({ kind: "custom", id: "twominal.runningExtensions", title: "Running Extensions", icon: "extensions", single: true, render: () => <RunningExtensions /> }, { preview: false });
}

const time = (ms: number) => (ms < 1 ? "0 ms" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** "onLanguage:python" in words. */
export function reasonText(reason: string): string {
  const [event, about] = [reason.split(":")[0], reason.slice(reason.indexOf(":") + 1)];
  switch (event) {
    case "*":
      return "Starts with the window";
    case "onOtherPrograms":
      return "For other extensions, which may need it";
    case "onStartupFinished":
      return "After the window had started";
    case "onCommand":
      return `Command ${about}`;
    case "onLanguage":
      return reason === event ? "A file was opened" : `A file in the language ${about} was opened`;
    case "onView":
      return `The view ${about} was shown`;
    case "workspaceContains":
      return `The folder has ${about}`;
    case "api":
      return "Another extension started it";
    default:
      return extensionCatalog.entry(reason) ? `${extensionCatalog.entry(reason)!.name} needs it` : reason;
  }
}

const STATES: Record<ExtensionStats["state"], string> = { activating: "Starting", active: "Running", failed: "Failed" };

async function refresh(): Promise<void> {
  if (extensionHost.state.peek() !== "running") return;
  const stats = await extensionHost.run?.host.extensions.stats();
  if (stats) extensionStats.value = new Map(stats.map((one) => [one.id.toLowerCase(), one]));
}

/** Why extensions should be started again, if they should. */
export function RestartNote() {
  const stopped = extensionHost.state.value === "failed";
  if (!stopped && !restartNeeded.value.size) return null;
  return (
    <p class="extensions-note extensions-restart" role="status">
      <span>{stopped ? "Extensions have stopped, as the extension host ended unexpectedly or could not start." : "Some changes take effect when extensions restart."}</span>
      <button type="button" class="button button-secondary" onClick={() => void restartExtensions()}>
        Restart Extensions
      </button>
    </p>
  );
}

function RunningExtensions() {
  useEffect(() => {
    const look = () => void refresh().catch(() => undefined);
    look();
    const timer = setInterval(look, 1000);
    return () => clearInterval(timer);
  }, []);
  const state = extensionHost.state.value;
  // The slowest first.
  const rows = [...extensionStats.value.values()].sort((a, b) => b.busyTime + b.loadTime - (a.busyTime + a.loadTime));
  return (
    <div class="extension-page running-extensions">
      <header class="running-extensions-head">
        <h1>Running Extensions</h1>
        <button type="button" class="button button-secondary" onClick={() => void restartExtensions()}>
          Restart Extensions
        </button>
      </header>
      {state === "starting" && <p role="status">Extensions are starting…</p>}
      {state === "failed" && (
        <p class="extensions-error" role="alert">
          The extension host does not run.
        </p>
      )}
      {!rows.length && state !== "starting" && <p>No extension has started in this window. Each starts when it is needed.</p>}
      {!!rows.length && (
        <table class="running-extensions-table">
          <thead>
            <tr>
              <th scope="col">Extension</th>
              <th scope="col">State</th>
              <th scope="col">Started by</th>
              <th scope="col" title="Reading its program, and its activation">
                Start
              </th>
              <th scope="col" title="How long it kept the other extensions waiting, all in all">
                Busy
              </th>
              <th scope="col" title="The longest it kept the other extensions waiting at once">
                Longest
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((one) => {
              const entry = extensionCatalog.entry(one.id);
              return (
                <tr key={one.id}>
                  <td>
                    <button type="button" class="link-button" onClick={() => openExtensionPage(one.id, false)}>
                      {entry?.name ?? one.id}
                    </button>
                    <span class="extensions-publisher">{entry?.version}</span>
                  </td>
                  <td title={one.error} class={one.state === "failed" ? "extensions-error" : undefined}>
                    {STATES[one.state]}
                    {one.error && <div class="running-extensions-why">{one.error}</div>}
                  </td>
                  <td>{reasonText(one.reason)}</td>
                  <td class="running-extensions-time">{time(one.loadTime + one.activateTime)}</td>
                  <td class="running-extensions-time">{time(one.busyTime)}</td>
                  <td class={`running-extensions-time${one.longest >= SLOW ? " running-extensions-slow" : ""}`}>{time(one.longest)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
