// What happened in a thread, in order. Each entry is drawn again only when it
// changes itself, and only the newest are drawn until the user scrolls up, so
// that a long transcript stays quick (SRS PERF-5).

import { useComputed } from "@preact/signals";
import { useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import { object } from "../../agent-host/protocol/read";
import type { ContentPart, ToolCall, ToolContent, ToolKind, ToolStatus } from "../../agent-host/protocol/types";
import type { AgentSession } from "../../agent-host/session";
import type { AccessEntry, Entry, Item, PermissionEntry, Sender, ToolEntry, TurnEntry } from "../../agent-host/transcript";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import { Codicon } from "../ui/labels";
import { fileOfLink, senderText } from "./agentText";
import { openLink, openPath } from "./agentsService";
import { DiffPreview, ExactText, Markdown, ToolTitle } from "./parts";
import { TurnChangesView } from "./review/ThreadChanges";

/** How many entries are drawn at first, and added each time the user reaches the top. */
const PAGE = 200;

/** Scrolls a transcript that does not have the focus, as a key would in it. */
export function scrollTranscript(element: HTMLElement, key: "PageUp" | "PageDown" | "Home" | "End"): void {
  steppers.get(element)?.(key);
}
const steppers = new WeakMap<HTMLElement, (key: string) => boolean>();

export function TranscriptView({ thread }: { thread: AgentSession }) {
  const { transcript } = thread;
  const length = transcript.length.value;
  const [, redraw] = useReducer((n: number, _: void) => n + 1, 0);
  const list = useRef<HTMLDivElement>(null);
  /** The end stays in view, unless the user scrolled away from it. */
  const stick = useRef(true);
  /** When the user last did something that scrolls, and how high things were then. */
  const moved = useRef({ at: -Infinity, height: 0, view: 0 });
  const grownFrom = useRef<number | undefined>(undefined);
  /** The first entry drawn. It moves on only with the end in view: what the user reads stays put. */
  const start = useRef(0);
  if (stick.current || start.current > length) start.current = Math.max(0, length - PAGE);
  const first = start.current;

  const grow = () => {
    if (first === 0 || grownFrom.current !== undefined) return;
    grownFrom.current = list.current!.scrollHeight - list.current!.scrollTop;
    stick.current = false;
    start.current = Math.max(0, first - PAGE);
    redraw();
  };

  useLayoutEffect(() => {
    const el = list.current!;
    if (grownFrom.current !== undefined) {
      // What was in view stays there, under what came above it.
      el.scrollTop = el.scrollHeight - grownFrom.current;
      grownFrom.current = undefined;
    }
  }, [first]);

  const follow = () => {
    const el = list.current!;
    if (stick.current) el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    // Who sends a message wants to see what comes of it.
    if (transcript.items.at(-1)?.entry.peek().type === "user") stick.current = true;
    follow();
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
    el.scrollTop += by;
    return true;
  };
  useLayoutEffect(() => void steppers.set(list.current!, step), []);

  return (
    <div
      class="agent-transcript"
      ref={list}
      role="log"
      aria-label="Transcript"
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
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 8) stick.current = true;
        else if (settled || performance.now() - last.at < 400) stick.current = false;
        moved.current = { at: last.at, height: el.scrollHeight, view: el.clientHeight };
        if (el.scrollTop < 200 && !stick.current) grow();
      }}
      onKeyDown={(e) => {
        acted();
        if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
        if (step(e.key)) e.preventDefault();
      }}
    >
      <div class="agent-entries">
        {first > 0 && (
          <button class="link-button agent-earlier" onClick={grow}>
            Show {Math.min(PAGE, first)} of {first} earlier entries
          </button>
        )}
        {transcript.items.slice(first).map((item, index) => (
          <EntryView key={item.id} item={item} index={first + index} thread={thread} />
        ))}
      </div>
    </div>
  );
}

