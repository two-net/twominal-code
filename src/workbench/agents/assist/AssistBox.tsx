// The box of inline assist in the editor (SRS AP-8): above the lines it is
// about, with the proposal as a diff in them.

import { effect } from "@preact/signals";
import { render } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { Problem } from "../../../agent-host/problems";
import { plural, t, tParts } from "../../../base/l10n";
import { basename } from "../../../base/paths";
import { monaco } from "../../../editor-core/monaco";
import { registerReadable } from "../../accessibility/readable";
import { useAnnounced } from "../../accessibility/useAnnounced";
import { createContextKey } from "../../context";
import { activeEditorTick, trackActiveEditor } from "../../editor/activeEditor";
import { EditorZone } from "../../editor/editorZone";
import { editors, type EditorGroup } from "../../editor/editors";
import { keybindingLabel } from "../../keybindings/defaults";
import { Codicon } from "../../ui/labels";
import { agentHost, openAgentsPage, signInToAgent } from "../agentsService";
import { ExactText, OfflineNote, OfflineReason } from "../parts";
import { InlineDiff } from "../review/inlineDiff";
import { changesAsText } from "../review/spokenChange";
import { activeAssist, assists, type InlineAssist } from "./inlineAssist";

const withKey = (title: string, command: string) => {
  const key = keybindingLabel(command);
  return key ? `${title} (${key})` : title;
};

/** What the box is at, in words. */
export function stateOf(assist: InlineAssist): string {
  const session = assist.session.value!;
  if (assist.busy.value) return session.status.value === "starting" ? t("Starting {0}…", session.agentName) : `${session.activity.value || t("Thinking")}…`;
  if (!assist.proposal.value) return "";
  const hunks = assist.hunks.value;
  const left = assist.leftOut.value;
  const { start, end } = assist.lines.value;
  // The agent may have tried an edit of its own, which went further.
  const beyond = hunks.some((hunk) => hunk.originalStart + 1 < start || hunk.originalStart + hunk.originalLength > end);
  return [
    !hunks.length ? t("The proposal changes nothing") : beyond ? plural(hunks.length, "1 change, also outside the marked lines", "{0} changes, also outside the marked lines") : plural(hunks.length, "1 change", "{0} changes"),
    ...(left ? [t("{0} left out, where you changed the text", left)] : []),
  ].join("; ");
}

