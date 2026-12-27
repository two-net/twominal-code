// Where the user writes to an agent and adds context (SRS AP-3, AP-10), with
// what applies to the thread: its permission mode, and the models, efforts and other options that the agent
// itself offers (SRS ACP-11, ACP-13).

import { signal, useSignalEffect, type Signal } from "@preact/signals";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import type { AgentCommand, ConfigOption, OptionValue } from "../../agent-host/protocol/types";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import type { PermissionMode } from "../../agent-host/transcript";
import { t, tParts } from "../../base/l10n";
import { isMac } from "../../base/os";
import { errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { workspaceTrusted } from "../trust/trust";
import { AnyIcon, type ItemIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { shown } from "../ui/paths";
import { openPath } from "./agentsService";
import { attach, attachmentsOf, droppedAttachments, findMentions, forgetAttachments, iconOf, keyOf, labelOf, partsOf, type Attachment, type Mention } from "./context";
import { MODE_ICONS, usageText } from "./parts";
import { focusQueue } from "./QueueView";

/** What was typed and not sent, by thread. Two boxes can write to one thread. */
const drafts = new Map<string, Signal<string>>();

export function draftOf(thread: AgentSession): Signal<string> {
  let draft = drafts.get(thread.id);
  if (!draft) {
    draft = signal("");
    drafts.set(thread.id, draft);
  }
  return draft;
}

/** One line of the list above the box: a command of the agent (`/`), or something to add (`@`). */
interface Suggestion {
  key: string;
  label: string;
  hint?: string;
  description?: string;
  icon?: ItemIcon;
  accept(): void;
}

/** A mention that is being written before the cursor. */
function mentionAt(text: string, cursor: number): { start: number; query: string } | undefined {
  const match = /(?:^|[\s(])@([^\s@]*)$/.exec(text.slice(0, cursor));
  return match ? { start: cursor - match[1].length - 1, query: match[1] } : undefined;
}

/** Where a box is: there is one in the Agents view, and one in the Harness. */
export type ComposerPlace = "view" | "harness";

const focusRequest = signal<{ place: ComposerPlace; done?: boolean } | undefined>(undefined);

/** Puts the cursor into a box, at the latest when it comes to the screen. */
export function focusComposer(place: ComposerPlace): void {
  focusRequest.value = { place };
}

/** `thread` may change while it stays on screen. `name` is what the box calls it. */
export function Composer({ thread, place = "view", name = thread.agentName }: { thread: AgentSession; place?: ComposerPlace; name?: string }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const draft = draftOf(thread);
  const text = draft.value;
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [cursor, setCursor] = useState(text.length);
  const [mentions, setMentions] = useState<readonly Mention[]>([]);
  const status = thread.status.value;
  const working = status === "busy" || status === "permission" || status === "starting";
  const steers = working && thread.steers.value;
  const attachments = attachmentsOf(thread);

  const change = (value: string, at = input.current?.selectionStart ?? value.length) => {
    draft.value = value;
    setCursor(at);
    setActive(0);
    setDismissed(false);
  };
  /** Writes into the box as if the user had. */
  const write = (value: string, at: number) => {
    const el = input.current!;
    el.value = value;
    el.setSelectionRange(at, at);
    el.focus();
    change(value, at);
  };
  useLayoutEffect(() => {
    const el = input.current!;
    const around = el.parentElement!;
    // Measured without getting smaller: the transcript above would grow for
    // that moment, move, and then no longer be at its end.
    around.style.minHeight = `${around.offsetHeight}px`;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 240)}px`;
    around.style.minHeight = "";
  }, [text]);
  useLayoutEffect(() => {
    setCursor(input.current!.selectionStart);
    setActive(0);
    setDismissed(document.activeElement !== input.current);
  }, [thread]);
  useSignalEffect(() => {
    const request = focusRequest.value;
    if (request?.place !== place || request.done) return;
    request.done = true;
    input.current?.focus();
  });

  const mention = dismissed ? undefined : mentionAt(text, cursor);
  const query = mention?.query;
  useEffect(() => {
    if (query === undefined) return setMentions([]);
    let stale = false;
    void findMentions(query).then((found) => !stale && setMentions(found));
    return () => void (stale = true);
  }, [query]);

  const typed = /^\/(\S*)$/.exec(text);
  const commands: AgentCommand[] = typed && !dismissed ? thread.commands.value.filter((command) => command.name.toLowerCase().startsWith(typed[1].toLowerCase())) : [];
  // What to write after a command, until something is written.
  const named = /^\/(\S+) $/.exec(text)?.[1];
  const hint = named && thread.commands.value.find((command) => command.name === named)?.hint;

  const suggestions: Suggestion[] = mention
    ? mentions.map((found) => ({
        key: keyOf(found.attachment),
        label: found.label,
        description: found.description,
        icon: found.icon,
        accept() {
          attach(thread, [found.attachment]);
          const name = `@${found.label.replace(/\s+/g, "-")} `;
          write(text.slice(0, mention.start) + name + text.slice(cursor), mention.start + name.length);
        },
      }))
    : commands.map(({ name, hint: wants, description }) => ({ key: name, label: `/${name}`, hint: wants, description, accept: () => write(`/${name} `, name.length + 2) }));

  const add = () => {
    const at = input.current!.selectionStart;
    const before = text.slice(0, at);
    const sign = before && !/\s$/.test(before) ? " @" : "@";
    write(before + sign + text.slice(at), at + sign.length);
  };

  const ready = !!text.trim() || attachments.value.length > 0;
  const send = async (queue: boolean) => {
    if (!ready) return;
    const [sent, along] = [text, attachments.peek()];
    change("", 0);
    attachments.value = [];
    try {
      const parts = [...(sent.trim() ? [{ type: "text" as const, text: sent.trim() }] : []), ...(await Promise.all(along.map(async (item) => partsOf(item, "path" in item ? await thread.placeOf(item.path) : undefined)))).flat()];
      if (await thread.submit(parts, { queue })) return;
    } catch (error) {
      notifications.warn(errorMessage(error));
    }
    // The thread shows why; what was typed is not lost.
    attachments.value = [...along, ...attachments.peek()];
    if (!draft.peek()) draft.value = sent;
  };
  const sendLabel = !working ? { icon: "send", label: t("Send"), title: t("Send (Enter)") } : steers ? { icon: "newline", label: t("Say It in the Running Turn"), title: t("Say it in the running turn (Enter). {0} lets it wait for the next.", isMac() ? t("Option+Enter") : t("Alt+Enter")) } : { icon: "add", label: t("Add to the Queue"), title: t("Send when this turn is done (Enter)") };

  const usage = usageText(thread.usage.value);
  return (
    <div class="agent-composer">
      {suggestions.length > 0 && <Suggestions id={`${id}-list`} list={suggestions} active={active} label={mention ? t("What to add") : t("Commands of the agent")} />}
      {hint && (
        <div class="agent-label" id={`${id}-hint`}>
          /{named} <i>{hint}</i>
        </div>
      )}
      <Chips list={attachments} back={() => input.current?.focus()} />
      <div class="agent-input">
        <textarea
          ref={input}
          rows={2}
          data-autofocus
          aria-label={t("Message to {0}", name)}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-controls={suggestions.length ? `${id}-list` : undefined}
          aria-describedby={hint ? `${id}-hint` : undefined}
          aria-activedescendant={suggestions.length ? `${id}-list-${active}` : undefined}
          placeholder={thread.commands.value.length ? t("Ask {0}, @ to add context, / for commands", name) : t("Ask {0}, @ to add context", name)}
          value={text}
          onInput={(e) => change(e.currentTarget.value)}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          onBlur={() => setDismissed(true)}
          onFocus={() => setDismissed(false)}
          onPaste={(e) => {
            const files = [...(e.clipboardData?.files ?? [])];
            // Text that was copied with a picture of itself is text.
            if (!files.length || e.clipboardData?.types.includes("text/plain")) return;
            e.preventDefault();
            void droppedAttachments(files).then((items) => attach(thread, items));
          }}
          onKeyDown={(e) => {
            // Enter also ends the composing of a character.
            if (e.isComposing) return;
            if (suggestions.length) {
              const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              if (step) {
                e.preventDefault();
                setActive((active + step + suggestions.length) % suggestions.length);
                return;
              }
              const chosen = suggestions[Math.min(active, suggestions.length - 1)];
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && chosen.label !== text)) {
                e.preventDefault();
                chosen.accept();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(true);
                return;
              }
            }
            if (e.key === "Backspace" && !text && attachments.peek().length) {
              e.preventDefault();
              attachments.value = attachments.peek().slice(0, -1);
              return;
            }
            if (e.key === "ArrowUp" && !text && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && focusQueue(thread, e.currentTarget.closest(".agent-thread, .harness"))) {
              e.preventDefault();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              void send(e.altKey);
            }
          }}
        />
        {working && (
          <button class="action-button agent-send" title={t("Stop")} aria-label={t("Stop")} onClick={() => thread.cancel()}>
            <Codicon name="debug-stop" />
          </button>
        )}
        <button class="action-button agent-send" title={sendLabel.title} aria-label={sendLabel.label} disabled={!ready} onClick={() => void send(false)}>
          <Codicon name={sendLabel.icon} />
        </button>
      </div>
      <div class="agent-options">
        <button class="action-button" title={t("Add files, selections, symbols, terminal output or pictures (@)")} aria-label={t("Add Context")} onClick={add}>
          <Codicon name="mention" />
        </button>
        <ModePicker thread={thread} />
        {sorted(thread.choices.value).map((option) => (
          <OptionPicker key={option.id} option={option} thread={thread} />
        ))}
        {usage && (
          <span class="agent-usage" title={t("As the agent reports it")}>
            {usage}
          </span>
        )}
      </div>
      {thread.decidesItself.value && (
        <div class="agent-note">
          <Codicon name="info" />
          <span>
            {t("{0} decides itself what it asks for, so it may act in the workspace without a question here.", thread.agentName)}
            {thread.askSetting !== undefined && <> {tParts("Its own setting {0} says when it asks.", <code>{thread.askSetting}</code>)}</>}
          </span>
        </div>
      )}
    </div>
  );
}

function Suggestions({ id, list, active, label }: { id: string; list: readonly Suggestion[]; active: number; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = box.current?.children[active] as HTMLElement | undefined;
    if (!row || !box.current) return;
    const { scrollTop, clientHeight } = box.current;
    if (row.offsetTop < scrollTop) box.current.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > scrollTop + clientHeight) box.current.scrollTop = row.offsetTop + row.offsetHeight - clientHeight;
  }, [active, list.length]);
  return (
    <div class="agent-commands" role="listbox" id={id} aria-label={label} ref={box}>
      {list.map((item, index) => (
        <div key={item.key} id={`${id}-${index}`} role="option" aria-selected={index === active} class={`agent-command-row${index === active ? " active" : ""}`} onMouseDown={(e) => (e.preventDefault(), item.accept())}>
          {item.icon && <AnyIcon icon={item.icon} />}
          <span class="agent-command-name">
            {item.label}
            {item.hint && <span class="agent-command-hint"> {item.hint}</span>}
          </span>
          <span class="agent-command-description">{item.description}</span>
        </div>
      ))}
    </div>
  );
}

/** What goes along with the message. */
function Chips({ list, back }: { list: Signal<readonly Attachment[]>; back: () => void }) {
  if (!list.value.length) return null;
  return (
    <div class="agent-chips" role="list" aria-label={t("Added to the message")}>
      {list.value.map((item) => {
        const label = labelOf(item);
        const open = item.kind === "file" ? () => openPath(item.path) : item.kind === "part" ? () => openPath(item.path, item.lines.start) : item.kind === "pages" ? () => openPath(item.path, undefined, { page: item.pages.start }) : item.kind === "frame" ? () => openPath(item.path, undefined, item) : undefined;
        return (
          <span key={keyOf(item)} class="agent-chip" role="listitem" title={"path" in item ? shown(item.path) : label}>
            {item.kind === "image" || item.kind === "frame" ? <img src={`data:${item.mimeType};base64,${item.data}`} alt="" /> : <AnyIcon icon={iconOf(item)} />}
            {open ? (
              <button class="agent-chip-name" onClick={() => void open()}>
                {label}
              </button>
            ) : (
              <span class="agent-chip-name">{label}</span>
            )}
            <button
              class="action-button"
              title={t("Remove")}
              aria-label={t("Remove {0}", label)}
              onClick={() => {
                list.value = list.peek().filter((other) => other !== item);
                back();
              }}
            >
              <Codicon name="close" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

const ORDER = ["model", "thought_level"];
const rank = (option: ConfigOption) => {
  const index = ORDER.indexOf(option.category ?? "");
  return index < 0 ? ORDER.length : index;
};
const sorted = (options: readonly ConfigOption[]) => [...options].sort((a, b) => rank(a) - rank(b));

function ModePicker({ thread }: { thread: AgentSession }) {
  const mode = thread.mode.value;
  return (
    <label class={`agent-option agent-mode agent-mode-${mode}`} title={PERMISSION_MODES.find((m) => m.id === mode)!.description}>
      <Codicon name={MODE_ICONS[mode]} />
      <select class="agent-select" aria-label={t("Permission mode")} value={mode} onChange={(e) => thread.setMode(e.currentTarget.value as PermissionMode)}>
        {PERMISSION_MODES.map(({ id, label, description }) => (
          <option key={id} value={id} title={description} disabled={id === "bypass" && !workspaceTrusted.value}>
            {id === "bypass" && !workspaceTrusted.value ? t("{0} (only in a trusted folder)", label) : label}
          </option>
        ))}
      </select>
    </label>
  );
}

function OptionPicker({ option, thread }: { option: ConfigOption; thread: AgentSession }) {
  const select = useRef<HTMLSelectElement>(null);
  const set = async (value: string | boolean) => {
    try {
      await thread.setOption(option, value);
    } catch (error) {
      notifications.error(t("{0} did not change “{1}”: {2}", thread.agentName, option.name, errorMessage(error)));
    }
    // What the agent says counts, not what was clicked.
    if (select.current && option.type === "select") select.current.value = currentValue(thread, option);
  };
  if (option.type === "boolean") {
    return (
      <label class="agent-option" title={option.description ?? option.name}>
        <input type="checkbox" checked={option.value} onChange={(e) => void set(e.currentTarget.checked)} />
        {option.name}
      </label>
    );
  }
  const groups = new Map<string | undefined, OptionValue[]>();
  for (const value of option.values) groups.set(value.group, [...(groups.get(value.group) ?? []), value]);
  const choices = (values: OptionValue[]) =>
    values.map((value) => (
      <option key={value.value} value={value.value} title={value.description}>
        {value.name}
      </option>
    ));
  return (
    <label class="agent-option" title={option.description ?? option.name}>
      <select ref={select} class="agent-select" aria-label={option.name} value={option.value} onChange={(e) => void set(e.currentTarget.value)}>
        {[...groups].map(([group, values]) =>
          group === undefined ? (
            choices(values)
          ) : (
            <optgroup key={group} label={group}>
              {choices(values)}
            </optgroup>
          ),
        )}
      </select>
    </label>
  );
}

function currentValue(thread: AgentSession, option: ConfigOption): string {
  const now = thread.options.peek().find((other) => other.id === option.id);
  return now?.type === "select" ? now.value : "";
}

/** Forgets drafts of threads that are gone. */
export function useDrafts(threads: readonly AgentSession[]): void {
  useEffect(() => {
    const ids = new Set(threads.map((thread) => thread.id));
    for (const id of drafts.keys()) if (!ids.has(id)) drafts.delete(id);
    forgetAttachments(ids);
  }, [threads]);
}
