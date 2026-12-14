// Workspace trust in the window: the Restricted Mode item in the status bar,
// the page, its command and the context keys (SRS EXT-10).

import { effect } from "@preact/signals";
import { h } from "preact";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors, registerCustomEditor, type CustomInput } from "../editor/editors";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { tildify } from "../ui/paths";
import { askForTrust, forgetPaths, trustedPaths, workspaceTrusted } from "./trust";
import { addFolder, TrustPage } from "./TrustPage";

const PAGE_ID = "twominal.editor.trust";
const STATUS_ID = "status.workspaceTrust";
const MANAGE = "workbench.trust.manage";

const pageInput = (): CustomInput => ({ kind: "custom", id: PAGE_ID, title: t("Workspace Trust"), icon: "shield", single: true, render: () => h(TrustPage, {}) });

export function startTrustViews(): void {
  registerCustomEditor(PAGE_ID, pageInput);
  registerCommand({ id: MANAGE, title: t("Manage Workspace Trust"), category: t("Workspaces"), run: () => void editors.openInput(pageInput(), { preview: false }) });
  // An extension can run commands, too: trust is given only in a dialog.
  registerCommand({ id: "twominal.trust.trustWorkspace", title: t("Trust This Workspace..."), category: t("Workspaces"), precondition: "!isWorkspaceTrusted", run: () => askForTrust(true) });
  registerCommand({ id: "twominal.trust.addFolder", title: t("Add Trusted Folder..."), category: t("Workspaces"), run: addFolder });
  registerCommand({
    id: "twominal.trust.removeFolder",
    title: t("Stop Trusting a Folder..."),
    category: t("Workspaces"),
    run: async () => {
      const items = trustedPaths.peek().map((path) => ({ label: tildify(path), path }));
      if (!items.length) return void notifications.info(t("You have not trusted any folder."));
      const picked = await quickInput.pick(items, { placeholder: t("Choose a folder that you do not trust any more") });
      if (picked) await forgetPaths([picked.path]);
    },
  });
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
        text: t("$(shield) Restricted Mode"),
        tooltip: t("Nothing that this folder brings along is run. Click to manage trust."),
        command: MANAGE,
        alignment: "left",
        priority: 10_000,
        kind: "prominent",
      });
  });
}
