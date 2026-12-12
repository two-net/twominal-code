// Every file an agent changed, with its changes, on one page (SRS AP-4). What
// is accepted or rejected here is gone from the editor too, and the other way
// round: both show the same open changes.

import { effect, signal, useSignalEffect } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { openChanges, type ChangedFile } from "../../../agent-host/changes";
import type { AgentSession } from "../../../agent-host/session";
import { linesOf, type FileText, type Hunk } from "../../../base/lines";
import { basename, dirname } from "../../../base/paths";
import { textFiles } from "../../../editor-core/textFiles";
import { presentText } from "../../../editor-core/workspaceEdit";
import { errorMessage } from "../../../platform/ipc";
import { fileIcon } from "../../ui/fileIcons";
import { Codicon } from "../../ui/labels";
import { moveBetweenRows } from "../../ui/rowKeys";
import { onDidFilesChange } from "../../workspace";
import { ExactText } from "../parts";
import { accept, acceptAll, countFile, openChange, pageFocus, reject, rejectAll, revealed, reviewedThread, threadsWithChanges, total, openReview } from "./reviewService";

/** With more files than this, they are closed at first. */
const OPEN_FILES = 12;
const CONTEXT_LINES = 2;
const DRAWN_LINES = 200;

/** Files the user opened or closed, by path. */
const choices = signal<Readonly<Record<string, boolean>>>({});

export function ReviewPage() {
  const thread = reviewedThread.value;
  const files = thread?.transcript.changes.files.value ?? [];
  if (!thread || !files.length) {
    return (
      <div class="agent-review">
        <div class="view-empty" tabIndex={-1} data-autofocus>
          <p>There are no changes to review.</p>
          <p>What an agent changes is listed here until you accept or reject it.</p>
        </div>
      </div>
    );
  }
  const { added, removed } = total(files.map(countFile));
  const others = threadsWithChanges.value;
  return (
    <div class="agent-review">
      <header class="agent-review-header">
        <div class="agent-review-summary">
          <h1>
            {files.length === 1 ? "1 file" : `${files.length} files`} changed <Counts added={added} removed={removed} />
          </h1>
          {others.length > 1 ? (
            <select aria-label="Thread" value={thread.id} onChange={(e) => openReview(others.find(({ id }) => id === e.currentTarget.value) ?? thread)}>
              {others.map((other) => (
                <option key={other.id} value={other.id}>
                  {nameOf(other)}
                </option>
              ))}
            </select>
          ) : (
            <span class="agent-thread-detail">{nameOf(thread)}</span>
          )}
        </div>
        <button class="button" onClick={() => void acceptAll(thread)}>
          Accept All
        </button>
        <button class="button secondary" onClick={() => void rejectAll(thread)}>
          Reject All
        </button>
      </header>
      <FileList key={thread.id} thread={thread} files={files} />
    </div>
  );
}

const linesText = (count: number) => (count === 1 ? "1 line" : `${count} lines`);
const spoken = ({ added, removed }: { added: number; removed: number }) => `${linesText(added)} added, ${linesText(removed)} removed`;

const nameOf = (thread: AgentSession) => `${thread.title.value || "New Thread"} · ${thread.agentName}`;

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span class="agent-review-counts">
      <span class="agent-diff-added" aria-label={`${linesText(added)} added`}>
        +{added}
      </span>{" "}
      <span class="agent-diff-removed" aria-label={`${linesText(removed)} removed`}>
        −{removed}
      </span>
    </span>
  );
}

