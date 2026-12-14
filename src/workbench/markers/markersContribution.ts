// The Problems panel, its status bar counts and commands (SRS WB-14).

import { effect } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { h } from "preact";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { addFocusedPaths } from "../ui/focusedPaths";
import { setStatusbarItem } from "../statusbar/statusbar";
import { openPanel, registerPanelView, togglePanelView } from "../views/views";
import { goToProblem } from "./markerNavigation";
import { markerCounts, markerPath, PROBLEMS_VIEW_ID, startMarkers } from "./markers";
import { clearFilters, collapseAllProblems, copyText, focusProblemsFilter, problemRows, ProblemsActions, problemsFilter, ProblemsView } from "./ProblemsView";

export function startProblems(): void {
  startMarkers();
  registerPanelView({
    id: PROBLEMS_VIEW_ID,
    title: t("Problems"),
    order: 10,
    render: () => h(ProblemsView, {}),
    actions: () => h(ProblemsActions, {}),
    badge: () => {
      const c = markerCounts.value;
      return c.errors + c.warnings + c.infos;
    },
  });
  registerCommand({ id: "workbench.actions.view.problems", title: t("Focus on Problems View"), category: t("View"), run: () => openPanel(PROBLEMS_VIEW_ID) });
  // Its old name.
  registerCommand({ id: "workbench.action.showErrorsWarnings", title: t("Focus on Problems View"), f1: false, run: () => openPanel(PROBLEMS_VIEW_ID) });
  registerCommand({ id: "workbench.actions.view.toggleProblems", title: t("Toggle Problems (Errors, Warnings, Infos)"), category: t("View"), run: () => togglePanelView(PROBLEMS_VIEW_ID) });
  registerCommand({ id: "workbench.panel.markers.view.focus", title: t("Focus on Problems View"), category: t("Problems"), f1: false, run: () => openPanel(PROBLEMS_VIEW_ID) });
  registerCommand({
    id: "problems.action.focusFilter",
    title: t("Focus Problems Filter"),
    category: t("Problems"),
    run: () => {
      openPanel(PROBLEMS_VIEW_ID);
      requestAnimationFrame(focusProblemsFilter);
    },
  });
  registerCommand({ id: "workbench.actions.treeView.problems.collapseAll", title: t("Collapse All"), category: t("Problems"), run: () => collapseAllProblems() });
  addFocusedPaths(() => (problemRows.focused() ?? []).slice(0, 1).map((marker) => markerPath(marker.resource)));
  registerCommand({ id: "problems.action.copy", title: t("Copy"), category: t("Problems"), precondition: "problemFocus", run: problemRows.on((markers) => writeText(copyText(markers))) });
  registerCommand({ id: "problems.action.copyMessage", title: t("Copy Message"), category: t("Problems"), precondition: "problemFocus", run: problemRows.on((markers) => writeText(markers.map((m) => m.message).join("\n"))) });
  for (const [name, title, shown] of [
    ["toggleErrors", t("Toggle Show Errors"), problemsFilter.showErrors],
    ["toggleWarnings", t("Toggle Show Warnings"), problemsFilter.showWarnings],
    ["toggleInfos", t("Toggle Show Infos"), problemsFilter.showInfos],
    ["toggleActiveFile", t("Toggle Show Active File Only"), problemsFilter.activeFileOnly],
  ] as const) {
    registerCommand({ id: `workbench.actions.${PROBLEMS_VIEW_ID}.${name}`, title, category: t("Problems"), run: () => void (shown.value = !shown.peek()) });
  }
  registerCommand({ id: "twominal.problems.clearFilters", title: t("Clear Filters"), category: t("Problems"), run: clearFilters });
  // F8 and ⇧F8: through every file's problems, as VS Code's "in Files" commands.
  registerCommand({ id: "editor.action.marker.nextInFiles", title: t("Go to Next Problem in Files (Error, Warning, Info)"), category: t("Go"), run: () => goToProblem(true) });
  registerCommand({ id: "editor.action.marker.prevInFiles", title: t("Go to Previous Problem in Files (Error, Warning, Info)"), category: t("Go"), run: () => goToProblem(false) });

  effect(() => {
    const { errors, warnings, infos } = markerCounts.value;
    const tooltip = errors + warnings + infos === 0 ? t("No Problems") : [t("Errors: {0}", errors), t("Warnings: {0}", warnings), ...(infos ? [t("Infos: {0}", infos)] : [])].join(", ");
    setStatusbarItem({
      id: "status.problems",
      text: `$(error) ${errors}  $(warning) ${warnings}${infos ? `  $(info) ${infos}` : ""}`,
      tooltip,
      label: tooltip,
      command: "workbench.actions.view.toggleProblems",
      alignment: "left",
      priority: 50,
    });
  });
}
