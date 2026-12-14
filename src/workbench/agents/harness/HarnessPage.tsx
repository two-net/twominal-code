// The Harness (SRS HAR-1 to HAR-12): several agent sessions side by side, and
// one box that writes to the active one. It is a tab of the editor area, and
// there is one of it, so that there is one box (HAR-3).

import { useLayoutEffect, useRef } from "preact/hooks";
import { executeCommand } from "../../commands";
import { repositoryFor } from "../../scm/scmService";
import { Codicon } from "../../ui/labels";
import { workspaceFolders } from "../../workspace";
import { agentHost, openAgentsPage, surface } from "../agentsService";
import { Composer, useDrafts } from "../Composer";
import { Action, hasBegun } from "../ThreadParts";
import { OfflineNote, works } from "../parts";
import { isParticipant } from "../participants";
import { useNewWorktree } from "../worktree";
import { addLane, bringBack, dismissSharing, lastLanes, pickLane, sharingIsNews } from "./harnessService";
import { LaneView, others } from "./LaneView";

export function HarnessPage() {
  const { harness, threads } = agentHost();
  useDrafts(threads.value);
  const lanes = harness.lanes.value;
  const active = harness.active.value;
  return (
    <div class="harness" tabIndex={-1} onFocusIn={() => void (surface.value = "harness")}>
      <OfflineNote waits={lanes.some(({ thread }) => works(thread))} />
      {active ? (
        <>
          <SharingBar />
          <div class="harness-row">
            <div class="harness-lanes">
              {lanes.map((lane) => (
                <LaneView key={lane.thread.id} lane={lane} active={lane === active} />
              ))}
            </div>
            <div class="harness-side">
              <Action icon="add" title="Add a Lane" run={() => void pickLane()} />
            </div>
          </div>
          <div class="harness-composer">
            <div class="harness-to" aria-live="polite">
              To <b>{active.name}</b>
            </div>
            <Composer thread={active.thread} place="harness" name={active.name} />
          </div>
        </>
      ) : (
        <EmptyHarness />
      )}
    </div>
  );
}

/** Says that lanes work in the same files, until the user has seen it. */
function SharingBar() {
  const sharing = agentHost().harness.sharing.value;
  if (!sharing.length || !sharingIsNews.value) return null;
  // The one that came last and can still go elsewhere.
  const free = sharing.findLast(({ thread }) => !hasBegun(thread) && !isParticipant(thread.agentId) && repositoryFor(thread.home));
  return (
    <div class="harness-note" role="status">
      <Codicon name="warning" />
      <span>{others(sharing, sharing[0].thread) && `${new Intl.ListFormat("en").format(sharing.map((lane) => lane.name))} work in the same files and can undo what the other did.`}</span>
      {free && (
        <button class="link-button" onClick={() => void useNewWorktree(free.thread)}>
          Give {free.name} a Worktree…
        </button>
      )}
      <Action icon="close" title="Do Not Say This Again for These Lanes" run={dismissSharing} />
    </div>
  );
}

function EmptyHarness() {
  const { catalog, threads } = agentHost();
  const ready = catalog.ready.value;
  const last = lastLanes();
  // After a start the threads are known a moment later than the agents are.
  const canBringBack = last.length > 0;
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    // The focus was in the last lane that was closed.
    const lost = surface.peek() === "harness" && (!focused || focused === document.body);
    if (lost || page.current?.contains(focused)) page.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [canBringBack]);
  if (!workspaceFolders.value.length) {
    return (
      <div ref={page} class="harness-empty">
        <h1>Harness</h1>
        <p>Agents work in a folder. Open one to begin.</p>
        <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.files.openFolder")}>
          Open Folder
        </button>
      </div>
    );
  }
  return (
    <div ref={page} class="harness-empty">
      <h1>Harness</h1>
      <p>Let several agents work on this project side by side. Each has a lane of its own, and you write to one at a time.</p>
      {canBringBack && (
        <button class="button" data-autofocus onClick={bringBack}>
          Bring Back {new Intl.ListFormat("en").format(last.map((lane) => lane.name))}
        </button>
      )}
      {ready.map((entry, index) => (
        <button key={entry.id} class="button secondary" data-autofocus={(!last.length && index === 0) || undefined} onClick={() => void addLane(entry.id)}>
          <Codicon name="add" /> {entry.profile?.name ?? entry.name}
        </button>
      ))}
      {!ready.length && (
        <button class="button" data-autofocus={!last.length || undefined} onClick={openAgentsPage}>
          Choose an Agent
        </button>
      )}
      {threads.value.length > 0 && (
        <button class="link-button" onClick={() => void pickLane()}>
          Open a thread as a lane…
        </button>
      )}
    </div>
  );
}