function FileList({ thread, files }: { thread: AgentSession; files: readonly ChangedFile[] }) {
  const list = useRef<HTMLDivElement>(null);
  /** Which row had the keyboard: when it goes, the one that takes its place has it. */
  const row = useRef<number | undefined>(undefined);
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>(".agent-review-row") ?? [])];

  const settle = () => {
    if (row.current === undefined || list.current?.contains(document.activeElement)) return;
    // Only if nothing else took it.
    if (document.activeElement && document.activeElement !== document.body) return void (row.current = undefined);
    const all = rows();
    all[Math.min(row.current, all.length - 1)]?.focus();
  };
  useLayoutEffect(settle);
  useSignalEffect(() => {
    const wanted = revealed.value;
    if (!wanted) return;
    choices.value = { ...choices.peek(), [wanted.path]: true };
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(wanted.path)}"]`)?.focus());
  });
  useEffect(() => () => void (pageFocus.value = undefined), []);

  return (
    <div
      class="agent-review-files"
      ref={list}
      role="tree"
      aria-label="Changed files"
      data-vim-keys
      onKeyDown={(e) => moveBetweenRows(e, ".agent-review-row")}
      onFocusIn={(e) => (row.current = rows().indexOf((e.target as HTMLElement).closest(".agent-review-row") as HTMLElement))}
      onFocusOut={(e) => {
        if (e.relatedTarget instanceof Node && list.current?.contains(e.relatedTarget)) return;
        if (e.relatedTarget) row.current = undefined;
        pageFocus.value = undefined;
      }}
    >
      {files.map((file, index) => (
        <FileRow key={file.path} thread={thread} file={file} first={index === 0} open={choices.value[file.path] ?? files.length <= OPEN_FILES} changed={settle} />
      ))}
    </div>
  );
}

/** What is in the file now, also as the user types in it. */
function useCurrentText(file: ChangedFile, wanted: boolean): { text?: FileText; error?: string } {
  const [current, setCurrent] = useState<{ text?: FileText; error?: string }>({});
  useEffect(() => {
    if (!wanted) return;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      const mine = ++request;
      presentText(file.path).then(
        (text) => mine === request && setCurrent({ text }),
        (error: unknown) => mine === request && setCurrent({ error: errorMessage(error) }),
      );
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(read, 100);
    };
    read();
    const disk = onDidFilesChange((changes) => changes.some(({ path }) => path === file.path) && soon());
    const typed = effect(() => {
      const listener = textFiles.files.value.find(({ path }) => path === file.path)?.model.onDidChangeContent(soon);
      return () => listener?.dispose();
    });
    return () => {
      request = -1;
      clearTimeout(timer);
      disk.dispose();
      typed();
    };
  }, [file, wanted]);
  return current;
}

function FileRow({ thread, file, first, open, changed }: { thread: AgentSession; file: ChangedFile; first: boolean; open: boolean; changed: () => void }) {
  const { path, opaque } = file;
  const current = useCurrentText(file, open && !opaque);
  const counts = countFile(file);
  const shown = thread.shortPath(path);
  const name = basename(path);
  const kind = opaque ? "" : file.base === null ? "New file" : file.last === null ? "Deleted" : "";
  const toggle = () => (choices.value = { ...choices.peek(), [path]: !open });
  const hunks = open && current.text !== undefined ? openChanges(file, current.text).hunks : [];
  const lines = hunks.length ? linesOf(current.text!) : [];
  // Its changes come after the row, and the keyboard may wait for them.
  useLayoutEffect(changed, [current]);
  return (
    <div class="agent-review-file" role="none">
      <div
        class="scm-row agent-review-row agent-review-title"
        role="treeitem"
        aria-level={1}
        aria-expanded={open}
        aria-label={`${shown}${kind && `, ${kind}`}, ${opaque ? "content not shown" : spoken(counts)}`}
        tabIndex={0}
        data-autofocus={first || undefined}
        data-path={path}
        title={path}
        onFocus={() => (pageFocus.value = { thread, path })}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === " " || e.key === (open ? "ArrowLeft" : "ArrowRight")) {
            e.preventDefault();
            toggle();
          } else if (e.key === "Enter") {
            e.preventDefault();
            void openChange(thread, path);
          }
        }}
      >
        <Codicon name={open ? "chevron-down" : "chevron-right"} class="scm-twistie" />
        <Codicon name={fileIcon(name)} class="scm-file-icon" />
        <span class={`scm-name${file.last === null && !opaque ? " deleted" : ""}`}>
          <ExactText text={name} />
        </span>
        <span class="scm-folder">
          <ExactText text={shown === name ? "" : dirname(shown)} />
        </span>
        {kind && <span class="agent-diff-new">{kind}</span>}
        {!opaque && <Counts {...counts} />}
        <span class="agent-review-row-actions">
          <RowButton text="Open" label={`Open ${shown}`} run={() => openChange(thread, path)} disabled={file.last === null} />
          <RowButton text="Accept" label={`Accept ${shown}`} run={() => accept(thread, path)} />
          <RowButton text="Reject" label={`Reject ${shown}`} run={() => reject(thread, path)} disabled={opaque} />
        </span>
      </div>
      {open && opaque && <p class="agent-review-note">What was in this file before was not kept, because it is large or not text. It can be accepted, but not put back.</p>}
      {open && current.error && <p class="agent-review-note">{current.error}</p>}
      {open && hunks.length > 0 && (
        <div role="group">
          {hunks.map((hunk, index) => (
            <HunkRow key={index} thread={thread} path={path} hunk={hunk} lines={lines} number={index + 1} count={hunks.length} />
          ))}
        </div>
      )}
    </div>
  );
}

