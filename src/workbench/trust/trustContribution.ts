// Workspace trust in the window: the Restricted Mode item in the status bar,
// the page, its command and the context keys (SRS EXT-10).

import { effect } from "@preact/signals";
import { h } from "preact";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors, registerCustomEditor, type CustomInput } from "../editor/editors";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { workspaceTrusted } from "./trust";
import { TrustPage } from "./TrustPage";

const PAGE_ID = "twominal.editor.trust";
const STATUS_ID = "status.workspaceTrust";
const MANAGE = "workbench.trust.manage";

const pageInput = (): CustomInput => ({ kind: "custom", id: PAGE_ID, title: "Workspace Trust", icon: "shield", single: true, render: () => h(TrustPage, {}) });

export function startTrustViews(): void {
  registerCustomEditor(PAGE_ID, pageInput);
  registerCommand({ id: MANAGE, title: "Manage Workspace Trust", category: "Workspaces", run: () => void editors.openInput(pageInput(), { preview: false }) });
  const trusted = createContextKey("isWorkspaceTrusted", workspaceTrusted.peek());
  const enabled = createContextKey("isWorkspaceTrustEnabled", true);
  effect(() => {
    void configuration.version.value;
    enabled.set(settingValue("security.workspace.trust.enabled", true));
    trusted.set(workspaceTrusted.value);
    if (workspaceTrusted.value) removeStatusbarItem(STATUS_ID);
    else
      setStatusbarItem({
        id: STATUS_ID,
        text: "$(shield) Restricted Mode",
        tooltip: "Nothing that this folder brings along is run. Click to manage trust.",
        command: MANAGE,
        alignment: "left",
        priority: 10_000,
        kind: "prominent",
      });
  });
}
