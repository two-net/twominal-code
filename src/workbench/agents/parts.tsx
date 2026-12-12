// Small pieces of the Agents view and page: what state a thread is in, text
// that hides nothing, diffs and markdown.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { renderMarkdown } from "monaco-editor/base/browser/markdownRenderer";
import type { AgentSession, SessionStatus } from "../../agent-host/session";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import type { PermissionMode } from "../../agent-host/transcript";
import { monaco } from "../../editor-core/monaco";
import { Codicon } from "../ui/labels";
import { openLink } from "./agentsService";
import { countChanges, diffLines, revealHidden } from "./agentText";

/** Each state has a shape and words of its own, and a movement while something goes on (SRS ANI-3, ACC-2). */
export const STATUS: Record<SessionStatus, { icon: string; label: string }> = {
  starting: { icon: "sync", label: "Starting" },
  busy: { icon: "loading", label: "Working" },
  permission: { icon: "question", label: "Needs your permission" },
  idle: { icon: "circle-outline", label: "Waiting for you" },
  error: { icon: "error", label: "Stopped by a problem" },
  stopped: { icon: "circle-slash", label: "Not running" },
};

export function StatusIcon({ status }: { status: SessionStatus }) {
  const { icon, label } = STATUS[status];
  const spins = status === "busy" || status === "starting";
  return <Codicon name={icon} class={`agent-status agent-status-${status}${spins ? " codicon-modifier-spin" : ""}`} aria-label={label} title={label} />;
}

export const MODE_ICONS: Record<PermissionMode, string> = { ask: "shield", acceptEdits: "edit", bypass: "warning" };

/** Marks a thread whose mode is not Ask (ACP-13). */
export function ModeBadge({ mode }: { mode: PermissionMode }) {
  if (mode === "ask") return null;
  const { label, description } = PERMISSION_MODES.find((m) => m.id === mode)!;
  return (
    <span class={`agent-mode-badge agent-mode-${mode}`} title={description}>
      <Codicon name={MODE_ICONS[mode]} />
      {label}
    </span>
  );
}

/** A path, a command or a line of a file, in which nothing is hidden. */
export function ExactText({ text }: { text: string }) {
  return (
    <>
      {revealHidden(text).map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          <span key={index} class="agent-hidden-character" title="A character that does not show">
            {part.code}
          </span>
        ),
      )}
    </>
  );
}

/** The title of a tool call. Agents put commands and paths between backticks, and often give a path in full. */
export function ToolTitle({ text, thread }: { text: string; thread: AgentSession }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, index) =>
        index % 2 ? (
          <code key={index}>
            <ExactText text={thread.shortPath(part)} />
          </code>
        ) : (
          part && <ExactText key={index} text={part} />
        ),
      )}
    </>
  );
}

const DIFF_LINES = 200;
const SIGNS = { same: " ", added: "+", removed: "-", gap: "" } as const;
const SPOKEN = { same: "", added: "Added: ", removed: "Removed: ", gap: "" } as const;

export function DiffPreview({ label, oldText, newText }: { label: string; oldText: string | null; newText: string }) {
  const lines = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const { added, removed } = useMemo(() => countChanges(lines), [lines]);
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, DIFF_LINES);
  return (
    <div class="agent-diff" role="group" aria-label={`Changes to ${label}: ${added} added, ${removed} removed`}>
      <div class="agent-diff-title">
        <span class="agent-path">
          <ExactText text={label} />
        </span>
        {oldText === null && <span class="agent-diff-new">New file</span>}
        <span class="agent-diff-added">+{added}</span>
        <span class="agent-diff-removed">−{removed}</span>
      </div>
      <div class="agent-diff-lines" tabIndex={0}>
        {shown.map(({ type, text }, index) => (
          <div key={index} class={`agent-diff-line agent-diff-${type}`}>
            {type === "gap" ? (
              text || "⋯"
            ) : (
              <>
                <span class="agent-diff-sign" aria-label={SPOKEN[type] || undefined}>
                  {SIGNS[type]}
                </span>
                <span class="agent-diff-text">
                  <ExactText text={text} />
                </span>
              </>
            )}
          </div>
        ))}
        {!lines.length && <div class="agent-diff-line agent-diff-gap">Nothing changes.</div>}
      </div>
      {shown.length < lines.length && (
        <button class="link-button" onClick={() => setAll(true)}>
          Show {lines.length - shown.length} more lines
        </button>
      )}
    </div>
  );
}

