// Where the user writes to an agent, with what applies to the thread: its
// permission mode, and the models, efforts and other options that the agent
// itself offers (SRS ACP-11, ACP-13).

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import type { AgentCommand, ConfigOption, OptionValue } from "../../agent-host/protocol/types";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import type { PermissionMode } from "../../agent-host/transcript";
import { errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { Codicon } from "../ui/labels";
import { MODE_ICONS, usageText } from "./parts";

/** What was typed and not sent, by thread. */
const drafts = new Map<string, string>();

export function Composer({ thread }: { thread: AgentSession }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(drafts.get(thread.id) ?? "");
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const status = thread.status.value;
  const working = status === "busy" || status === "permission" || status === "starting";

  const change = (value: string) => {
    drafts.set(thread.id, value);
    setText(value);
    setActive(0);
    setDismissed(false);
  };
  useLayoutEffect(() => {
    const el = input.current!;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 240)}px`;
  }, [text]);

  const typed = /^\/(\S*)$/.exec(text);
  const commands: AgentCommand[] = typed && !dismissed ? thread.commands.value.filter((command) => command.name.toLowerCase().startsWith(typed[1].toLowerCase())) : [];
  // What to write after a command, until something is written.
  const named = /^\/(\S+) $/.exec(text)?.[1];
  const hint = named && thread.commands.value.find((command) => command.name === named)?.hint;
  const complete = (command: AgentCommand) => {
    change(`/${command.name} `);
    input.current!.focus();
  };

  const send = async () => {
    if (!text.trim() || working) return;
    const sent = text;
    change("");
    const accepted = await thread.prompt([{ type: "text", text: sent.trim() }]);
    // The thread shows why; what was typed is not lost.
    if (!accepted && !drafts.get(thread.id)) {
      drafts.set(thread.id, sent);
      if (input.current) setText(sent);
    }
  };

  const usage = usageText(thread.usage.value);
  return (
    <div class="agent-composer">
      {commands.length > 0 && (
        <div class="agent-commands" role="listbox" id="agent-commands" aria-label="Commands of the agent">
          {commands.map((command, index) => (
            <div key={command.name} id={`agent-command-${index}`} role="option" aria-selected={index === active} class={`agent-command-row${index === active ? " active" : ""}`} onMouseDown={(e) => (e.preventDefault(), complete(command))}>
              <span class="agent-command-name">
                /{command.name}
                {command.hint && <span class="agent-command-hint"> {command.hint}</span>}
              </span>
              <span class="agent-command-description">{command.description}</span>
            </div>
          ))}
        </div>
      )}
      {hint && (
        <div class="agent-label" id="agent-command-hint">
          /{named} <i>{hint}</i>
        </div>
      )}
      <div class="agent-input">
        <textarea
          ref={input}
          rows={2}
          data-autofocus
          aria-label={`Message to ${thread.agentName}`}
          aria-controls={commands.length ? "agent-commands" : undefined}
          aria-describedby={hint ? "agent-command-hint" : undefined}
          aria-activedescendant={commands.length ? `agent-command-${active}` : undefined}
          placeholder={`Ask ${thread.agentName}${thread.commands.value.length ? ", or type / for its commands" : ""}`}
          value={text}
          onInput={(e) => change(e.currentTarget.value)}
          onKeyDown={(e) => {
            // Enter also ends the composing of a character.
            if (e.isComposing) return;
            if (commands.length) {
              const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              if (step) {
                e.preventDefault();
                setActive((active + step + commands.length) % commands.length);
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && commands[active].name !== typed![1])) {
                e.preventDefault();
                complete(commands[active]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(true);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {working ? (
          <button class="action-button agent-send" title="Stop" aria-label="Stop" onClick={() => thread.cancel()}>
            <Codicon name="debug-stop" />
          </button>
        ) : (
          <button class="action-button agent-send" title="Send (Enter)" aria-label="Send" disabled={!text.trim()} onClick={() => void send()}>
            <Codicon name="send" />
          </button>
        )}
      </div>
      <div class="agent-options">
        <ModePicker thread={thread} />
        {sorted(thread.choices.value).map((option) => (
          <OptionPicker key={option.id} option={option} thread={thread} />
        ))}
        {usage && (
          <span class="agent-usage" title="As the agent reports it">
            {usage}
          </span>
        )}
      </div>
      {thread.decidesItself.value && (
        <div class="agent-note">
          <Codicon name="info" />
          <span>
            {thread.agentName} decides itself what it asks for, so it may act in the workspace without a question here.
            {thread.askSetting !== undefined && (
              <>
                {" "}
                Its own setting <code>{thread.askSetting}</code> says when it asks.
              </>
            )}
          </span>
        </div>
      )}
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
      <select class="agent-select" aria-label="Permission mode" value={mode} onChange={(e) => thread.setMode(e.currentTarget.value as PermissionMode)}>
        {PERMISSION_MODES.map(({ id, label, description }) => (
          <option key={id} value={id} title={description}>
            {label}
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
      notifications.error(`${thread.agentName} did not change “${option.name}”: ${errorMessage(error)}`);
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
  }, [threads]);
}
