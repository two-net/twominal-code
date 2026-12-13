// The Timeline view: where it is, its commands with VS Code's ids, and its
// settings.

import { computed, effect } from "@preact/signals";
import { basename } from "../../base/paths";
import { registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { createContextKey } from "../context";
import { startGitTexts } from "../scm/gitTexts";
import { scm } from "../scm/scmService";
import { registerPane, revealPane, setPaneContent } from "../views/paneRegistry";
import { following, followTimeline, model, reading, refresh, showTimeline, target, VIEW } from "./timeline";
import { TimelineActions, TimelineView } from "./TimelineView";

export function startTimeline(): void {
  registerSettings([
    { key: "timeline.pageSize", type: "number", default: 50, description: "How many commits the Timeline view reads at a time.", category: "Features › Timeline" },
    { key: "git.timeline.date", type: "string", enum: ["committed", "authored"], enumDescriptions: ["When it was committed.", "When it was written."], default: "committed", description: "Which date of a commit the Timeline view shows.", category: "Extensions › Git" },
    { key: "git.timeline.showAuthor", type: "boolean", default: true, description: "Whether the Timeline view shows who wrote a commit.", category: "Extensions › Git" },
    { key: "git.timeline.showUncommitted", type: "boolean", default: true, description: "Whether the Timeline view shows changes that are not committed yet.", category: "Extensions › Git" },
  ]);
  startGitTexts();
  const has = createContextKey("timelineHasProvider", false);
  effect(() => has.set(scm.repositories.value.length > 0));
  registerPane({ id: VIEW, container: "workbench.view.explorer", name: "Timeline", when: "timelineHasProvider", visibility: "collapsed", size: 1 });
  setPaneContent(VIEW, {
    render: () => <TimelineView />,
    actions: () => <TimelineActions />,
    description: computed(() => target.value && basename(target.value)),
    busy: computed(() => reading.value > 0),
    focus: () => model.viewport?.focus(),
  });
  registerCommand({ id: "files.openTimeline", title: "Open Timeline", category: "File", precondition: "timelineHasProvider", run: (resource?: string | { fsPath: string }) => {
    const path = typeof resource === "string" ? resource : (resource?.fsPath ?? target.peek());
    if (path) showTimeline(path);
    revealPane(VIEW);
  } });
  registerCommand({ id: "timeline.refresh", title: "Refresh Timeline", category: "Timeline", f1: false, run: refresh });
  registerCommand({ id: "timeline.toggleFollowActiveEditor", title: "Pin the Current Timeline", category: "Timeline", f1: false, run: () => void (following.value = !following.peek()) });
  followTimeline();
}