export function AssistBox({ assist, editor }: { assist: InlineAssist; editor: monaco.editor.ICodeEditor }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const session = assist.session.value!;
  const busy = assist.busy.value;
  const text = assist.text.value;
  const proposed = !busy && assist.hunks.value.length > 0;
  const { start, end } = assist.lines.value;
  const place = start === end ? t("line {0}", start) : t("lines {0} to {1}", start, end);
  const agents = agentHost().catalog.ready.value;
  const state = stateOf(assist);
  // The proposal itself is only drawn, between the lines.
  useAnnounced(proposed ? `${state}. ${withKey(t("Open Accessible View to read it"), "editor.action.accessibleView")}` : state, "inline assist");
  useAnnounced(busy ? undefined : assist.said.value, "inline assist answer");
  const changed = session.changed.value;
  const rows = Math.min(8, text.split("\n").length);
  const back = () => input.current?.focus();

  const wanted = assist.focus.value;
  useEffect(() => {
    if (!wanted) return;
    // It can only take the focus once the editor has placed it.
    const frame = requestAnimationFrame(() => {
      if (activeAssist()?.editor !== editor) return;
      assist.focus.value = false;
      back();
    });
    return () => cancelAnimationFrame(frame);
  }, [wanted]);

  return (
    <div class="inline-assist-box" role="group" aria-label={t("Inline assist for {0}", place)}>
      <div class="agent-input">
        <textarea
          ref={input}
          rows={rows}
          aria-label={t("What to change in {0}", place)}
          placeholder={assist.asked.value ? t("Anything else? Last: {0}", assist.asked.value.split("\n", 1)[0]) : t("Say what {0} is to change in {1}", session.agentName, place)}
          value={text}
          onInput={(e) => (assist.text.value = e.currentTarget.value)}
          onKeyDown={(e) => {
            // Enter also ends the composing of a character.
            if (e.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              void assist.send();
            } else if (e.key === "ArrowUp" && !text && assist.asked.peek()) {
              e.preventDefault();
              assist.text.value = assist.asked.peek();
            }
          }}
        />
        {busy ? (
          <button class="action-button agent-send" title={withKey(t("Stop"), "twominal.inlineAssist.discard")} aria-label={t("Stop")} onClick={() => (assist.stop(), back())}>
            <Codicon name="debug-stop" />
          </button>
        ) : (
          <button class="action-button agent-send" title={t("Ask (Enter)")} aria-label={t("Ask")} disabled={!text.trim()} onClick={() => void assist.send()}>
            <Codicon name="send" />
          </button>
        )}
      </div>
      {assist.said.value && !busy && (
        <div class="inline-assist-said agent-plain" tabIndex={0} aria-label={t("{0} says", session.agentName)}>
          <ExactText text={assist.said.value} />
        </div>
      )}
      <OfflineNote brief waits={busy} />
      {session.problem.value && <AssistProblem assist={assist} problem={session.problem.value} back={back} />}
      {changed.length > 0 && (
        <div class="agent-note" role="alert">
          <Codicon name="warning" />
          <span title={changed.join("\n")}>
            {tParts("{0} changed files itself, without asking: {1}", session.agentName, <ExactText text={changed.map((path) => basename(path)).join(", ")} />)}
          </span>
        </div>
      )}
      <div class="inline-assist-row">
        <label class="agent-option" title={t("The agent that does it")}>
          <Codicon name="sparkle" />
          <select
            class="agent-select"
            aria-label={t("Agent")}
            value={session.agentId}
            onChange={(e) => {
              assist.useAgent(e.currentTarget.value);
              back();
            }}
          >
            {agents.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
            {!agents.some((entry) => entry.id === session.agentId) && <option value={session.agentId}>{session.agentName}</option>}
          </select>
        </label>
        <span class="inline-assist-state">
          {busy && <Codicon name="loading" class="codicon-modifier-spin" />}
          <span>
            <ExactText text={state} />
          </span>
        </span>
        {proposed && (
          <button class="button" title={withKey(t("Put the proposal into the file"), "twominal.inlineAssist.accept")} onClick={() => assist.accept(editor)}>
            {t("Accept")}
          </button>
        )}
        <button class="button secondary" title={withKey(proposed ? t("Leave the file as it is") : t("Close"), "twominal.inlineAssist.discard")} onClick={() => discard(assist)}>
          {proposed ? t("Reject") : t("Close")}
        </button>
      </div>
      {session.decidesItself.value && (
        <div class="agent-note">
          <Codicon name="info" />
          <span>{t("{0} decides itself what it asks for, so it might change a file directly.", session.agentName)}</span>
        </div>
      )}
    </div>
  );
}

function AssistProblem({ assist, problem, back }: { assist: InlineAssist; problem: Problem; back: () => void }) {
  const session = assist.session.value!;
  const again = () => {
    void session.start();
    back();
  };
  return (
    <div class="agent-problem" role="alert">
      <Codicon name="error" />
      <div>
        <p class="agent-plain">{problem.message}</p>
        {problem.advice && <p>{problem.advice}</p>}
        <OfflineReason problem={problem} />
        <div class="agent-problem-actions">
          {problem.kind === "signIn" && (
            <button class="button" onClick={() => void signInToAgent(session.agentId).then(again)}>
              {t("Sign In")}
            </button>
          )}
          {(problem.kind === "install" || problem.kind === "update" || problem.kind === "node") && (
            <button class="button" onClick={openAgentsPage}>
              {t("Open Agents Page")}
            </button>
          )}
          {session.status.value === "error" && (
            <button class="button secondary" onClick={again}>
              {t("Try Again")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Closes the box and leaves the file as it is. */
function discard(assist: InlineAssist): void {
  const shown = activeAssist();
  assist.close();
  if (shown?.assist !== assist) return;
  const cursor = shown.editor.getPosition();
  // The box may be at the beginning of what the cursor is in.
  if (cursor) shown.editor.revealPositionInCenterIfOutsideViewport(cursor);
  shown.editor.focus();
}

/** A box in an editor that shows its file. */
class AssistView {
  private readonly zone: EditorZone;
  private readonly diff: InlineDiff;
  private readonly stops: (() => void)[];

  constructor(
    readonly editor: monaco.editor.ICodeEditor,
    readonly model: monaco.editor.ITextModel,
    readonly assist: InlineAssist,
  ) {
    // Before the lines that a proposal adds at the same place.
    this.zone = new EditorZone(editor, { class: "inline-assist", after: () => assist.lines.peek().start - 1 });
    this.diff = new InlineDiff(editor, "before");
    render(<AssistBox assist={assist} editor={editor} />, this.zone.node);
    this.stops = [
      effect(() => this.diff.show(assist.hunks.value)),
      effect(() => {
        void assist.lines.value;
        if (this.zone.move()) this.zone.reveal();
      }),
    ];
  }

  /** Brings the box to the screen. */
  reveal(): void {
    this.zone.reveal();
  }

  dispose(): void {
    for (const stop of this.stops) stop();
    this.diff.dispose();
    this.zone.dispose();
    render(null, this.zone.node);
  }
}

const views = new Map<EditorGroup, AssistView>();

/** Keeps the boxes in every editor that shows their files. */
export function startAssistViews(): void {
  trackActiveEditor();
  registerReadable(() => {
    const active = activeAssist();
    const hunks = active && !active.assist.busy.peek() ? active.assist.hunks.peek() : [];
    return hunks.length ? { name: t("Proposal"), text: changesAsText(hunks, (hunk) => hunk.originalStart + 1) } : undefined;
  });
  const sync = () => {
    const groups = editors.groups.peek();
    for (const [group, view] of views) {
      const editor = groups.includes(group) ? group.view?.codeEditor() : undefined;
      if (editor === view.editor && editor.getModel() === view.model && assists.peek().get(view.model) === view.assist) continue;
      view.dispose();
      views.delete(group);
    }
    for (const group of groups) {
      const editor = group.view?.codeEditor();
      const model = editor?.getModel();
      const assist = model && assists.peek().get(model);
      if (!editor || !model || !assist || views.has(group)) continue;
      const view = new AssistView(editor, model, assist);
      views.set(group, view);
      if (activeAssist()?.editor === editor) requestAnimationFrame(() => views.get(group) === view && view.reveal());
    }
    activeEditorTick.value++;
  };
  effect(() => {
    void assists.value;
    for (const group of editors.groups.value) {
      void group.viewVersion.value;
      void group.active.value;
    }
    // The group's view sets its editor's model in its own effect: look after it.
    queueMicrotask(sync);
  });

  const open = createContextKey("twominal.inlineAssist.open", false);
  const proposed = createContextKey("twominal.inlineAssist.proposed", false);
  effect(() => {
    void activeEditorTick.value;
    const assist = activeAssist()?.assist;
    open.set(assist !== undefined);
    proposed.set(!!assist && !assist.busy.value && assist.hunks.value.length > 0);
  });
}

/** Takes over what is proposed in the active editor. */
export function acceptAssist(): void {
  const active = activeAssist();
  active?.assist.accept(active.editor);
}

/** Escape: stops what runs, or closes the box. */
export function discardAssist(): void {
  const assist = activeAssist()?.assist;
  if (assist?.busy.peek()) assist.stop();
  else if (assist) discard(assist);
}