function RowButton({ text, label, run, disabled }: { text: string; label: string; run: () => unknown; disabled?: boolean }) {
  return (
    <button
      class="agent-review-button"
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        void run();
      }}
    >
      {text}
    </button>
  );
}

function HunkRow({ thread, path, hunk, lines, number, count }: { thread: AgentSession; path: string; hunk: Hunk; lines: readonly string[]; number: number; count: number }) {
  const [all, setAll] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  // Another change can take this row while it has the keyboard.
  useLayoutEffect(() => {
    if (document.activeElement === row.current) pageFocus.value = { thread, path, hunk };
  }, [hunk]);
  const end = hunk.modifiedStart + hunk.modifiedLength;
  const same = (texts: readonly string[]) => texts.map((text) => ({ type: "same" as const, text }));
  // The empty string after the last line end of a file is no line.
  const last = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  const whole = (texts: readonly string[], others: readonly string[]) => (!others.length && count === 1 && texts.length > 1 && texts.at(-1) === "" && (!lines.length || hunk.modifiedLength === lines.length) ? texts.slice(0, -1) : texts);
  const [removed, added] = [whole(hunk.removed, hunk.added), whole(hunk.added, hunk.removed)];
  const drawn = [
    ...same(lines.slice(Math.max(0, hunk.modifiedStart - CONTEXT_LINES), hunk.modifiedStart)),
    ...removed.map((text) => ({ type: "removed" as const, text })),
    ...added.map((text) => ({ type: "added" as const, text })),
    ...same(lines.slice(end, Math.min(last, end + CONTEXT_LINES))),
  ];
  const shown = all ? drawn : drawn.slice(0, DRAWN_LINES);
  return (
    <div
      ref={row}
      class="agent-review-row agent-review-hunk"
      role="treeitem"
      aria-level={2}
      aria-label={`Change ${number} of ${count}, line ${hunk.modifiedStart + 1}: ${spoken({ added: added.length, removed: removed.length })}`}
      tabIndex={0}
      onFocus={() => (pageFocus.value = { thread, path, hunk })}
      onDblClick={() => void openChange(thread, path, hunk)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") {
          e.preventDefault();
          void openChange(thread, path, hunk);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          e.currentTarget.closest(".agent-review-file")?.querySelector<HTMLElement>(".agent-review-title")?.focus();
        }
      }}
    >
      <div class="agent-review-hunk-actions">
        <span class="agent-review-line">Line {hunk.modifiedStart + 1}</span>
        <RowButton text="Accept" label={`Accept change ${number}`} run={() => accept(thread, path, hunk)} />
        <RowButton text="Reject" label={`Reject change ${number}`} run={() => reject(thread, path, hunk)} />
      </div>
      <div class="agent-review-code">
        {shown.map(({ type, text }, index) => (
          <div key={index} class={`agent-diff-line agent-diff-${type}`}>
            <span class="agent-diff-sign">{type === "added" ? "+" : type === "removed" ? "−" : " "}</span>
            <span class="agent-diff-text">
              <ExactText text={text} />
            </span>
          </div>
        ))}
      </div>
      {shown.length < drawn.length && (
        <button class="link-button" onClick={() => setAll(true)}>
          Show {drawn.length - shown.length} more lines
        </button>
      )}
    </div>
  );
}
