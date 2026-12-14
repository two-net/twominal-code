// What a thread changed, where the thread is shown: the files that are still
// to be reviewed above the box to write in (SRS AP-4), and at the end of each
// turn what it changed, to be undone as a whole (AP-5).

import { useComputed } from "@preact/signals";
import { useState } from "preact/hooks";
import type { AgentSession } from "../../../agent-host/session";
import { plural, t } from "../../../base/l10n";
import { Codicon } from "../../ui/labels";
import { shown } from "../../ui/paths";
import { openPath } from "../agentsService";
import { ExactText } from "../parts";
import { Counts } from "./ReviewPage";
import { acceptAll, countFile, countTurnFile, openReview, redoTurn, rejectAll, total, undoTurn } from "./reviewService";

export function ChangesBar({ thread }: { thread: AgentSession }) {
  const open = thread.transcript.changes.files.value;
  if (!open.length) return null;
  return (
    <div class="agent-changes" role="group" aria-label={t("Changes to review")}>
      <button class="agent-disclosure" title={t("Review the changes")} onClick={() => openReview(thread)}>
        <Codicon name="diff-multiple" />
        <span class="agent-tool-title">
          {plural(open.length, "1 file changed", "{0} files changed")} <Counts {...total(open.map(countFile))} />
        </span>
      </button>
      <span class="agent-changes-actions">
        <button class="link-button" onClick={() => openReview(thread)}>
          {t("Review")}
        </button>
        <button class="link-button" onClick={() => void acceptAll(thread)}>
          {t("Accept All")}
        </button>
        <button class="link-button" onClick={() => void rejectAll(thread)}>
          {t("Reject All")}
        </button>
      </span>
    </div>
  );
}

const SHOWN_FILES = 50;

/** The files of one turn, named by the message that began it. */
export function TurnChangesView({ turn, thread }: { turn: string; thread: AgentSession }) {
  // Other turns go on without this being drawn again.
  const changes = useComputed(() => thread.transcript.changes.turns.value.get(turn)).value;
  const [open, setOpen] = useState(false);
  if (!changes?.files.length) return null;
  const { undone } = changes;
  // Read to hear of a worktree that is removed.
  void thread.worktree.value;
  return (
    <div class="agent-entry agent-turn-changes">
      <div class="agent-tool-head">
        <button class="agent-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Codicon name={open ? "chevron-down" : "chevron-right"} />
          <span class="agent-tool-title">
            {undone ? plural(changes.files.length, "Undone: 1 file", "Undone: {0} files") : plural(changes.files.length, "Changed 1 file", "Changed {0} files")} <Counts {...total(changes.files.map(countTurnFile))} />
          </span>
        </button>
        {!thread.isGone(turn) && (
          <button class="link-button" title={undone ? t("Put back what this turn changed") : t("Take back everything this turn changed, also what you accepted")} onClick={() => void (undone ? redoTurn : undoTurn)(thread, turn)}>
            <Codicon name={undone ? "redo" : "discard"} />
            {undone ? t("Redo Turn") : t("Undo Turn")}
          </button>
        )}
      </div>
      {open && (
        <ul class="agent-turn-files" role="list">
          {changes.files.slice(0, SHOWN_FILES).map((file) => (
            <li key={file.path}>
              <button class="link-button agent-path" title={shown(file.path)} onClick={() => void openPath(file.path)}>
                <ExactText text={thread.shortPath(file.path)} />
              </button>
              {!file.opaque && <Counts {...countTurnFile(file)} />}
            </li>
          ))}
          {changes.files.length > SHOWN_FILES && <li>{t("and {0} more", changes.files.length - SHOWN_FILES)}</li>}
        </ul>
      )}
    </div>
  );
}
