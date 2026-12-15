// The first-run setup and the "Import Settings from VS Code…" command
// (SRS WB-15). On the first launch, one window lets you turn Vim mode off (A3)
// and, when it finds VS Code's settings, offers to import them; choosing or
// closing the tab ends the first run (`firstRunCompleted` in state.json).

import { effect } from "@preact/signals";
import { h } from "preact";
import { t } from "../../base/l10n";
import { firstRunClaim, firstRunComplete } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { closeEntries } from "../editor/editorActions";
import { editors, registerCustomEditor, type CustomInput } from "../editor/editors";
import { mainLog } from "../output/output";
import { firstRunDecided, firstRunPending, ImportEditor } from "./ImportEditor";
import { findImportSources } from "./vscodeImport";

export const IMPORT_EDITOR_ID = "workbench.editor.importFromVSCode";

function closeImportEditor(): void {
  for (const group of editors.groups.peek()) {
    const entry = group.find(IMPORT_EDITOR_ID);
    if (entry) void closeEntries(group, [entry]);
  }
}

const importInput = (): CustomInput => ({
  kind: "custom",
  id: IMPORT_EDITOR_ID,
  title: firstRunPending.peek() ? t("Welcome") : t("Import from VS Code"),
  icon: "desktop-download",
  render: () => h(ImportEditor, { onClose: closeImportEditor }),
});
registerCustomEditor(IMPORT_EDITOR_ID, importInput);

const isOpen = () => editors.groups.value.some((g) => g.editors.value.some((e) => e.input.id === IMPORT_EDITOR_ID));

async function openImportEditor(): Promise<void> {
  await findImportSources();
  editors.openInput(importInput(), { preview: false });
}

/** Opens the setup in the window that claims the first run. */
async function offerFirstRun(): Promise<void> {
  if (!(await firstRunClaim().catch(() => false))) return;
  await findImportSources();
  firstRunPending.value = true;
  editors.openInput(importInput(), { preview: false });
  // Ends with a choice in the tab, or with the tab closed.
  let seen = false;
  const stop = effect(() => {
    const open = isOpen();
    seen ||= open;
    if (firstRunDecided.value || (seen && !open)) {
      queueMicrotask(() => stop());
      firstRunPending.value = false;
      void firstRunComplete().catch((err) => mainLog.error(`Cannot record the first run: ${err}`));
    }
  });
}

export function startImport(): void {
  registerCommand({
    id: "workbench.action.importVSCodeSettings",
    title: t("Import Settings from VS Code..."),
    category: t("Preferences"),
    run: () => openImportEditor(),
  });
  void offerFirstRun();
}
