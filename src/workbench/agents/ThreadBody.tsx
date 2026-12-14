// What a thread shows between its header and the box to write in: its plan,
// its transcript, what went wrong, what it asks, and what is to be reviewed
// and to be sent. The Agents view and a lane of the Harness are two views of
// one session (SRS ARC-5), so both draw this. What only one of them needs
// goes into its header.

import type { AgentSession } from "../../agent-host/session";
import { AnswerBar } from "./AnswerBar";
import { focusComposer, type ComposerPlace } from "./Composer";
import { PermissionCard } from "./PermissionCard";
import { QueueView } from "./QueueView";
import { ChangesBar } from "./review/ThreadChanges";
import { hasBegun, PlanView, ProblemView, WaitView } from "./ThreadParts";
import { TranscriptView } from "./TranscriptView";
import { PlaceChoice } from "./worktree";

/** `place` is where the thread is shown, and which box gets the focus when a question is answered. */
export function ThreadBody({ thread, place }: { thread: AgentSession; place: ComposerPlace }) {
  const pending = thread.pending.value;
  const problem = thread.problem.value;
  const loaded = thread.loaded.value;
  const back = () => focusComposer(place);
  return (
    <>
      <PlanView thread={thread} />
      {/* Where it works is chosen before the first message. */}
      {loaded && !hasBegun(thread) && <PlaceChoice thread={thread} />}
      {loaded ? <TranscriptView thread={thread} /> : <div class="agent-transcript" />}
      {problem && <ProblemView problem={problem} thread={thread} place={place} />}
      {pending.length > 0 && <PermissionCard key={pending[0].id} request={pending[0]} thread={thread} waiting={pending.length} back={back} />}
      <WaitView thread={thread} back={back} />
      <AnswerBar thread={thread} />
      <ChangesBar thread={thread} />
      <QueueView thread={thread} back={back} />
    </>
  );
}
