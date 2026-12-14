// Shown in the editor area when nothing is open: the logo, ways to start,
// and a few keys worth knowing.

import { useEffect, useState } from "preact/hooks";
import logo from "../../assets/logo.svg";
import { t } from "../../base/l10n";
import { basename, dirname } from "../../base/paths";
import { recentList, type Recent } from "../../platform/ipc";
import { tildify } from "../ui/paths";
import { executeCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { product } from "../product";

const SHORTCUTS = [
  { command: "workbench.action.showCommands", label: t("Show All Commands") },
  { command: "workbench.action.quickOpen", label: t("Go to File") },
  { command: "workbench.action.findInFiles", label: t("Find in Files") },
  { command: "workbench.action.terminal.toggleTerminal", label: t("Toggle Terminal") },
  { command: "workbench.action.openSettings", label: t("Open Settings") },
];

export interface StartAction {
  label: string;
  icon: string;
  command: string;
}

export const startActions: StartAction[] = [];

/** "app", or "team (Workspace)" for `team.code-workspace`. */
export function recentName(recent: Recent): string {
  const name = basename(recent.path);
  return recent.kind === "workspace" ? t("{0} (Workspace)", name.replace(/\.code-workspace$/i, "")) : name;
}

export function Welcome() {
  const shortcuts = SHORTCUTS.map((s) => ({ ...s, key: keybindingLabel(s.command) })).filter((s) => s.key);
  const [recent, setRecent] = useState<Recent[]>([]);
  useEffect(() => {
    recentList().then(
      (list) => setRecent(list.filter((r) => (r.kind === "folder" || r.kind === "workspace") && r.path !== product.target?.path).slice(0, 5)),
      () => setRecent([]),
    );
  }, []);
  return (
    <div class="welcome" tabIndex={-1}>
      <img class="welcome-logo" src={logo} alt="" width={96} height={96} />
      <h1 class="welcome-name">{product.name}</h1>
      <p class="welcome-version">{t("Version {0}", product.version)}</p>
      {startActions.length > 0 && (
        <section class="welcome-section">
          <h2>{t("Start")}</h2>
          <ul role="list">
            {startActions.map((action) => (
              <li key={action.command}>
                <button class="link-button" onClick={() => void executeCommand(action.command)}>
                  <span class={`codicon codicon-${action.icon}`} aria-hidden="true" /> {action.label}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {recent.length > 0 && (
        <section class="welcome-section">
          <h2>{t("Recent")}</h2>
          <ul role="list">
            {recent.map((r) => (
              <li key={r.path} class="welcome-recent">
                <button class="link-button" onClick={() => void executeCommand("_workbench.openRecent", { path: r.path })}>
                  {recentName(r)}
                </button>
                <span class="welcome-recent-path">{tildify(dirname(r.path))}</span>
              </li>
            ))}
          </ul>
          <button class="link-button" onClick={() => void executeCommand("workbench.action.openRecent")}>
            {t("More...")}
          </button>
        </section>
      )}
      {shortcuts.length > 0 && (
        <dl class="welcome-shortcuts">
          {shortcuts.map((s) => (
            <div key={s.command}>
              <dt>{s.label}</dt>
              <dd>
                <kbd>{s.key}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
