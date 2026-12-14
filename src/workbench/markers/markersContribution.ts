// The Problems panel, its status bar counts and commands (SRS WB-14).

import { effect } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { h } from "preact";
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
    title: "Problems",
    order: 10,
    render: () => h(ProblemsView, {}),
    actions: () => h(ProblemsActions, {}),
    badge: () => {
      const c = markerCounts.value;
      return c.errors + c.warnings + c.infos;
    },
  });
  registerCommand({ id: "workbench.actions.view.problems", title: "Focus on Problems View", category: "View", run: () => openPanel(PROBLEMS_VIEW_ID) });
  // Its old name.
  registerCommand({ id: "workbench.action.showErrorsWarnings", title: "Focus on Problems View", f1: false, run: () => openPanel(PROBLEMS_VIEW_ID) });
  registerCommand({ id: "workbench.actions.view.toggleProblems", title: "Toggle Problems (Errors, Warnings, Infos)", category: "View", run: () => togglePanelView(PROBLEMS_VIEW_ID) });
  registerCommand({ id: "workbench.panel.markers.view.focus", title: "Focus on Problems View", category: "Problems", f1: false, run: () => openPanel(PROBLEMS_VIEW_ID) });
  registerCommand({
    id: "problems.action.focusFilter",
    title: "Focus Problems Filter",
    category: "Problems",
    run: () => {
      openPanel(PROBLEMS_VIEW_ID);
      requestAnimationFrame(focusProblemsFilter);
    },
  });
  registerCommand({ id: "workbench.actions.treeView.problems.collapseAll", title: "Collapse All", category: "Problems", run: () => collapseAllProblems() });
  addFocusedPaths(() => (problemRows.focused() ?? []).slice(0, 1).map((marker) => markerPath(marker.resource)));
  registerCommand({ id: "problems.action.copy", title: "Copy", category: "Problems", precondition: "problemFocus", run: problemRows.on((markers) => writeText(copyText(markers))) });
  registerCommand({ id: "problems.action.copyMessage", title: "Copy Message", category: "Problems", precondition: "problemFocus", run: problemRows.on((markers) => writeText(markers.map((m) => m.message).join("\n"))) });
  for (const [name, title, shown] of [
    ["toggleErrors", "Show Errors", problemsFilter.showErrors],
    ["toggleWarnings", "Show Warnings", problemsFilter.showWarnings],
    ["toggleInfos", "Show Infos", problemsFilter.showInfos],
    ["toggleActiveFile", "Show Active File Only", problemsFilter.activeFileOnly],
  ] as const) {
    registerCommand({ id: `workbench.actions.${PROBLEMS_VIEW_ID}.${name}`, title: `Toggle ${title}`, category: "Problems", run: () => void (shown.value = !shown.peek()) });
  }
  registerCommand({ id: "twominal.problems.clearFilters", title: "Clear Filters", category: "Problems", run: clearFilters });
  // F8 and ⇧F8: through every file's problems, as VS Code's "in Files" commands.
  registerCommand({ id: "editor.action.marker.nextInFiles", title: "Go to Next Problem in Files (Error, Warning, Info)", category: "Go", run: () => goToProblem(true) });
  registerCommand({ id: "editor.action.marker.prevInFiles", title: "Go to Previous Problem in Files (Error, Warning, Info)", category: "Go", run: () => goToProblem(false) });

  effect(() => {
    const { errors, warnings, infos } = markerCounts.value;
    const tooltip = errors + warnings + infos === 0 ? "No Problems" : [`Errors: ${errors}`, `Warnings: ${warnings}`, ...(infos ? [`Infos: ${infos}`] : [])].join(", ");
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
