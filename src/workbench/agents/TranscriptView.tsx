// What happened in a thread, in order. Each entry is drawn again only when it
// changes itself, and of a long transcript only a part is drawn: the newest
// entries, or those around what the user scrolled to. So it stays quick, also
// with thousands of them (SRS PERF-3, PERF-5).

import { useComputed } from "@preact/signals";
import type { ComponentChildren, VNode } from "preact";
import { useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import { object } from "../../agent-host/protocol/read";
import type { ContentPart, ToolCall, ToolContent, ToolKind, ToolStatus } from "../../agent-host/protocol/types";
import type { AgentSession } from "../../agent-host/session";
import type { AccessEntry, Entry, Item, PermissionEntry, Sender, ToolEntry, TurnEntry } from "../../agent-host/transcript";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import { asksFor } from "../../agent-host/extensionTools";
import { t, tParts } from "../../base/l10n";
import { Codicon } from "../ui/labels";
import { shown } from "../ui/paths";
import { fileOfLink, pagesText, senderText } from "./agentText";
import { openLink, openPath } from "./agentsService";
import { DiffPreview, ExactText, Markdown, ToolTitle } from "./parts";
import { TurnChangesView } from "./review/ThreadChanges";

/** How many entries are drawn at first, and added when the user asks for earlier ones. */
const PAGE = 60;
/** How many are added when the user scrolls towards them. They have to fit into one frame. */
const STEP = 3;
/** The same when the last one drawn is nearly in view, as after a quick flick. Then it matters more that there is something. */
const HURRY = 20;
/** If more are drawn, those far out of view go. */
const MOST = 200;
/** What is far: that many times the height of the view. Closer than that, more are added. */
const FAR = 2;

/** Scrolls a transcript that does not have the focus, as a key would in it. */
export function scrollTranscript(element: HTMLElement, key: "PageUp" | "PageDown" | "Home" | "End"): void {
  steppers.get(element)?.(key);
}
const steppers = new WeakMap<HTMLElement, (key: string) => boolean>();

/** To the entry after the one with the focus, or before it: in the transcript that has the focus, or that belongs to what has it. */
export function stepTranscript(by: 1 | -1): void {
  const at = document.activeElement;
  const list = at?.closest<HTMLElement>(".agent-transcript") ?? at?.closest(".agent-thread, .harness-lane")?.querySelector<HTMLElement>(".agent-transcript") ?? document.querySelector<HTMLElement>(".agent-transcript");
  if (list) entrySteppers.get(list)?.(by);
}
const entrySteppers = new WeakMap<HTMLElement, (by: 1 | -1) => void>();

export function TranscriptView({ thread }: { thread: AgentSession }) {
  const { transcript } = thread;
  const length = transcript.length.value;
  const [, redraw] = useReducer((n: number, _: void) => n + 1, 0);
  const list = useRef<HTMLDivElement>(null);
  /** The end stays in view, unless the user scrolled away from it. */
  const stick = useRef(true);
  /** When the user last did something that scrolls, and how high things were then. */
  const moved = useRef({ at: -Infinity, height: 0, view: 0 });
  /** The first entry that is drawn, and the one after the last. Without that, all up to the end are, also new ones. */
  const range = useRef<{ from: number; to?: number }>({ from: 0 });
  /** What has to be in view once others are drawn: the beginning, the end, or an entry where it was. */
  const keep = useRef<{ at: "start" | "end" | Element; top: number; focus: boolean } | undefined>(undefined);
  if (stick.current || range.current.from > length) range.current = { from: Math.max(0, length - PAGE) };
  const { from, to = length } = range.current;

  /** Draws other entries: those of the beginning or the end, or these, and then what is in view stays there. */
  const show = (next: "start" | "end" | { from: number; to: number }) => {
    const el = list.current!;
    const count = transcript.length.peek();
    const focus = el.contains(document.activeElement);
    if (typeof next === "string") keep.current = { at: next, top: 0, focus };
    else {
      const { top } = el.getBoundingClientRect();
      const entry = [...el.querySelectorAll(".agent-entry")].find((one) => one.getBoundingClientRect().bottom > top);
      keep.current = { at: entry ?? "start", top: entry ? entry.getBoundingClientRect().top - top : 0, focus };
    }
    stick.current = next === "end";
    if (next !== "end") {
      const { from, to } = next === "start" ? { from: 0, to: PAGE } : next;
      range.current = { from, to: to < count ? to : undefined };
    }
    redraw();
  };
  const earlier = () => show({ from: Math.max(0, from - PAGE), to });

  /** Whether nothing of these entries is near what is in view. */
  const isFar = (first: number, end: number): boolean => {
    const el = list.current!;
    const view = el.getBoundingClientRect();
    const items = el.querySelectorAll(".agent-item");
    for (let i = first; i < end; i++) {
      const box = items[i - range.current.from]?.firstElementChild?.getBoundingClientRect();
      if (box && box.bottom > view.top - FAR * view.height && box.top < view.bottom + FAR * view.height) return false;
    }
    return true;
  };

  /** Adds entries where the user comes near the last one drawn, and drops others. */
  const slide = () => {
    const el = list.current;
    // Without a height it is hidden.
    if (!el?.clientHeight || stick.current || keep.current) return;
    const count = transcript.length.peek();
    const now = { from: range.current.from, to: range.current.to ?? count };
    const next = { ...now };
    const above = el.scrollTop;
    const below = el.scrollHeight - above - el.clientHeight;
    const step = Math.min(above, below) < el.clientHeight ? HURRY : STEP;
    if (above < FAR * el.clientHeight) next.from = Math.max(0, now.from - step);
    else if (below < FAR * el.clientHeight) next.to = Math.min(count, now.to + step);
    const extra = next.to - next.from - MOST;
    const selection = getSelection();
    // What is selected has to stay.
    if (extra > 0 && (!selection || selection.isCollapsed || !el.contains(selection.anchorNode))) {
      if (above < below && isFar(now.to - extra, now.to)) next.to = Math.min(next.to, now.to - extra);
      else if (above >= below && isFar(now.from, now.from + extra)) next.from = Math.max(next.from, now.from + extra);
    }
    if (next.from !== now.from || next.to !== now.to) show(next);
  };

  const follow = () => {
    const el = list.current!;
    if (stick.current) el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    const el = list.current!;
    const kept = keep.current;
    if (!kept) return;
    keep.current = undefined;
    if (kept.at === "start") el.scrollTop = 0;
    else if (kept.at === "end") follow();
    else if (kept.at.isConnected) el.scrollTop += kept.at.getBoundingClientRect().top - el.getBoundingClientRect().top - kept.top;
    // The keys still go to the transcript if what had the focus is gone.
    if (kept.focus && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    // One step may not have been enough.
    requestAnimationFrame(slide);
  });

  useLayoutEffect(() => {
    // Who sends a message wants to see what comes of it.
    if (!stick.current && transcript.items.at(-1)?.entry.peek().type === "user") show("end");
    follow();
    slide();
  }, [length]);

  useLayoutEffect(() => {
    const el = list.current!;
    const content = el.firstElementChild!;
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const acted = () => {
    moved.current = { ...moved.current, at: performance.now() };
  };
  /** True if the key scrolls. */
  const step = (key: string): boolean => {
    const el = list.current!;
    const by = { ArrowDown: 40, ArrowUp: -40, PageDown: el.clientHeight - 40, " ": el.clientHeight - 40, PageUp: 40 - el.clientHeight, Home: -el.scrollHeight, End: el.scrollHeight }[key];
    if (by === undefined) return false;
    acted();
    if (key === "Home" && range.current.from > 0) show("start");
    else if (key === "End" && range.current.to !== undefined) show("end");
    else el.scrollTop += by;
    return true;
  };
  /** From the transcript itself, to the last entry in view or the first. */
  const stepEntry = (by: 1 | -1) => {
    const el = list.current!;
    const view = el.getBoundingClientRect();
    const items = [...el.querySelectorAll<HTMLElement>(".agent-item:not(:empty)")];
    const now = document.activeElement?.closest<HTMLElement>(".agent-item");
    const isInView = (item: HTMLElement) => {
      const box = item.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    };
    const at = now && el.contains(now) ? items.indexOf(now) + by : by > 0 ? items.findIndex(isInView) : items.findLastIndex(isInView);
    const next = items[at];
    if (!next) return;
    acted();
    if (at < items.length - 1) stick.current = false;
    next.focus({ preventScroll: true });
    // Of one that does not fit, the beginning.
    next.scrollIntoView({ block: next.offsetHeight > el.clientHeight ? "start" : "nearest" });
  };
  useLayoutEffect(() => {
    steppers.set(list.current!, step);
    entrySteppers.set(list.current!, stepEntry);
  }, []);

  return (
    <div
      class="agent-transcript"
      ref={list}
      // Not a log, which would be read out while it streams in. What matters of it is announced: see notify.ts.
      role="region"
      aria-label={t("Transcript")}
      tabIndex={0}
      data-vim-keys
      onWheel={acted}
      onPointerDown={acted}
      onScroll={(e) => {
        const el = e.currentTarget;
        const last = moved.current;
        // Entries get their real height only when they come into view, which
        // moves things too. That is not the user leaving the end.
        const settled = last.height === el.scrollHeight && last.view === el.clientHeight;
        if (range.current.to === undefined && el.scrollTop + el.clientHeight >= el.scrollHeight - 8) stick.current = true;
        else if (settled || performance.now() - last.at < 400) stick.current = false;
        moved.current = { at: last.at, height: el.scrollHeight, view: el.clientHeight };
        slide();
      }}
      onKeyDown={(e) => {
        acted();
        if (e.metaKey || e.ctrlKey) return;
        if (e.altKey) {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          return stepEntry(e.key === "ArrowDown" ? 1 : -1);
        }
        const onEntry = (e.target as HTMLElement).classList.contains("agent-item");
        if ((e.target === e.currentTarget || onEntry) && step(e.key)) e.preventDefault();
      }}
    >
      <div class="agent-entries">
        {from > 0 && (
          <button class="link-button agent-earlier" onClick={earlier}>
            {t("Show {0} of {1} earlier entries", Math.min(PAGE, from), from)}
          </button>
        )}
        {transcript.items.slice(from, to).map((item, index) => (
          <ItemView key={item.id} item={item} index={from + index} thread={thread} />
        ))}
      </div>
    </div>
  );
}

/** An entry with its name: whose it is, and how it went. */
function ItemView({ item, index, thread }: { item: Item; index: number; thread: AgentSession }) {
  return (
    <div class="agent-item" role="article" tabIndex={-1} aria-label={nameOf(item.entry.value, thread)}>
      <EntryView item={item} index={index} thread={thread} />
    </div>
  );
}

function nameOf(entry: Entry, thread: AgentSession): string {
  switch (entry.type) {
    case "user":
      return entry.from ? senderText(entry.from) : entry.steered ? t("You, said while it worked") : t("You");
    case "agent":
      return thread.agentName;
    case "thought":
      return t("Thought");
    case "tool":
      return `${(entry.call.title || entry.call.kind).replaceAll("`", "")}, ${TOOL_STATUS[entry.call.status].label}`;
    case "permission":
      return DECISIONS[entry.decision].label;
    case "access":
      return t("Access to the workspace");
    case "notice":
      return { info: t("Note"), warning: t("Warning"), error: t("Error") }[entry.level];
    case "turn":
      return t("End of the turn");
  }
}

function EntryView({ item, index, thread }: { item: Item; index: number; thread: AgentSession }) {
  const entry = item.entry.value;
  switch (entry.type) {
    case "user":
      return (
        <div class={`agent-entry agent-user${entry.from ? " agent-from-lane" : ""}`}>
          {entry.steered && <div class="agent-label">{t("Said while it worked")}</div>}
          {entry.from && <FromLane from={entry.from} />}
          <Parts parts={entry.parts} thread={thread} plain={!entry.from} />
        </div>
      );
    case "agent":
      return <AgentMessage parts={entry.parts} index={index} thread={thread} />;
    case "thought":
      return <Thought item={item} parts={entry.parts} index={index} thread={thread} />;
    case "tool":
      return <ToolView item={item} entry={entry} thread={thread} />;
    case "permission":
      return <PermissionLine entry={entry} thread={thread} />;
    case "access":
      return coveredByCall(entry, index, thread) ? null : <AccessLine entry={entry} thread={thread} />;
    case "notice":
      return (
        <div class={`agent-entry agent-note agent-note-${entry.level}`}>
          <Codicon name={entry.level === "info" ? "info" : entry.level} />
          <span>{entry.text}</span>
        </div>
      );
    case "turn":
      return <TurnLine entry={entry} thread={thread} />;
  }
}

/** Whose message it is, and what the turn that it began may do. */
function FromLane({ from }: { from: Sender }) {
  const { lane, kind, mode, review } = from;
  const limit = kind !== "handoff" && mode !== "bypass" ? PERMISSION_MODES.find(({ id }) => id === mode) : undefined;
  const why = review ? t("A review changes nothing without asking you.") : kind === undefined ? t("This turn may not do more than {0} may.", lane) : t("This turn may not do more than the one in which it asked.");
  return (
    <div class="agent-label">
      <Codicon name={kind === "failure" ? "warning" : kind === "answer" ? "reply" : kind === "handoff" ? "note" : "comment-discussion"} />
      <span>
        {senderText(from)}
        {limit && <span title={`${why} ${limit.label}: ${limit.description}.`}> {t("· at most “{0}”", limit.label)}</span>}
      </span>
    </div>
  );
}

/** What the user opened or closed, also while it is not drawn. */
const choices = new WeakMap<Item, boolean>();
function useChoice(item: Item): [boolean | undefined, (open: boolean) => void] {
  const [choice, choose] = useState(choices.get(item));
  return [choice, (open) => (choices.set(item, open), choose(open))];
}

/** The last entry may still grow while the agent works. Draws again only when that changes. */
function useStreaming(index: number, thread: AgentSession): boolean {
  return useComputed(() => index === thread.transcript.length.value - 1 && thread.status.value === "busy").value;
}

function AgentMessage({ parts, index, thread }: { parts: ContentPart[]; index: number; thread: AgentSession }) {
  const streaming = useStreaming(index, thread);
  return (
    <div class="agent-entry agent-message">
      <Parts parts={parts} thread={thread} streaming={streaming} />
    </div>
  );
}

function Thought({ item, parts, index, thread }: { item: Item; parts: ContentPart[]; index: number; thread: AgentSession }) {
  const streaming = useStreaming(index, thread);
  const [open = false, setOpen] = useChoice(item);
  return (
    <div class="agent-entry agent-thought">
      <button class="agent-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Codicon name={open ? "chevron-down" : "chevron-right"} />
        {streaming ? t("Thinking…") : t("Thought")}
      </button>
      {open && <Parts parts={parts} thread={thread} streaming={streaming} />}
    </div>
  );
}

function Parts({ parts, thread, streaming = false, plain = false }: { parts: readonly ContentPart[]; thread: AgentSession; streaming?: boolean; plain?: boolean }) {
  return (
    <>
      {parts.map((part, index) => {
        switch (part.type) {
          case "text":
            return plain ? (
              <div key={index} class="agent-plain">
                {part.text}
              </div>
            ) : (
              <Markdown key={index} text={part.text} streaming={streaming && index === parts.length - 1} thread={thread} />
            );
          case "image":
            // Only kinds that cannot carry a script.
            return /^image\/(png|jpe?g|gif|webp)$/.test(part.mimeType) ? <img key={index} class="agent-image" src={`data:${part.mimeType};base64,${part.data}`} alt={t("Picture from the agent")} /> : <span key={index}>[{part.mimeType}]</span>;
          case "audio":
            return <span key={index}>{t("[Sound: {0}]", part.mimeType)}</span>;
          case "link":
            return (
              <button key={index} class="link-button" title={part.uri} onClick={() => void openLink(part.uri, thread)}>
                <Codicon name={part.name.endsWith("/") ? "folder" : part.uri.startsWith("file:") ? "file" : "link"} />
                {part.name}
              </button>
            );
          case "resource":
            return <Resource key={index} part={part} thread={thread} />;
        }
      })}
    </>
  );
}

/** A text that went along: part of a file, which can be opened, or one that is only here. */
function Resource({ part, thread }: { part: ContentPart & { type: "resource" }; thread: AgentSession }) {
  const file = fileOfLink(part.uri);
  if (file) {
    const lines = /#L(\d+)-L(\d+)$/.exec(part.uri);
    const pages = /#page=(\d+)(?:-(\d+))?$/.exec(part.uri);
    const place = lines ? (lines[1] === lines[2] ? `:${lines[1]}` : `:${lines[1]}–${lines[2]}`) : pages ? `, ${pagesText({ start: Number(pages[1]), end: Number(pages[2] ?? pages[1]) })}` : "";
    return (
      <button class="link-button" title={shown(file.path)} onClick={() => void openLink(part.uri, thread)}>
        <Codicon name={lines || pages ? "selection" : "file"} />
        <ExactText text={`${thread.shortPath(file.path)}${place}`} />
      </button>
    );
  }
  let name = part.uri.replace(/^[a-z]+:\/*/i, "");
  try {
    name = decodeURIComponent(name);
  } catch {
    // Then it is shown as it is.
  }
  return (
    <details class="agent-attached">
      <summary>
        <Codicon name={part.uri.startsWith("terminal:") ? "terminal" : "file"} /> <ExactText text={name} />
      </summary>
      <pre class="agent-output" role="region" aria-label={name} tabIndex={0}>
        <ExactText text={part.text.slice(0, RAW_LIMIT)} />
      </pre>
    </details>
  );
}

export const KIND_ICONS: Record<ToolKind, string> = {
  read: "eye",
  edit: "edit",
  delete: "trash",
  move: "arrow-swap",
  search: "search",
  execute: "terminal",
  think: "lightbulb",
  fetch: "globe",
  switch_mode: "checklist",
  other: "tools",
};

const TOOL_STATUS: Record<ToolStatus, { icon: string; label: string }> = {
  pending: { icon: "circle-outline", label: t("Not started") },
  in_progress: { icon: "loading", label: t("Running") },
  completed: { icon: "check", label: t("Done") },
  failed: { icon: "error", label: t("Failed") },
  cancelled: { icon: "circle-slash", label: t("Cancelled") },
};

function ToolView({ item, entry, thread }: { item: Item; entry: ToolEntry; thread: AgentSession }) {
  const { call, strayed, unasked } = entry;
  const [choice, setOpen] = useChoice(item);
  // What a command says can be followed while it runs.
  const open = choice ?? (call.kind === "execute" && call.status === "in_progress");
  const status = TOOL_STATUS[call.status];
  const details = call.content.length > 0 || hasOutput(call.id, thread) || call.rawInput !== undefined || call.rawOutput !== undefined;
  return (
    <div class={`agent-entry agent-tool agent-tool-${call.status}`}>
      <div class="agent-tool-head">
        <button class="agent-disclosure" aria-expanded={details ? open : undefined} disabled={!details} onClick={() => setOpen(!open)}>
          <Codicon name={details ? (open ? "chevron-down" : "chevron-right") : "blank"} />
          <Codicon name={KIND_ICONS[call.kind]} />
          <span class="agent-tool-title">
            <ToolTitle text={call.title || call.kind} thread={thread} />
          </span>
        </button>
        <Codicon name={status.icon} class={`agent-tool-status${call.status === "in_progress" ? " codicon-modifier-spin" : ""}`} aria-label={status.label} title={status.label} />
      </div>
      {call.locations.length > 0 && (
        <div class="agent-locations">
          {call.locations.slice(0, 8).map(({ path, line }) => (
            <button key={`${path}:${line}`} class="link-button agent-path" title={shown(path)} onClick={() => void openPath(path, line)}>
              <ExactText text={`${thread.shortPath(path)}${line === undefined ? "" : `:${line}`}`} />
            </button>
          ))}
          {call.locations.length > 8 && <span>{t("and {0} more", call.locations.length - 8)}</span>}
        </div>
      )}
      {strayed && (
        <div class="agent-note agent-note-warning" role="note">
          <Codicon name="warning" />
          <span>
            {tParts("This reached outside the workspace, and {0} had not asked: {1}", thread.agentName, <ExactText text={strayed.join(", ")} />)}
          </span>
        </div>
      )}
      {unasked && (
        <div class="agent-note agent-note-warning" role="note">
          <Codicon name="warning" />
          <span>{t("{0} did this without asking. Its own settings may allow it.", thread.agentName)}</span>
        </div>
      )}
      {open && <ToolDetails call={call} thread={thread} asked={choice !== undefined} />}
    </div>
  );
}

const hasOutput = (id: string, thread: AgentSession) => !!(thread.terminal(id) ?? thread.transcript.terminal(id));

/** `asked`: the user opened it. Else only what is new is shown, not the command once more. */
function ToolDetails({ call, thread, asked }: { call: ToolCall; thread: AgentSession; asked: boolean }) {
  // A command that only reads has output too, which the agent does not say is in a terminal.
  const output = !call.content.some((item) => item.type === "terminal") && hasOutput(call.id, thread);
  return (
    <div class="agent-tool-details">
      <ToolContentView content={call.content} thread={thread} />
      {output && <TerminalOutput id={call.id} thread={thread} />}
      {asked && call.rawInput !== undefined && <Raw label={t("Input")} value={call.rawInput} />}
      {call.rawOutput !== undefined && !call.content.length && <Raw label={t("Output")} value={call.rawOutput} />}
    </div>
  );
}

export function ToolContentView({ content, thread }: { content: readonly ToolContent[]; thread: AgentSession }) {
  return (
    <>
      {content.map((item, index) => {
        switch (item.type) {
          case "content":
            return <Parts key={index} parts={[item.part]} thread={thread} />;
          case "diff":
            return <DiffPreview key={index} label={thread.shortPath(item.path)} oldText={item.oldText} newText={item.newText} />;
          case "terminal":
            return <TerminalOutput key={index} id={item.terminalId} thread={thread} />;
        }
      })}
    </>
  );
}

const RAW_LIMIT = 20_000;

/** What a tool gets. Plain values by their names, as text with lines is hard to read in JSON. */
export function ToolInput({ input }: { input: unknown }) {
  const given = Object.entries(object(input) ?? {});
  if (!given.length || given.some(([, value]) => typeof value === "object" && value !== null)) return <Raw label={t("Input")} value={input} />;
  return (
    <>
      {given.map(([name, value]) => (
        <Raw key={name} label={name} value={String(value)} />
      ))}
    </>
  );
}

function Raw({ label, value }: { label: string; value: unknown }) {
  const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
  if (!text || text === "{}") return null;
  return (
    <>
      <div class="agent-label">{label}</div>
      <pre class="agent-output" role="region" aria-label={label} tabIndex={0}>
        <ExactText text={text.slice(0, RAW_LIMIT)} />
        {text.length > RAW_LIMIT && "…"}
      </pre>
    </>
  );
}

function TerminalOutput({ id, thread }: { id: string; thread: AgentSession }) {
  // A command that runs, or the record of one that ran.
  const running = thread.terminal(id);
  const record = running ? { output: running.output.value, exit: running.exit.value } : thread.transcript.terminal(id);
  if (!record) return <div class="agent-label">{thread.status.value === "busy" ? t("No output yet") : t("The output was not kept.")}</div>;
  const { output, exit } = record;
  return (
    <>
      <pre class="agent-output" role="region" aria-label={t("Output")} tabIndex={0}>
        {output.slice(-RAW_LIMIT) || (exit ? t("No output") : "")}
      </pre>
      {exit && (exit.signal || exit.code !== null) && <div class="agent-label">{exit.signal ? t("Ended by {0}", exit.signal) : t("Exit code {0}", exit.code!)}</div>}
    </>
  );
}

const DECISIONS: Record<PermissionEntry["decision"], { icon: string; label: string }> = {
  allowed: { icon: "pass", label: t("Allowed") },
  rejected: { icon: "circle-slash", label: t("Rejected") },
  cancelled: { icon: "circle-slash", label: t("Cancelled") },
};

function PermissionLine({ entry, thread }: { entry: PermissionEntry; thread: AgentSession }) {
  const { icon, label } = DECISIONS[entry.decision];
  const mode = PERMISSION_MODES.find((m) => m.id === entry.mode)?.label;
  const said = entry.option || (entry.by === "mode" && mode ? t("{0} by {1}", label, mode) : entry.by === "turn" ? t("{0} for this turn", label) : label);
  const what = entry.command ?? entry.paths.map((path) => thread.shortPath(path)).join(", ");
  return (
    <div class={`agent-entry agent-record agent-record-${entry.decision}`}>
      <Codicon name={icon} />
      <span>
        {said}: 
        <ExactText text={what || entry.title} />
        {entry.outside.length > 0 && <strong> {t("(outside the workspace)")}</strong>}
      </span>
    </div>
  );
}

/** What it was about comes in the place of {0}. */
const ACCESS: Record<AccessEntry["access"], { icon: string; did: (what: VNode) => ComponentChildren; failed: (what: VNode, why: string) => ComponentChildren }> = {
  read: { icon: "eye", did: (what) => tParts("Read {0}", what), failed: (what, why) => tParts("Could not read {0}: {1}", what, why) },
  write: { icon: "edit", did: (what) => tParts("Wrote {0}", what), failed: (what, why) => tParts("Could not write {0}: {1}", what, why) },
  terminal: { icon: "terminal", did: (what) => tParts("Ran {0}", what), failed: (what, why) => tParts("Could not run {0}: {1}", what, why) },
  tool: { icon: "tools", did: (what) => tParts("Used {0}", what), failed: (what, why) => tParts("Could not use {0}: {1}", what, why) },
};
const INPUT_LIMIT = 300;

/** A tool call just before already says it: the entry is for the record. */
function coveredByCall(entry: AccessEntry, index: number, thread: AgentSession): boolean {
  if (entry.error) return false;
  for (let i = index - 1; i >= 0 && i > index - 12; i--) {
    const other: Entry = thread.transcript.items[i].entry.value;
    if (other.type === "user") return false;
    if (other.type !== "tool") continue;
    const { call } = other;
    if (entry.access === "tool") {
      if (asksFor({ title: call.title, input: call.rawInput }, entry.target, entry.input ?? {})) return true;
    } else if (entry.access === "terminal" ? call.kind === "execute" : call.locations.some((l) => l.path === entry.target) || call.content.some((c) => c.type === "diff" && c.path === entry.target)) return true;
  }
  return false;
}

function AccessLine({ entry, thread }: { entry: AccessEntry; thread: AgentSession }) {
  const { access, target, absent, error } = entry;
  const { icon, did, failed } = ACCESS[access];
  const input = entry.input ? JSON.stringify(entry.input) : "";
  const what = <ExactText text={access === "read" || access === "write" ? thread.shortPath(target) : input ? `${target} ${input.slice(0, INPUT_LIMIT)}${input.length > INPUT_LIMIT ? "…" : ""}` : target} />;
  return (
    <div class="agent-entry agent-record">
      <Codicon name={error ? "error" : icon} />
      <span>{error ? failed(what, error) : absent ? tParts("Looked for {0}, which is not there", what) : did(what)}</span>
    </div>
  );
}

const STOPS: Partial<Record<TurnEntry["stopReason"], string>> = {
  cancelled: t("You stopped this turn."),
  max_tokens: t("Stopped: the answer reached the limit of tokens. Send a message to go on."),
  max_turn_requests: t("Stopped: the turn reached the agent's limit of requests. Send a message to go on."),
  refusal: t("The agent refused to go on."),
  error: t("The turn ended with a problem."),
};

function TurnLine({ entry, thread }: { entry: TurnEntry; thread: AgentSession }) {
  const text = STOPS[entry.stopReason];
  return (
    <>
      {text && (
        <div class="agent-entry agent-record">
          <Codicon name={entry.stopReason === "cancelled" ? "debug-stop" : "warning"} />
          <span>{text}</span>
        </div>
      )}
      {entry.began && <TurnChangesView turn={entry.began} thread={thread} />}
    </>
  );
}
