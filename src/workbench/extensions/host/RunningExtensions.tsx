// Running Extensions: which extensions have started, why, and how much of
// the host's time each takes (SRS EXT-8).

import { useEffect } from "preact/hooks";
import { t } from "../../../base/l10n";
import type { ExtensionStats } from "../../../extension-host/protocol/services";
import { editors } from "../../editor/editors";
import { openExtensionPage } from "../extensionPages";
import { extensionCatalog } from "../extensionsService";
import { extensionHost, extensionStats, restartExtensions, restartNeeded } from "./hostService";

/** One that kept the others waiting for this long at a time is worth a look. */
const SLOW = 100;

export function openRunningExtensions(): void {
  editors.openInput({ kind: "custom", id: "twominal.runningExtensions", title: t("Running Extensions"), icon: "extensions", single: true, render: () => <RunningExtensions /> }, { preview: false });
}

const time = (ms: number) => (ms < 1 ? "0 ms" : ms < 1000 ? t("{0} ms", Math.round(ms)) : `${(ms / 1000).toFixed(1)} s`);

/** "onLanguage:python" in words. */
export function reasonText(reason: string): string {
  const [event, about] = [reason.split(":")[0], reason.slice(reason.indexOf(":") + 1)];
  switch (event) {
    case "*":
      return t("Starts with the window");
    case "onOtherPrograms":
      return t("For other extensions, which may need it");
    case "onStartupFinished":
      return t("After the window had started");
    case "onCommand":
      return t("Command {0}", about);
    case "onLanguage":
      return reason === event ? t("A file was opened") : t("A file in the language {0} was opened", about);
    case "onView":
      return t("The view {0} was shown", about);
    case "workspaceContains":
      return t("The folder has {0}", about);
    case "api":
      return t("Another extension started it");
    default:
      return extensionCatalog.entry(reason) ? t("{0} needs it", extensionCatalog.entry(reason)!.name) : reason;
  }
}

const STATES: Record<ExtensionStats["state"], string> = { activating: t("Starting"), active: t("Running"), failed: t("Failed") };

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
      <span>{stopped ? t("Extensions have stopped, as the extension host ended unexpectedly or could not start.") : t("Some changes take effect when extensions restart.")}</span>
      <button type="button" class="button button-secondary" onClick={() => void restartExtensions()}>
        {t("Restart Extensions")}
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
        <h1>{t("Running Extensions")}</h1>
        <button type="button" class="button button-secondary" onClick={() => void restartExtensions()}>
          {t("Restart Extensions")}
        </button>
      </header>
      {state === "starting" && <p role="status">{t("Extensions are starting…")}</p>}
      {state === "failed" && (
        <p class="extensions-error" role="alert">
          {t("The extension host does not run.")}
        </p>
      )}
      {!rows.length && state !== "starting" && <p>{t("No extension has started in this window. Each starts when it is needed.")}</p>}
      {!!rows.length && (
        <table class="running-extensions-table">
          <thead>
            <tr>
              <th scope="col">{t("Extension")}</th>
              <th scope="col">{t("State")}</th>
              <th scope="col">{t("Started by")}</th>
              <th scope="col" title={t("Reading its program, and its activation")}>
                {t("Start")}
              </th>
              <th scope="col" title={t("How long it kept the other extensions waiting, all in all")}>
                {t("Busy")}
              </th>
              <th scope="col" title={t("The longest it kept the other extensions waiting at once")}>
                {t("Longest")}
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