function codeBlock(language: string, text: string, colour: boolean): HTMLElement {
  const block = document.createElement("div");
  block.className = "agent-code";
  const code = document.createElement("pre");
  code.tabIndex = 0;
  code.textContent = text;
  const copy = document.createElement("button");
  copy.className = "action-button agent-code-copy";
  copy.title = "Copy";
  copy.setAttribute("aria-label", "Copy code");
  copy.innerHTML = '<span class="codicon codicon-copy" aria-hidden="true"></span>';
  copy.addEventListener("click", () => void writeText(text));
  block.append(code, copy);
  if (colour && language && text.length < 50_000 && monaco.languages.getLanguages().some((l) => l.id === language || l.aliases?.some((alias) => alias.toLowerCase() === language))) {
    // Monaco escapes the text it colours.
    void monaco.editor.colorize(text, language, {}).then(
      (html) => (code.innerHTML = html.replace(/<br\/?>$/, "")),
      () => undefined,
    );
  }
  return block;
}

/** Milliseconds between two drawings of a message that streams in. */
const REDRAW = 80;

/**
 * What an agent wrote, as markdown. Monaco's renderer sanitizes it: no HTML,
 * no scripts, and no pictures from elsewhere, which would tell somebody that
 * the message was read.
 */
export function Markdown({ text, streaming, thread }: { text: string; streaming: boolean; thread: AgentSession }) {
  const ref = useRef<HTMLDivElement>(null);
  const drawn = useRef<{ text: string; streaming: boolean; at: number; dispose?: () => void }>({ text: "", streaming: false, at: 0 });
  useLayoutEffect(() => {
    const draw = () => {
      const last = drawn.current;
      last.dispose?.();
      const { dispose } = renderMarkdown(
        { value: text },
        {
          fillInIncompleteTokens: streaming,
          // Colours come with the whole block, not with each piece of it.
          codeBlockRendererSync: (language, value) => codeBlock(language, value, !streaming),
          actionHandler: (href) => void openLink(href, thread),
          sanitizerConfig: { replaceWithPlaintext: true, remoteImageIsAllowed: () => false },
        },
        ref.current!,
      );
      drawn.current = { text, streaming, at: performance.now(), dispose };
    };
    const wait = streaming ? drawn.current.at + REDRAW - performance.now() : 0;
    if (wait <= 0) {
      draw();
      return undefined;
    }
    const timer = setTimeout(draw, wait);
    return () => clearTimeout(timer);
  }, [text, streaming]);
  useEffect(() => () => drawn.current.dispose?.(), []);
  return <div ref={ref} class="agent-markdown" />;
}

/** "3 min ago", for the list of threads. */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days} d ago` : new Date(time).toLocaleDateString();
}

const count = (tokens: number) => (tokens < 1000 ? String(tokens) : tokens < 1_000_000 ? `${Math.round(tokens / 1000)}k` : `${(tokens / 1_000_000).toFixed(1)}M`);

/** "53k of 200k tokens (27%) · $0.05", as far as the agent reports it (ACP-16). */
export function usageText(usage: { used?: number; size?: number; cost?: { amount: number; currency: string } }): string {
  const parts: string[] = [];
  if (usage.used !== undefined) parts.push(usage.size ? `${count(usage.used)} of ${count(usage.size)} tokens (${Math.round((usage.used / usage.size) * 100)}%)` : `${count(usage.used)} tokens`);
  if (usage.cost) {
    const { amount, currency } = usage.cost;
    try {
      parts.push(new Intl.NumberFormat("en", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: amount < 0.1 ? 3 : 2 }).format(amount));
    } catch {
      parts.push(`${amount} ${currency}`);
    }
  }
  return parts.join(" · ");
}
