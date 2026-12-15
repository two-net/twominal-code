// The Terminal panel: the active group's terminals side by side, the list of
// terminals on the right, and a find box per terminal.

import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { executeCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { configuration } from "../config/configuration";
import { moveDivider } from "../layout/dividers";
import { Sash } from "../layout/Sash";
import { AnyIcon, type ItemIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { useSplitMotion } from "../ui/motion";
import { useAnnounced } from "../accessibility/useAnnounced";
import { moveBetweenRows } from "../ui/rowKeys";
import { rowKind } from "../ui/rowKind";
import type { TerminalInstance } from "./terminalInstance";
import { evenSizes } from "./terminalModel";
import {
  activeGroup,
  activePanelTerminal,
  allTerminals,
  createTerminal,
  findFocused,
  focusWhenShown,
  setActiveTerminal,
  showTabMenu,
  tabsWidth,
  terminalGroups,
  type TerminalGroup,
} from "./terminalService";

const MIN_PANE = 80;

/** Whether the list of terminals shows (`terminal.integrated.tabs.*`). */
function tabListShown(): boolean {
  configuration.version.value;
  const count = allTerminals.value.length;
  const hide = settingValue<string>("terminal.integrated.tabs.hideCondition", "singleTerminal");
  return (
    settingValue("terminal.integrated.tabs.enabled", true) &&
    count > 0 &&
    !(hide === "singleTerminal" && count === 1) &&
    !(hide === "singleGroup" && terminalGroups.value.length === 1)
  );
}

export function TerminalView() {
  // Showing the panel with no terminal starts one, as in VS Code.
  useEffect(() => {
    if (allTerminals.peek().length === 0) void createTerminal({ focus: document.activeElement === document.body });
  }, []);
  const group = activeGroup.value;
  const showTabs = tabListShown();
  const tabsLeft = settingValue<string>("terminal.integrated.tabs.location", "right") === "left";
  const start = useRef(0);
  const tabs = showTabs && (
    <>
      <Sash
        orientation="vertical"
        onDragStart={() => (start.current = tabsWidth.value)}
        onDrag={(delta) => (tabsWidth.value = Math.max(80, Math.min(480, start.current + (tabsLeft ? delta : -delta))))}
        onReset={() => (tabsWidth.value = 150)}
      />
      <TerminalTabs />
    </>
  );
  return (
    <div class={`terminal-view${tabsLeft ? " tabs-left" : ""}`}>
      {group ? <GroupView key={group.id} group={group} /> : <div class="terminal-group" />}
      {tabs}
    </div>
  );
}

function GroupView({ group }: { group: TerminalGroup }) {
  const instances = group.instances.value;
  const sizes = group.sizes.value.length === instances.length ? group.sizes.value : evenSizes(instances.length);
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef({ sizes: [] as number[], width: 1 });
  useSplitMotion(container, instances.map((i) => i.id).join(), "data-terminal", "var(--wb-panel-bg)");
  return (
    <div class="terminal-group" ref={container}>
      {instances.map((instance, i) => (
        <Fragment key={instance.id}>
          {i > 0 && (
            <Sash
              orientation="vertical"
              onDragStart={() => {
                drag.current = { sizes: group.sizes.peek(), width: container.current?.clientWidth || 1 };
              }}
              onDrag={(delta) => {
                const { sizes, width } = drag.current;
                group.sizes.value = moveDivider(sizes, i, delta / width, Math.min(0.45, MIN_PANE / width));
              }}
              onReset={() => (group.sizes.value = evenSizes(instances.length))}
            />
          )}
          <TerminalPane instance={instance} size={sizes[i] ?? 1} active={group.active.value === instance} />
        </Fragment>
      ))}
    </div>
  );
}

export function TerminalPane({ instance, size, active }: { instance: TerminalInstance; size: number; active: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    instance.attach(body.current!);
    return () => instance.detach();
  }, [instance]);
  useEffect(() => {
    instance.xterm.textarea?.toggleAttribute("data-autofocus", active);
  }, [instance, active]);
  const exited = instance.exitCode.value !== undefined;
  return (
    <div
      class={`terminal-pane${active ? " active" : ""}${exited ? " exited" : ""}`}
      style={{ flex: `${size} 1 0` }}
      onMouseDown={() => setActiveTerminal(instance)}
    >
      <div class="terminal-pane-body" data-terminal={instance.id} ref={body} />
      {instance.findVisible.value && <FindWidget instance={instance} />}
    </div>
  );
}

/** Its icon, in its colour. */
export function iconOf({ launch: { icon = "terminal", color } }: TerminalInstance): ItemIcon {
  if (!color) return icon;
  return typeof icon === "string" ? { codicon: icon, color } : "codicon" in icon ? { color, ...icon } : icon;
}

/** The rows of the list, each about its terminal. */
export const terminalRows = rowKind<TerminalInstance>("terminalTabsFocus");

function TerminalTabs() {
  const active = activePanelTerminal.value;
  return (
    <div class="terminal-tabs" role="list" aria-label={t("Terminals")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".terminal-tab")} style={{ width: `${tabsWidth.value}px` }}>
      {terminalGroups.value.map((group) => {
        const instances = group.instances.value;
        return instances.map((instance, i) => (
          <div
            key={instance.id}
            ref={terminalRows.row(instance)}
            role="listitem"
            tabIndex={0}
            aria-current={instance === active}
            aria-label={instances.length > 1 ? t("{0}, split {1} of {2}", instance.title.value, i + 1, instances.length) : instance.title.value}
            class={`terminal-tab${instance === active ? " active" : ""}`}
            title={instance.title.value}
            onClick={() => {
              setActiveTerminal(instance);
              focusWhenShown(instance);
            }}
            onDblClick={() => {
              setActiveTerminal(instance);
              void executeCommand("workbench.action.terminal.rename");
            }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              setActiveTerminal(instance);
              // Space shows the terminal and stays in the list, as in the explorer.
              if (e.key === "Enter") focusWhenShown(instance);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              showTabMenu(instance);
            }}
          >
            <span class="terminal-tab-tree" aria-hidden="true">
              {instances.length > 1 ? (i === 0 ? "┌" : i === instances.length - 1 ? "└" : "├") : ""}
            </span>
            <AnyIcon icon={iconOf(instance)} />
            <span class="terminal-tab-label">{instance.title.value}</span>
            <span class="terminal-tab-actions">
              <button
                class="action-button"
                title={t("Split Terminal")}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTerminal(instance);
                  void executeCommand("workbench.action.terminal.split");
                }}
              >
                <Codicon name="split-horizontal" />
              </button>
              <button
                class="action-button"
                title={t("Kill Terminal")}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTerminal(instance);
                  void executeCommand("workbench.action.terminal.kill");
                }}
              >
                <Codicon name="trash" />
              </button>
            </span>
          </div>
        ));
      })}
    </div>
  );
}

