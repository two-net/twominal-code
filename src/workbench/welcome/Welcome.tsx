// Shown in the editor area when nothing is open: the logo, ways to start,
// and a few keys worth knowing.

import logo from "../../assets/logo.svg";
import { executeCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { product } from "../product";

const SHORTCUTS = [
  { command: "workbench.action.showCommands", label: "Show All Commands" },
  { command: "workbench.action.quickOpen", label: "Go to File" },
  { command: "workbench.action.findInFiles", label: "Find in Files" },
  { command: "workbench.action.terminal.toggleTerminal", label: "Toggle Terminal" },
  { command: "workbench.action.openSettings", label: "Open Settings" },
];

export interface StartAction {
  label: string;
  icon: string;
  command: string;
}

export const startActions: StartAction[] = [];

export function Welcome() {
  const shortcuts = SHORTCUTS.map((s) => ({ ...s, key: keybindingLabel(s.command) })).filter((s) => s.key);
  return (
    <div class="welcome" tabIndex={-1}>
      <img class="welcome-logo" src={logo} alt="" width={96} height={96} />
      <h1 class="welcome-name">{product.name}</h1>
      <p class="welcome-version">Version {product.version}</p>
      {startActions.length > 0 && (
        <section class="welcome-section">
          <h2>Start</h2>
          <ul>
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
