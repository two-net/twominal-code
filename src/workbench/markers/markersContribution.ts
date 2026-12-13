// The Problems panel, its status bar counts and commands (SRS WB-14).

import { effect } from "@preact/signals";
import { h } from "preact";
import { registerCommand } from "../commands";
import { createContextKey } from "../context";
import { setStatusbarItem } from "../statusbar/statusbar";
import { openPanel, registerPanelView, togglePanelView } from "../views/views";
import { goToProblem } from "./markerNavigation";
import { markerCounts, PROBLEMS_VIEW_ID, startMarkers } from "./markers";
import { collapseAllProblems, focusProblemsFilter, ProblemsActions, ProblemsView } from "./ProblemsView";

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
  registerCommand({ id: "workbench.actions.treeView.problems.collapseAll", title: "Collapse All", category: "Problems", f1: false, run: () => collapseAllProblems() });
  // F8 and ⇧F8: through every file's problems, as VS Code's "in Files" commands.
  registerCommand({ id: "editor.action.marker.nextInFiles", title: "Go to Next Problem in Files (Error, Warning, Info)", category: "Go", run: () => goToProblem(true) });
  registerCommand({ id: "editor.action.marker.prevInFiles", title: "Go to Previous Problem in Files (Error, Warning, Info)", category: "Go", run: () => goToProblem(false) });

  // VS Code's ⌘F in the panel tests which view has focus.
  const focusedView = createContextKey<string>("focusedView", "");
  document.addEventListener("focusin", (e) => {
    const inProblems = (e.target as HTMLElement | null)?.closest?.(".problems-view, .problems-filter");
    if (inProblems) focusedView.set(PROBLEMS_VIEW_ID);
    else if (focusedView.get() === PROBLEMS_VIEW_ID) focusedView.set("");
  });

  effect(() => {
    const { errors, warnings, infos } = markerCounts.value;
    const tooltip = errors + warnings + infos === 0 ? "No Problems" : [`Errors: ${errors}`, `Warnings: ${warnings}`, ...(infos ? [`Infos: ${infos}`] : [])].join(", ");
    setStatusbarItem({
      id: "status.problems",
      text: `$(error) ${errors}  $(warning) ${warnings}${infos ? `  $(info) ${infos}` : ""}`,
      tooltip,
      command: "workbench.actions.view.toggleProblems",
      alignment: "left",
      priority: 50,
    });
  });
}
