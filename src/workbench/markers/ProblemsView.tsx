// The Problems panel: every marker, grouped by file, most severe first, with
// VS Code's filter box (text, !text to leave out, globs for files) and
// severity toggles.

import { signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { basename, dirname } from "../../base/paths";
import { matchGlob } from "../../base/glob";
import { executeCommand } from "../commands";
import { editors, inputPath } from "../editor/editors";
import { useAnnounced } from "../accessibility/useAnnounced";
import { showContextMenu } from "../ui/contextMenu";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { shown } from "../ui/paths";
import { moveBetweenRows } from "../ui/rowKeys";
import { rowKind } from "../ui/rowKind";
import { vimActive } from "../vim/vimMode";
import { relativeLabel, workspaceRelative } from "../workspace";
import { markerPath, markersVersion, MarkerSeverity, readMarkers, PROBLEMS_VIEW_ID, type Marker } from "./markers";
import { openMarker } from "./markerNavigation";

export const problemsFilter = {
  text: signal(""),
  showErrors: signal(true),
  showWarnings: signal(true),
  showInfos: signal(true),
  activeFileOnly: signal(false),
};
const collapsed = signal<ReadonlySet<string>>(new Set());
/** The problems of a row: one, or all those of a file. */
export const problemRows = rowKind<readonly Marker[]>("problemFocus");
let filterInput: HTMLInputElement | null = null;

export function focusProblemsFilter(): void {
  filterInput?.focus();
  filterInput?.select();
}

export function collapseAllProblems(): void {
  collapsed.value = new Set(groupMarkers(readMarkers()).map((g) => g.path));
}

export function severityIcon(severity: number): { name: string; color: string; label: string } {
  if (severity === MarkerSeverity.Error) return { name: "error", color: "var(--wb-error)", label: t("Error") };
  if (severity === MarkerSeverity.Warning) return { name: "warning", color: "var(--wb-warning)", label: t("Warning") };
  return { name: "info", color: "var(--wb-info)", label: t("Info") };
}

export interface MarkerGroup {
  path: string;
  markers: Marker[];
}

/** Files by their most severe marker, then path; each file's markers by severity, then position. */
export function groupMarkers(markers: readonly Marker[]): MarkerGroup[] {
  const byPath = new Map<string, Marker[]>();
  for (const m of markers) {
    const path = markerPath(m.resource);
    byPath.set(path, [...(byPath.get(path) ?? []), m]);
  }
  const groups = [...byPath].map(([path, list]) => ({
    path,
    markers: list.sort((a, b) => b.severity - a.severity || a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn),
  }));
  return groups.sort((a, b) => b.markers[0]!.severity - a.markers[0]!.severity || a.path.localeCompare(b.path));
}

const codeOf = (m: Marker) => (typeof m.code === "string" ? m.code : m.code?.value);

/**
 * VS Code's filter: comma-separated terms; a term with `*` or `/` is a glob
 * for the file (`!` before it leaves those files out), `!text` leaves out
 * problems with that text, other text must appear in the message, source,
 * code or file name.
 */
export function filterMarkers(markers: readonly Marker[], text: string): Marker[] {
  const terms = text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (terms.length === 0) return [...markers];
  const includeGlobs: string[] = [];
  const excludeGlobs: string[] = [];
  const includeText: string[] = [];
  const excludeText: string[] = [];
  for (const term of terms) {
    const negated = term.startsWith("!");
    const body = negated ? term.slice(1) : term;
    if (!body) continue;
    if (/[*/?]/.test(body)) (negated ? excludeGlobs : includeGlobs).push(body);
    else (negated ? excludeText : includeText).push(body.toLowerCase());
  }
  return markers.filter((m) => {
    const path = markerPath(m.resource);
    const rel = workspaceRelative(path) ?? path;
    const glob = (g: string) => matchGlob(g.startsWith("**/") || g.startsWith("/") ? g : `**/${g}`, rel) || matchGlob(g, path);
    if (excludeGlobs.some(glob)) return false;
    if (includeGlobs.length && !includeGlobs.some(glob)) return false;
    const haystack = `${m.message}\n${m.source ?? ""}\n${codeOf(m) ?? ""}\n${basename(path)}`.toLowerCase();
    if (excludeText.some((t) => haystack.includes(t))) return false;
    // Text alone (no glob) matches when any term does, as in VS Code.
    if (includeText.length && !includeText.some((t) => haystack.includes(t))) return false;
    return true;
  });
}

function visibleMarkers(): Marker[] {
  void markersVersion.value;
  const f = problemsFilter;
  const active = f.activeFileOnly.value ? (editors.activeEntry.value ? inputPath(editors.activeEntry.value.input) : undefined) : undefined;
  const bySeverity = readMarkers().filter((m) => {
    if (m.severity === MarkerSeverity.Error) return f.showErrors.value;
    if (m.severity === MarkerSeverity.Warning) return f.showWarnings.value;
    return f.showInfos.value;
  });
  const inFile = f.activeFileOnly.value ? bySeverity.filter((m) => markerPath(m.resource) === active) : bySeverity;
  return filterMarkers(inFile, f.text.value);
}

export function ProblemsView() {
  const all = readMarkers();
  void markersVersion.value;
  const groups = groupMarkers(visibleMarkers());
  const filtered = problemsFilter.text.value.trim() !== "" || problemsFilter.activeFileOnly.value || !problemsFilter.showErrors.value || !problemsFilter.showWarnings.value || !problemsFilter.showInfos.value;
  const count = groups.reduce((sum, group) => sum + group.markers.length, 0);
  useAnnounced(filtered ? (count === 1 ? "1 problem" : count ? t("{0} problems", count) : t("No problems match the filter")) : undefined, "problems");
  if (groups.length === 0) {
    return (
      <div class="problems-view problems-empty" data-pane={PROBLEMS_VIEW_ID}>
        {all.length === 0 || !filtered ? (
          t("No problems have been detected in the workspace.")
        ) : (
          <>
            {t("No results found with provided filter criteria.")}{" "}
            <button type="button" class="link-button" onClick={() => void executeCommand("twominal.problems.clearFilters")}>
              {t("Clear Filters")}
            </button>
          </>
        )}
      </div>
    );
  }
  return (
    <div class="problems-view" data-pane={PROBLEMS_VIEW_ID} role="tree" aria-label={t("Problems")} data-vim-keys onKeyDown={onListKey}>
      {groups.map((group, i) => (
        <FileGroup key={group.path} group={group} first={i === 0} />
      ))}
    </div>
  );
}

export function clearFilters(): void {
  problemsFilter.text.value = "";
  problemsFilter.showErrors.value = true;
  problemsFilter.showWarnings.value = true;
  problemsFilter.showInfos.value = true;
  problemsFilter.activeFileOnly.value = false;
}

function FileGroup({ group, first }: { group: MarkerGroup; first: boolean }) {
  const isCollapsed = collapsed.value.has(group.path);
  const toggle = () => {
    const next = new Set(collapsed.peek());
    if (isCollapsed) next.delete(group.path);
    else next.add(group.path);
    collapsed.value = next;
  };
  const dir = relativeLabel(dirname(group.path));
  return (
    <div class="problems-group" role="group">
      <div
        ref={problemRows.row(group.markers)}
        class="problems-row problems-file"
        data-autofocus={first || undefined}
        role="treeitem"
        aria-level={1}
        aria-expanded={!isCollapsed}
        aria-label={[basename(group.path), dir, plural(group.markers.length, "1 problem", "{0} problems")].filter(Boolean).join(", ")}
        tabIndex={0}
        title={shown(group.path)}
        onClick={toggle}
        onContextMenu={(e) => {
          e.preventDefault();
          void showContextMenu([
            { label: t("Copy"), command: "problems.action.copy", args: [group.markers] },
            { label: t("Copy Message"), command: "problems.action.copyMessage", args: [group.markers] },
          ]);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || e.key === (isCollapsed ? "ArrowRight" : "ArrowLeft")) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <Codicon name={isCollapsed ? "chevron-right" : "chevron-down"} class="problems-twistie" />
        <FileIcon path={group.path} class="problems-file-icon" />
        <span class="problems-file-name">{basename(group.path)}</span>
        {dir && dirname(group.path) !== group.path && <span class="problems-file-dir">{dir}</span>}
        <span class="problems-count">{group.markers.length}</span>
      </div>
      {!isCollapsed && group.markers.map((m, i) => <MarkerRow key={i} marker={m} />)}
    </div>
  );
}

function MarkerRow({ marker }: { marker: Marker }) {
  const icon = severityIcon(marker.severity);
  const code = codeOf(marker);
  const source = marker.source ? (code ? `${marker.source}(${code})` : marker.source) : code;
  const open = (preview: boolean) => void openMarker(marker, { preview, preserveFocus: preview });
  return (
    <div
      ref={problemRows.row([marker])}
      class="problems-row problems-marker"
      role="treeitem"
      aria-level={2}
      aria-label={[`${icon.label}: ${marker.message}`, source, t("line {0}, column {1}", marker.startLineNumber, marker.startColumn)].filter(Boolean).join(", ")}
      tabIndex={0}
      title={`${marker.message}${source ? ` ${source}` : ""} [${t("Ln {0}, Col {1}", marker.startLineNumber, marker.startColumn)}]`}
      onClick={() => open(true)}
      onDblClick={() => open(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter") open(false);
        // Space shows it and stays here, as a click does.
        else if (e.key === " ") open(true);
        else if (e.key === "ArrowLeft") e.currentTarget.closest(".problems-group")?.querySelector<HTMLElement>(".problems-file")?.focus();
        else return;
        e.preventDefault();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void showContextMenu([
          { label: t("Copy"), command: "problems.action.copy", args: [[marker]] },
          { label: t("Copy Message"), command: "problems.action.copyMessage", args: [[marker]] },
        ]);
      }}
    >
      <Codicon name={icon.name} class="problems-severity" style={{ color: icon.color }} aria-label={icon.label} />
      <span class="problems-message">{marker.message.split("\n")[0]}</span>
      {source && <span class="problems-source">{source}</span>}
      <span class="problems-position">
        {t("[Ln {0}, Col {1}]", marker.startLineNumber, marker.startColumn)}
      </span>
    </div>
  );
}

/** As VS Code copies them, for programs. */
export const copyText = (markers: readonly Marker[]): string =>
  JSON.stringify(
    markers.map((m) => ({
      resource: m.resource.toString(),
      owner: m.owner,
      code: codeOf(m),
      severity: m.severity,
      message: m.message,
      source: m.source,
      startLineNumber: m.startLineNumber,
      startColumn: m.startColumn,
      endLineNumber: m.endLineNumber,
      endColumn: m.endColumn,
    })),
    null,
    "\t",
  );

function onListKey(e: KeyboardEvent): void {
  if (e.key === "/" && vimActive.peek()) {
    e.preventDefault();
    focusProblemsFilter();
  } else moveBetweenRows(e, ".problems-row");
}

/** The panel's actions: the filter box, its menu, Collapse All. */
export function ProblemsActions() {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    filterInput = input.current;
    return () => {
      if (filterInput === input.current) filterInput = null;
    };
  }, []);
  const f = problemsFilter;
  const narrowed = !f.showErrors.value || !f.showWarnings.value || !f.showInfos.value || f.activeFileOnly.value;
  return (
    <>
      <input
        ref={input}
        class="input problems-filter"
        data-pane={PROBLEMS_VIEW_ID}
        placeholder={t("Filter (e.g. text, **/*.ts, !**/node_modules/**)")}
        aria-label={t("Filter problems")}
        value={f.text.value}
        onInput={(e) => (f.text.value = (e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && f.text.peek()) {
            e.preventDefault();
            e.stopPropagation();
            f.text.value = "";
          }
        }}
      />
      <button
        class={`action-button${narrowed ? " checked" : ""}`}
        title={t("More Filters...")}
        aria-label={narrowed ? t("More Filters, some are on") : t("More Filters")}
        aria-haspopup="menu"
        onClick={() =>
          void showContextMenu([
            { label: t("Show Errors"), checked: f.showErrors.peek(), command: `workbench.actions.${PROBLEMS_VIEW_ID}.toggleErrors` },
            { label: t("Show Warnings"), checked: f.showWarnings.peek(), command: `workbench.actions.${PROBLEMS_VIEW_ID}.toggleWarnings` },
            { label: t("Show Infos"), checked: f.showInfos.peek(), command: `workbench.actions.${PROBLEMS_VIEW_ID}.toggleInfos` },
            "-",
            { label: t("Show Active File Only"), checked: f.activeFileOnly.peek(), command: `workbench.actions.${PROBLEMS_VIEW_ID}.toggleActiveFile` },
          ])
        }
      >
        <Codicon name="filter" />
      </button>
      <button class="action-button" title={t("Collapse All")} aria-label={t("Collapse All")} onClick={() => void executeCommand("workbench.actions.treeView.problems.collapseAll")}>
        <Codicon name="collapse-all" />
      </button>
    </>
  );
}