function EntryView({ item, index, thread }: { item: Item; index: number; thread: AgentSession }) {
  const entry = item.entry.value;
  switch (entry.type) {
    case "user":
      return (
        <div class={`agent-entry agent-user${entry.from ? " agent-from-lane" : ""}`} aria-label={entry.from ? undefined : "You"}>
          {entry.steered && <div class="agent-label">Said while it worked</div>}
          {entry.from && <FromLane from={entry.from} />}
          <Parts parts={entry.parts} thread={thread} plain={!entry.from} />
        </div>
      );
    case "agent":
      return <AgentMessage parts={entry.parts} index={index} thread={thread} />;
    case "thought":
      return <Thought parts={entry.parts} index={index} thread={thread} />;
    case "tool":
      return <ToolView entry={entry} thread={thread} />;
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
  const why = review ? "A review changes nothing without asking you." : kind === undefined ? `This turn may not do more than ${lane} may.` : "This turn may not do more than the one in which it asked.";
  return (
    <div class="agent-label">
      <Codicon name={kind === "failure" ? "warning" : kind === "answer" ? "reply" : kind === "handoff" ? "note" : "comment-discussion"} />
      <span>
        {senderText(from)}
        {limit && <span title={`${why} ${limit.label}: ${limit.description}.`}> · at most “{limit.label}”</span>}
      </span>
    </div>
  );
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

function Thought({ parts, index, thread }: { parts: ContentPart[]; index: number; thread: AgentSession }) {
  const streaming = useStreaming(index, thread);
  const [open, setOpen] = useState(false);
  return (
    <div class="agent-entry agent-thought">
      <button class="agent-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Codicon name={open ? "chevron-down" : "chevron-right"} />
        {streaming ? "Thinking…" : "Thought"}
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
            return /^image\/(png|jpe?g|gif|webp)$/.test(part.mimeType) ? <img key={index} class="agent-image" src={`data:${part.mimeType};base64,${part.data}`} alt="Picture from the agent" /> : <span key={index}>[{part.mimeType}]</span>;
          case "audio":
            return <span key={index}>[Sound: {part.mimeType}]</span>;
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
    const place = lines ? (lines[1] === lines[2] ? `:${lines[1]}` : `:${lines[1]}–${lines[2]}`) : "";
    return (
      <button class="link-button" title={file.path} onClick={() => void openLink(part.uri, thread)}>
        <Codicon name={lines ? "selection" : "file"} />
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
      <pre class="agent-output" tabIndex={0}>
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
  pending: { icon: "circle-outline", label: "Not started" },
  in_progress: { icon: "loading", label: "Running" },
  completed: { icon: "check", label: "Done" },
  failed: { icon: "error", label: "Failed" },
  cancelled: { icon: "circle-slash", label: "Cancelled" },
};

function ToolView({ entry, thread }: { entry: ToolEntry; thread: AgentSession }) {
  const { call, strayed, unasked } = entry;
  const [choice, setOpen] = useState<boolean | undefined>(undefined);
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
            <button key={`${path}:${line}`} class="link-button agent-path" title={path} onClick={() => void openPath(path, line)}>
              <ExactText text={`${thread.shortPath(path)}${line === undefined ? "" : `:${line}`}`} />
            </button>
          ))}
          {call.locations.length > 8 && <span>and {call.locations.length - 8} more</span>}
        </div>
      )}
      {strayed && (
        <div class="agent-note agent-note-warning" role="note">
          <Codicon name="warning" />
          <span>
            This reached outside the workspace, and {thread.agentName} had not asked: <ExactText text={strayed.join(", ")} />
          </span>
        </div>
      )}
      {unasked && (
        <div class="agent-note agent-note-warning" role="note">
          <Codicon name="warning" />
          <span>{thread.agentName} did this without asking. Its own settings may allow it.</span>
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
      {asked && call.rawInput !== undefined && <Raw label="Input" value={call.rawInput} />}
      {call.rawOutput !== undefined && !call.content.length && <Raw label="Output" value={call.rawOutput} />}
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
  if (!given.length || given.some(([, value]) => typeof value === "object" && value !== null)) return <Raw label="Input" value={input} />;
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
      <pre class="agent-output" tabIndex={0}>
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
  if (!record) return <div class="agent-label">{thread.status.value === "busy" ? "No output yet" : "The output was not kept."}</div>;
  const { output, exit } = record;
  return (
    <>
      <pre class="agent-output" tabIndex={0}>
        {output.slice(-RAW_LIMIT) || (exit ? "No output" : "")}
      </pre>
      {exit && (exit.signal || exit.code !== null) && <div class="agent-label">{exit.signal ? `Ended by ${exit.signal}` : `Exit code ${exit.code}`}</div>}
    </>
  );
}

const DECISIONS: Record<PermissionEntry["decision"], { icon: string; label: string }> = {
  allowed: { icon: "pass", label: "Allowed" },
  rejected: { icon: "circle-slash", label: "Rejected" },
  cancelled: { icon: "circle-slash", label: "Cancelled" },
};

function PermissionLine({ entry, thread }: { entry: PermissionEntry; thread: AgentSession }) {
  const { icon, label } = DECISIONS[entry.decision];
  const mode = PERMISSION_MODES.find((m) => m.id === entry.mode)?.label;
  const by = entry.by === "mode" ? ` by ${mode}` : entry.by === "turn" ? " for this turn" : "";
  const what = entry.command ?? entry.paths.map((path) => thread.shortPath(path)).join(", ");
  return (
    <div class={`agent-entry agent-record agent-record-${entry.decision}`}>
      <Codicon name={icon} />
      <span>
        {entry.option ? `${entry.option}: ` : `${label}${by}: `}
        <ExactText text={what || entry.title} />
        {entry.outside.length > 0 && <strong> (outside the workspace)</strong>}
      </span>
    </div>
  );
}

const ACCESS = { read: "Read", write: "Wrote", terminal: "Ran" } as const;

/** A tool call just before already says it: the entry is for the record. */
function coveredByCall(entry: AccessEntry, index: number, thread: AgentSession): boolean {
  if (entry.error) return false;
  for (let i = index - 1; i >= 0 && i > index - 12; i--) {
    const other: Entry = thread.transcript.items[i].entry.value;
    if (other.type === "user") return false;
    if (other.type !== "tool") continue;
    const { call } = other;
    if (entry.access === "terminal" ? call.kind === "execute" : call.locations.some((l) => l.path === entry.target) || call.content.some((c) => c.type === "diff" && c.path === entry.target)) return true;
  }
  return false;
}

function AccessLine({ entry, thread }: { entry: AccessEntry; thread: AgentSession }) {
  return (
    <div class="agent-entry agent-record">
      <Codicon name={entry.error ? "error" : entry.access === "terminal" ? "terminal" : entry.access === "write" ? "edit" : "eye"} />
      <span>
        {entry.error ? `Could not ${{ read: "read", write: "write", terminal: "run" }[entry.access]} ` : `${ACCESS[entry.access]} `}
        <ExactText text={entry.access === "terminal" ? entry.target : thread.shortPath(entry.target)} />
        {entry.error && `: ${entry.error}`}
      </span>
    </div>
  );
}

const STOPS: Partial<Record<TurnEntry["stopReason"], string>> = {
  cancelled: "You stopped this turn.",
  max_tokens: "Stopped: the answer reached the limit of tokens. Send a message to go on.",
  max_turn_requests: "Stopped: the turn reached the agent's limit of requests. Send a message to go on.",
  refusal: "The agent refused to go on.",
  error: "The turn ended with a problem.",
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
