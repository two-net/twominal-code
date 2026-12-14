// Small pieces of the Agents view and page: what state a thread is in, text
// that hides nothing, diffs and markdown.

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { renderMarkdown } from "monaco-editor/base/browser/markdownRenderer";
import type { Problem } from "../../agent-host/problems";
import type { AgentSession, SessionStatus } from "../../agent-host/session";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import type { PermissionMode } from "../../agent-host/transcript";
import { number, t } from "../../base/l10n";
import { findLanguage } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import { useNetwork } from "../network";
import { Codicon } from "../ui/labels";
import { openLink } from "./agentsService";
import { countChanges, diffLines, revealHidden, STATUS } from "./agentText";

export function StatusIcon({ status }: { status: SessionStatus }) {
  const { icon, label } = STATUS[status];
  const spins = status === "busy" || status === "starting";
  return <Codicon name={icon} class={`agent-status agent-status-${status}${spins ? " codicon-modifier-spin" : ""}`} aria-label={label} title={label} />;
}

export const MODE_ICONS: Record<PermissionMode, string> = { ask: "shield", acceptEdits: "edit", bypass: "warning" };

export const spokenMode = (mode: PermissionMode) => (mode === "ask" ? "" : PERMISSION_MODES.find((m) => m.id === mode)!.label);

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

/** Says that there is no network, and what that means (REL-3). `waits`: an agent works. */
export function OfflineNote({ waits = false, brief = false, class: name = "", back, children }: { waits?: boolean; brief?: boolean; class?: string; back?: () => unknown; children?: ComponentChildren }) {
  if (!useNetwork(waits, back)) return null;
  return (
    <div class={`agent-note agent-note-warning agent-offline ${name}`} role="status">
      <Codicon name="debug-disconnect" />
      <span>
        {t("You are offline. Agents cannot reach their models until the network is back.")} {!brief && t("Editing, terminals, Git and installed extensions go on working.")} {children}
      </span>
    </div>
  );
}

/** Below what went wrong with an agent: that may be why. */
export function OfflineReason({ problem }: { problem: Problem }) {
  const offline = useNetwork();
  const unrelated = problem.kind === "node" || problem.kind === "update" || problem.kind === "cannotResume";
  return offline && !unrelated ? <p>{t("You are offline, which may be the reason.")}</p> : null;
}

export const works = (thread: AgentSession) => thread.status.value === "busy" || thread.status.value === "starting";

/** Draws every second while this is true, for times that run. */
export function useSeconds(runs: boolean): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!runs) return undefined;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [runs]);
}

/** A path, a command or a line of a file, in which nothing is hidden. */
export function ExactText({ text }: { text: string }) {
  return (
    <>
      {revealHidden(text).map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          <span key={index} class="agent-hidden-character" title={t("A character that does not show")}>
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
const SIGNS = { same: " ", added: "+", removed: "−", gap: "" } as const;
const SPOKEN = { same: "", added: t("Added"), removed: t("Removed"), gap: "" } as const;

/** Before a line: what becomes of it, as a sign that is read out in words. */
export function DiffSign({ type }: { type: "same" | "added" | "removed" | "gap" }) {
  const spoken = SPOKEN[type];
  return (
    <span class="agent-diff-sign" {...(spoken ? { role: "img", "aria-label": spoken } : { "aria-hidden": true })}>
      {SIGNS[type]}
    </span>
  );
}

export function DiffPreview({ label, oldText, newText }: { label: string; oldText: string | null; newText: string }) {
  const lines = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const { added, removed } = useMemo(() => countChanges(lines), [lines]);
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, DIFF_LINES);
  return (
    <div class="agent-diff" role="group" aria-label={t("Changes to {0}: {1} added, {2} removed", label, added, removed)}>
      <div class="agent-diff-title">
        <span class="agent-path">
          <ExactText text={label} />
        </span>
        {oldText === null && <span class="agent-diff-new">{t("New file")}</span>}
        <span class="agent-diff-added" aria-hidden="true">
          +{added}
        </span>
        <span class="agent-diff-removed" aria-hidden="true">
          −{removed}
        </span>
      </div>
      <div class="agent-diff-lines" role="group" aria-label={t("Lines of {0}", label)} tabIndex={0}>
        {shown.map(({ type, text }, index) => (
          <div key={index} class={`agent-diff-line agent-diff-${type}`}>
            {type === "gap" ? (
              text || "⋯"
            ) : (
              <>
                <DiffSign type={type} />
                <span class="agent-diff-text">
                  <ExactText text={text} />
                </span>
              </>
            )}
          </div>
        ))}
        {!lines.length && <div class="agent-diff-line agent-diff-gap">{t("Nothing changes.")}</div>}
      </div>
      {shown.length < lines.length && (
        <button class="link-button" onClick={() => setAll(true)}>
          {t("Show {0} more lines", lines.length - shown.length)}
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
  copy.title = t("Copy");
  copy.setAttribute("aria-label", "Copy code");
  copy.innerHTML = '<span class="codicon codicon-copy" aria-hidden="true"></span>';
  copy.addEventListener("click", () => void writeText(text));
  block.append(code, copy);
  const known = colour && language && text.length < 50_000 ? findLanguage(language) : undefined;
  if (known) {
    // Monaco escapes the text it colours.
    void monaco.editor.colorize(text, known.id, {}).then(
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
      // All of it is made anew, and what is there only gets longer: so a link in it keeps its place, and the focus.
      const links = () => [...ref.current!.querySelectorAll<HTMLElement>("a, button, [tabindex]")];
      const focused = ref.current!.contains(document.activeElement) ? links().indexOf(document.activeElement as HTMLElement) : -1;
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
      if (focused >= 0) links()[focused]?.focus({ preventScroll: true });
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

const count = (tokens: number) => (tokens < 1000 ? String(tokens) : tokens < 1_000_000 ? `${Math.round(tokens / 1000)}k` : `${(tokens / 1_000_000).toFixed(1)}M`);

/** "27% context", or how many tokens if the agent does not say how many fit. */
export function contextText({ used, size }: { used?: number; size?: number }): string {
  if (used === undefined) return "";
  return size ? t("{0}% context", Math.round((used / size) * 100)) : t("{0} tokens", count(used));
}

/** "53k of 200k tokens (27%) · $0.05", as far as the agent reports it (ACP-16). */
export function usageText(usage: { used?: number; size?: number; cost?: { amount: number; currency: string } }): string {
  const parts: string[] = [];
  if (usage.used !== undefined) parts.push(usage.size ? t("{0} of {1} tokens ({2}%)", count(usage.used), count(usage.size), Math.round((usage.used / usage.size) * 100)) : t("{0} tokens", count(usage.used)));
  if (usage.cost) {
    const { amount, currency } = usage.cost;
    try {
      parts.push(number(amount, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: amount < 0.1 ? 3 : 2 }));
    } catch {
      parts.push(`${amount} ${currency}`);
    }
  }
  return parts.join(" · ");
}
