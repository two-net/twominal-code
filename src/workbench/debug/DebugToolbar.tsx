// The floating debug toolbar (SRS WB-13): continue or pause, step, restart
// and stop, over the editor while a session runs (`debug.toolBarLocation`).

import { t } from "../../base/l10n";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { keybindingLabel } from "../keybindings/defaults";
import { Codicon } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { debugState, focus, focusedSession, sessions } from "./debugService";

function Button({ icon, title, command, tone, disabled }: { icon: string; title: string; command: string; tone: string; disabled?: boolean }) {
  const key = keybindingLabel(command);
  const label = key ? `${title} (${key})` : title;
  return (
    <button class={`action-button debug-toolbar-${tone}`} title={label} aria-label={label} disabled={disabled} onClick={() => void executeCommand(command)}>
      <Codicon name={icon} />
    </button>
  );
}

/** Floating over the editor, or `docked` in the Run and Debug view's title. */
export function DebugToolbar({ docked = false }: { docked?: boolean }) {
  void configuration.version.value;
  const list = sessions.value;
  if (list.every(({ options }) => options.hideToolbar) || settingValue<string>("debug.toolBarLocation", "floating") !== (docked ? "docked" : "floating")) return null;
  const state = debugState.value;
  const session = focusedSession.value;
  const stopped = state === "stopped";
  const roots = list.filter((s) => !s.parent);
  const attach = session?.isAttach && !session.parent;
  return (
    <div class={docked ? "debug-toolbar docked" : "debug-toolbar"} role="toolbar" aria-label={t("Debug")}>
      {stopped ? (
        <Button icon="debug-continue" title={t("Continue")} command="workbench.action.debug.continue" tone="step" />
      ) : (
        <Button icon="debug-pause" title={t("Pause")} command="workbench.action.debug.pause" tone="step" disabled={state !== "running"} />
      )}
      <Button icon="debug-step-over" title={t("Step Over")} command="workbench.action.debug.stepOver" tone="step" disabled={!stopped} />
      <Button icon="debug-step-into" title={t("Step Into")} command="workbench.action.debug.stepInto" tone="step" disabled={!stopped} />
      <Button icon="debug-step-out" title={t("Step Out")} command="workbench.action.debug.stepOut" tone="step" disabled={!stopped} />
      <Button icon="debug-restart" title={t("Restart")} command="workbench.action.debug.restart" tone="start" />
      {attach ? <Button icon="debug-disconnect" title={t("Disconnect")} command="workbench.action.debug.disconnect" tone="stop" /> : <Button icon="debug-stop" title={t("Stop")} command="workbench.action.debug.stop" tone="stop" />}
      <MenuActions menu="debug/toolBar" hideMore />
      {roots.length > 1 && (
        <select
          class="debug-toolbar-sessions"
          aria-label={t("Debug Session")}
          value={session?.id}
          onChange={(e) => {
            const picked = list.find((s) => s.id === (e.currentTarget as HTMLSelectElement).value);
            if (picked) focus(picked, undefined, undefined, true);
          }}
        >
          {roots.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