function FindWidget({ instance }: { instance: TerminalInstance }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const options = instance.findOptions.value;
  const results = instance.findResults.value;
  const query = instance.findQuery.value;
  const label = !query ? t("No results") : !results || results.count === 0 ? t("No results") : results.index < 0 ? `${results.count}+ results` : t("{0} of {1}", results.index + 1, results.count);
  useAnnounced(query ? label : undefined, "terminal find");
  return (
    <div
      class="terminal-find"
      onFocusCapture={(e) => (findFocused.value = e.target === input.current ? "input" : "widget")}
      onBlurCapture={() => (findFocused.value = undefined)}
    >
      <div class="terminal-find-input">
        <input
          ref={input}
          class="input"
          type="text"
          placeholder={t("Find")}
          aria-label={t("Find")}
          value={query}
          onInput={(e) => {
            instance.findQuery.value = (e.target as HTMLInputElement).value;
            instance.find(false, true);
          }}
          onKeyDown={(e) => {
            if (e.defaultPrevented) return;
            if (e.key === "Escape") {
              e.preventDefault();
              instance.hideFind();
            } else if (e.key === "Enter") {
              e.preventDefault();
              // Upward first: the newest output is at the bottom.
              instance.find(!e.shiftKey);
            }
          }}
        />
        <button class={`search-toggle${options.caseSensitive ? " checked" : ""}`} title={t("Match Case")} aria-pressed={options.caseSensitive} onClick={() => instance.toggleFindOption("caseSensitive")}>
          <Codicon name="case-sensitive" />
        </button>
        <button class={`search-toggle${options.wholeWord ? " checked" : ""}`} title={t("Match Whole Word")} aria-pressed={options.wholeWord} onClick={() => instance.toggleFindOption("wholeWord")}>
          <Codicon name="whole-word" />
        </button>
        <button class={`search-toggle${options.regex ? " checked" : ""}`} title={t("Use Regular Expression")} aria-pressed={options.regex} onClick={() => instance.toggleFindOption("regex")}>
          <Codicon name="regex" />
        </button>
      </div>
      <span class={`terminal-find-results${query && (!results || results.count === 0) ? " none" : ""}`}>{label}</span>
      <button class="action-button" title={t("Previous Match")} aria-label={t("Previous Match")} onClick={() => instance.find(true)}>
        <Codicon name="arrow-up" />
      </button>
      <button class="action-button" title={t("Next Match")} aria-label={t("Next Match")} onClick={() => instance.find(false)}>
        <Codicon name="arrow-down" />
      </button>
      <button class="action-button" title={t("Close")} onClick={() => instance.hideFind()}>
        <Codicon name="close" />
      </button>
    </div>
  );
}

/** The panel title's actions: the terminal's name when the list is hidden, new, split and kill. */
export function TerminalActions() {
  const active = activePanelTerminal.value;
  return (
    <>
      {!tabListShown() && active && <span class="terminal-title">{active.title.value}</span>}
      <button class="action-button" title={t("New Terminal")} onClick={() => void executeCommand("workbench.action.terminal.new")}>
        <Codicon name="add" />
      </button>
      <button class="action-button" title={t("Launch Profile…")} onClick={() => void executeCommand("workbench.action.terminal.newWithProfile")}>
        <Codicon name="chevron-down" />
      </button>
      <button class="action-button" title={t("Split Terminal")} disabled={!active} onClick={() => void executeCommand("workbench.action.terminal.split")}>
        <Codicon name="split-horizontal" />
      </button>
      <button class="action-button" title={t("Kill Terminal")} disabled={!active} onClick={() => void executeCommand("workbench.action.terminal.kill")}>
        <Codicon name="trash" />
      </button>
    </>
  );
}
