// The Timeline view: where it is, its commands with VS Code's ids, and its
// settings.

import { computed, effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { createContextKey } from "../context";
import { focusedPaths } from "../ui/focusedPaths";
import { startGitTexts } from "../scm/gitTexts";
import { registerPane, revealPane, setPaneContent } from "../views/paneRegistry";
import { startGitTimeline } from "./gitTimeline";
import { awaitsTimeline, following, followTimeline, forWorkspace, hasWorkspaceSource, model, reading, refresh, showTimeline, sources, target, VIEW } from "./timeline";
import { filterTimeline, registerTimelineItemCommands, TimelineActions, TimelineView } from "./TimelineView";

const SECTION = `${t("Extensions")} › Git`;

export function startTimeline(): void {
  registerSettings([
    { key: "timeline.pageSize", type: "number", default: 50, description: t("How many items the Timeline view reads from each source at a time."), category: t("Features › Timeline") },
    { key: "git.timeline.date", type: "string", enum: ["committed", "authored"], enumDescriptions: [t("When it was committed."), t("When it was written.")], default: "committed", description: t("Which date of a commit the Timeline view shows."), category: SECTION },
    { key: "git.timeline.showAuthor", type: "boolean", default: true, description: t("Whether the Timeline view shows who wrote a commit."), category: SECTION },
    { key: "git.timeline.showUncommitted", type: "boolean", default: true, description: t("Whether the Timeline view shows changes that are not committed yet."), category: SECTION },
  ]);
  startGitTexts();
  const has = createContextKey("timelineHasProvider", false);
  const whole = createContextKey("timelineForWorkspace", false);
  effect(() => {
    has.set(sources.value.length > 0 || awaitsTimeline.value);
    whole.set(forWorkspace.value);
  });
  registerPane({ id: VIEW, container: "workbench.view.explorer", name: t("Timeline"), when: "timelineHasProvider", visibility: "collapsed", size: 1 });
  setPaneContent(VIEW, {
    render: () => <TimelineView />,
    actions: () => <TimelineActions />,
    description: computed(() => (forWorkspace.value ? t("Workspace") : target.value && basename(target.value.path))),
    busy: computed(() => reading.value > 0),
    focus: () => model.viewport?.focus(),
  });
  registerCommand({ id: "files.openTimeline", title: t("Open Timeline"), category: t("File"), precondition: "timelineHasProvider", run: (resource?: string | { fsPath: string }) => {
    const of = resource ?? focusedPaths()[0];
    if (of) showTimeline(typeof of === "string" ? monaco.Uri.file(of) : monaco.Uri.from(of as monaco.Uri));
    revealPane(VIEW);
  } });
  registerCommand({ id: "timeline.refresh", title: t("Refresh Timeline"), category: t("Timeline"), precondition: "timelineHasProvider", run: refresh });
  registerCommand({ id: "timeline.toggleFollowActiveEditor", title: t("Pin or Unpin the Current Timeline"), category: t("Timeline"), precondition: "timelineHasProvider", run: () => void (following.value = !following.peek()) });
  registerCommand({ id: "timeline.showWorkspace", title: t("Show the Timeline of the Workspace"), category: t("Timeline"), precondition: "timelineHasProvider", run: () => {
    if (hasWorkspaceSource.peek()) forWorkspace.value = true;
    revealPane(VIEW);
  } });
  registerCommand({ id: "twominal.timeline.showActiveFile", title: t("Show the Timeline of the Active File"), category: t("Timeline"), precondition: "timelineForWorkspace", run: () => {
    forWorkspace.value = false;
    revealPane(VIEW);
  } });
  registerCommand({ id: "twominal.timeline.filter", title: t("Filter Timeline..."), category: t("Timeline"), precondition: "timelineHasProvider", run: filterTimeline });
  registerTimelineItemCommands();
  startGitTimeline();
  followTimeline();
}
