// The Run and Debug view (SRS WB-13): the configuration to start, then the
// Variables, Watch, Call Stack and Breakpoints sections, as in VS Code.

import { signal, type Signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { t, tParts } from "../../base/l10n";
import { basename } from "../../base/paths";
import { executeCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { DebugToolbar } from "./DebugToolbar";
import { editors } from "../editor/editors";
import { keybindingLabel } from "../keybindings/defaults";
import { quickInput } from "../quickinput/quickinput";
import { contextMenu } from "../menus";
import { registerAppPane } from "../views/paneRegistry";
import { Panes, Welcomes, type OwnPane } from "../views/Panes";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { shown } from "../ui/paths";
import { moveBetweenRows } from "../ui/rowKeys";
import { relativeLabel, workspaceFolders } from "../workspace";
import { describePlace, isCell } from "./cellBreakpoints";
import { breakpointIcon, type FunctionBreakpoint, type SourceBreakpoint } from "./breakpoints";
import {
  breakpointRows,
  callStackRows,
  canSet,
  editingWatch,
  expandedPaths,
  renameFunction,
  toggleExpanded,
  variableRows,
  watchRows,
  type CallStackRow,
  type VariableRow,
  type WatchRow,
} from "./debugRows";
import {
  addWatch,
  breakpoints,
  DEBUG_VIEW_ID,
  debugState,
  editWatch,
  focus,
  focusedFrame,
  focusedSession,
  focusedThread,
  inspectionVersion,
  launchChoices,
  openFrame,
  placeOfFrame,
  selectChoice,
  selectedChoice,
  sessions,
  stoppedLabel,
  watchExpressions,
  type WatchExpression,
} from "./debugService";
import type { DebugSession, ThreadModel } from "./debugSession";
import type { Scope, StackFrame, Variable } from "./protocol";
import { placeUri, sourceUri } from "./sources";

const withKey = (title: string, command: string) => {
  const key = keybindingLabel(command);
  return key ? `${title} (${key})` : title;
};

// ---- The start widget, in the view's title ----

export function DebugActions() {
  if (sessions.value.length && settingValue<string>("debug.toolBarLocation", "floating") === "docked") return <DebugToolbar docked />;
  const choices = launchChoices.value;
  const selected = selectedChoice.value;
  const index = choices.findIndex((c) => c.name === selected?.name && c.source === selected?.source);
  const label = (c: (typeof choices)[number]) => (c.where ? `${c.name} (${c.where})` : c.name);
  return (
    <div class="debug-start">
      <button class="action-button debug-start-button" title={withKey(t("Start Debugging"), "workbench.action.debug.start")} aria-label={t("Start Debugging")} onClick={() => void executeCommand("workbench.action.debug.start")}>
        <Codicon name="debug-start" />
      </button>
      <select
        class="debug-config-select"
        aria-label={t("Debug Launch Configurations")}
        title={selected ? label(choices[index] ?? { ...selected, compound: false }) : t("No Configurations")}
        value={String(index)}
        onChange={(e) => {
          const value = (e.currentTarget as HTMLSelectElement).value;
          if (value === "add") {
            (e.currentTarget as HTMLSelectElement).value = String(index);
            void executeCommand("debug.addConfiguration");
            return;
          }
          selectChoice(choices[Number(value)]);
        }}
      >
        {!choices.length && <option value="-1">{t("No Configurations")}</option>}
        {choices.map((c, i) => (
          <option key={`${c.source}:${c.name}`} value={String(i)}>
            {label(c)}
          </option>
        ))}
        <option disabled>──────────</option>
        <option value="add">{t("Add Configuration...")}</option>
      </select>
      <button class="action-button" title={t("Open 'launch.json'")} aria-label={t("Open launch.json")} onClick={() => void executeCommand("workbench.action.debug.configure")}>
        <Codicon name="gear" />
      </button>
    </div>
  );
}

// ---- Sections ----

const sectionState = {
  variables: signal(true),
  watch: signal(true),
  callStack: signal(true),
  breakpoints: signal(true),
};

function ActionButton({ icon, title, command, checked, label = title }: { icon: string; title: string; command: string; checked?: boolean; label?: string }) {
  return (
    <button class={`action-button${checked ? " checked" : ""}`} title={title} aria-label={label} aria-pressed={checked} onClick={() => void executeCommand(command)}>
      <Codicon name={icon} />
    </button>
  );
}

const startExpanded = signal(true);

export function registerDebugPanes(): void {
  const pane = (id: string, name: string, expanded: Signal<boolean>) => registerAppPane({ id, container: DEBUG_VIEW_ID, name, expanded });
  pane("workbench.debug.variablesView", t("Variables"), sectionState.variables);
  pane("workbench.debug.watchExpressionsView", t("Watch"), sectionState.watch);
  pane("workbench.debug.callStackView", t("Call Stack"), sectionState.callStack);
  pane("workbench.debug.breakPointsView", t("Breakpoints"), sectionState.breakpoints);
}

export function DebugView() {
  const hasConfigs = launchChoices.value.length > 0;
  const active = sessions.value.length > 0;
  const own: OwnPane[] =
    !hasConfigs && !active
      ? [{ id: "workbench.debug.welcome", title: t("Run"), expanded: startExpanded, body: () => <DebugWelcome /> }]
      : [
          { id: "workbench.debug.variablesView", title: t("Variables"), expanded: sectionState.variables, actions: <ActionButton icon="collapse-all" title={t("Collapse All")} command="variables.collapse" />, body: () => <VariablesView /> },
          {
            id: "workbench.debug.watchExpressionsView",
            title: t("Watch"),
            expanded: sectionState.watch,
            actions: (
              <>
                <ActionButton icon="add" title={t("Add Expression")} command="workbench.debug.viewlet.action.addWatchExpression" />
                <ActionButton icon="collapse-all" title={t("Collapse All")} command="watch.collapse" />
                <ActionButton icon="close-all" title={t("Remove All Expressions")} command="workbench.debug.viewlet.action.removeAllWatchExpressions" />
              </>
            ),
            body: () => <WatchView />,
          },
          { id: "workbench.debug.callStackView", title: t("Call Stack"), expanded: sectionState.callStack, body: () => <CallStackView /> },
        ];
  return <Panes container={DEBUG_VIEW_ID} own={[...own, breakpointsPane()]} />;
}

function DebugWelcome() {
  return (
    <div class="view-empty">
      <p>
        <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.debug.start")}>
          {t("Run and Debug")}
        </button>
      </p>
      <p>
        {tParts(
          "To customize Run and Debug, {0}.",
          <a href="#" onClick={(e) => (e.preventDefault(), void executeCommand("workbench.action.debug.configure"))}>
            {t("create a launch.json file")}
          </a>,
        )}
      </p>
      <Welcomes view="debug" />
    </div>
  );
}

// ---- Variables and their children ----

/** VS Code colours a value by what it looks like. */
function valueClass(value: string): string {
  if (/^(['"`]).*\1$/s.test(value) || /^[uUbBrRfF]?'/.test(value)) return "debug-value-string";
  if (/^-?(0x[\da-f]+|\d+(\.\d+)?(e[+-]?\d+)?)[a-z]*$/i.test(value)) return "debug-value-number";
  if (/^(true|false|True|False)$/.test(value)) return "debug-value-boolean";
  if (/^(null|undefined|nil|None|NULL|nullptr)$/.test(value)) return "debug-value-null";
  return "";
}

const CHUNK = 100;

interface TreeItem {
  key: string;
  name: string;
  value?: string;
  type?: string;
  reference: number;
  variable?: Variable;
  /** The container of `variable`, for Set Value. */
  parentReference?: number;
  /** A range of indexed children. */
  chunk?: { start: number; count: number };
  indexed?: number;
  error?: boolean;
  bold?: boolean;
  /** It is a watched expression, not something inside one. */
  watch?: WatchRow;
}

async function loadChildren(session: DebugSession, item: TreeItem): Promise<TreeItem[]> {
  const reference = item.reference;
  const indexed = item.indexed ?? 0;
  if (!item.chunk && indexed > CHUNK) {
    const chunks: TreeItem[] = [];
    for (let start = 0; start < indexed; start += CHUNK) {
      const count = Math.min(CHUNK, indexed - start);
      chunks.push({ key: `${item.key}/[${start}]`, name: `[${start}..${start + count - 1}]`, reference, chunk: { start, count } });
    }
    // Named children come with the chunks.
    const named = await session.variables(reference).catch(() => [] as Variable[]);
    return [...named.filter((v) => !/^\d+$/.test(v.name)).map((v) => fromVariable(item.key, v, reference)), ...chunks];
  }
  const variables = item.chunk ? await session.variables(reference, item.chunk.start, item.chunk.count) : await session.variables(reference);
  return variables.map((v) => fromVariable(item.key, v, reference));
}

function fromVariable(parent: string, v: Variable, parentReference: number): TreeItem {
  return { key: `${parent}/${v.name}`, name: v.name, value: v.value, type: v.type, reference: v.variablesReference, variable: v, parentReference, indexed: v.indexedVariables };
}

export function VariableTree({ session, item, depth, onContext }: { session: DebugSession; item: TreeItem; depth: number; onContext?: (item: TreeItem, e: MouseEvent) => void }) {
  const expandable = item.reference > 0;
  const expanded = expandable && expandedPaths.value.has(item.key);
  const version = inspectionVersion.value;
  const [children, setChildren] = useState<{ version: number; items: TreeItem[] } | undefined>(undefined);
  useEffect(() => {
    if (!expanded || (children && children.version === version)) return;
    let live = true;
    void loadChildren(session, item)
      .catch(() => [] as TreeItem[])
      .then((items) => live && setChildren({ version, items }));
    return () => {
      live = false;
    };
  }, [expanded, version, item.reference, item.chunk?.start]);
  return (
    <>
      <div
        ref={item.variable ? variableRows.row({ session, key: item.key, variable: item.variable, parentReference: item.parentReference }) : item.watch && watchRows.row(item.watch)}
        class="debug-row"
        role="treeitem"
        tabIndex={0}
        aria-level={depth + 1}
        aria-expanded={expandable ? expanded : undefined}
        aria-label={[item.name, item.error ? t("Error: {0}", item.value ?? "") : item.value].filter(Boolean).join(": ")}
        style={{ paddingLeft: `${depth * 12 + 4}px` }}
        title={item.type ? `${item.name}: ${item.type}` : item.value}
        onClick={() => expandable && toggleExpanded(item.key)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && !expanded) || (e.key === "ArrowLeft" && expanded)) {
            e.preventDefault();
            if (expandable) toggleExpanded(item.key);
          }
        }}
        onContextMenu={(e) => {
          if (!onContext) return;
          e.preventDefault();
          onContext(item, e);
        }}
      >
        <span class="debug-twistie">{expandable && <Codicon name={expanded ? "chevron-down" : "chevron-right"} />}</span>
        <span class={item.bold ? "debug-scope" : item.error ? "debug-name debug-error" : "debug-name"}>{item.name}</span>
        {item.value !== undefined && (
          <>
            {item.name && <span class="debug-separator">: </span>}
            <span class={`debug-value ${item.error ? "debug-error" : valueClass(item.value)}`}>{item.value}</span>
          </>
        )}
      </div>
      {expanded && children?.items.map((child) => <VariableTree key={child.key} session={session} item={child} depth={depth + 1} onContext={onContext} />)}
    </>
  );
}

function variableMenu(session: DebugSession, item: TreeItem): ContextMenuItem[] {
  const variable = item.variable;
  if (!variable) return [];
  const args: [VariableRow] = [{ session, key: item.key, variable, parentReference: item.parentReference }];
  const items: ContextMenuItem[] = [];
  if (canSet(args[0])) items.push({ label: t("Set Value"), command: "debug.setVariable", args });
  items.push({ label: t("Copy Value"), command: "workbench.debug.viewlet.action.copyValue", args });
  if (variable.evaluateName) items.push({ label: t("Copy as Expression"), command: "debug.copyEvaluatePath", args }, "-", { label: t("Add to Watch"), command: "debug.addToWatchExpressions", args });
  return contextMenu("debug/variables/context", items, {
    context: { debugType: session.configuration.type, debugProtocolVariableMenuContext: variable.__vscodeVariableMenuContext, variableEvaluateNamePresent: !!variable.evaluateName },
    args: [{ sessionId: session.id, container: { variablesReference: item.parentReference, name: "" }, variable }],
  });
}

function VariablesView() {
  const session = focusedSession.value;
  const frame = focusedFrame.value;
  const version = inspectionVersion.value;
  const [scopes, setScopes] = useState<{ frame: StackFrame; version: number; scopes: Scope[] } | undefined>(undefined);
  useEffect(() => {
    if (!session || !frame || debugState.peek() !== "stopped") {
      setScopes(undefined);
      return;
    }
    let live = true;
    void session
      .scopes(frame.id)
      .catch(() => [] as Scope[])
      .then((list) => {
        if (!live) return;
        // The first cheap scope opens by itself, as in VS Code.
        const first = list.find((s) => !s.expensive);
        if (first && !expandedPaths.peek().has(`variables/${first.name}`) && !scopes) toggleExpanded(`variables/${first.name}`);
        setScopes({ frame, version, scopes: list });
      });
    return () => {
      live = false;
    };
  }, [session, frame, version]);
  if (!session || !scopes || debugState.value !== "stopped") return null;
  return (
    <div class="debug-tree" role="tree" aria-label={t("Variables")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".debug-row")}>
      {scopes.scopes.map((scope) => (
        <VariableTree
          key={scope.name}
          session={session}
          item={{ key: `variables/${scope.name}`, name: scope.name, reference: scope.variablesReference, bold: true }}
          depth={0}
          onContext={(item) => void showContextMenu(variableMenu(session, item))}
        />
      ))}
    </div>
  );
}

// ---- Watch ----

function WatchInput({ watch }: { watch?: WatchExpression }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const done = (accept: boolean, byKey = false) => {
    const value = input.current?.value ?? "";
    const tree = input.current?.closest(".debug-tree");
    const at = [...(tree?.querySelectorAll(".debug-row") ?? [])].indexOf(input.current!.closest(".debug-row")!);
    editingWatch.value = undefined;
    // The keys go on from the row that was written, or from the one before if there is none.
    if (byKey)
      requestAnimationFrame(() => {
        const rows = tree?.querySelectorAll<HTMLElement>(".debug-row") ?? [];
        (rows[at] ?? rows[rows.length - 1])?.focus();
      });
    if (!accept) return;
    if (watch) editWatch(watch, value);
    else addWatch(value);
  };
  return (
    <div class="debug-row editing" role="treeitem" aria-level={1} style={{ paddingLeft: "20px" }}>
      <input
        ref={input}
        class="debug-inline-input"
        aria-label={t("Type watch expression")}
        placeholder={t("Expression to watch")}
        value={watch?.expression ?? ""}
        onKeyDown={(e) => {
          if (e.key === "Enter") done(true, true);
          else if (e.key === "Escape") done(false, true);
          e.stopPropagation();
        }}
        onBlur={() => editingWatch.peek() !== undefined && done(true)}
      />
    </div>
  );
}

interface WatchValue {
  value: string;
  reference: number;
  error?: boolean;
}

function WatchView() {
  const session = focusedSession.value;
  const frame = focusedFrame.value;
  const version = inspectionVersion.value;
  const watches = watchExpressions.value;
  const editing = editingWatch.value;
  const [values, setValues] = useState<Map<number, WatchValue>>(new Map());
  useEffect(() => {
    let live = true;
    if (!session || session.ended.peek()) {
      setValues(new Map());
      return;
    }
    void Promise.all(
      watches.map(async (w): Promise<[number, WatchValue]> => {
        try {
          const result = await session.evaluate(w.expression, frame?.id, "watch");
          return [w.id, { value: result.result, reference: result.variablesReference }];
        } catch (error) {
          return [w.id, { value: error instanceof Error ? error.message : String(error), reference: 0, error: true }];
        }
      }),
    ).then((entries) => live && setValues(new Map(entries)));
    return () => {
      live = false;
    };
  }, [session, frame, version, watches]);
  return (
    <div class="debug-tree" role="tree" aria-label={t("Watch")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".debug-row")}>
      {watches.map((w) => {
        if (editing === w.id) return <WatchInput key={w.id} watch={w} />;
        const value = values.get(w.id);
        const item: TreeItem = { key: `watch/${w.id}`, name: w.expression, value: value?.value ?? t("not available"), reference: value?.reference ?? 0, error: value?.error, watch: { watch: w, value: value?.value } };
        const args = [item.watch];
        const menu: ContextMenuItem[] = [
          { label: t("Edit Expression"), command: "debug.renameWatchExpression", args },
          { label: t("Copy Value"), command: "workbench.debug.viewlet.action.copyValue", args },
          { label: t("Copy Expression"), command: "debug.copyWatchExpression", args },
          "-",
          { label: t("Remove Expression"), command: "debug.removeWatchExpression", args },
          { label: t("Remove All Expressions"), command: "workbench.debug.viewlet.action.removeAllWatchExpressions" },
        ];
        const showMenu = () => void showContextMenu(contextMenu("debug/watch/context", menu, { context: { debugType: session?.configuration.type, watchItemType: "expression", viewItem: "expression" }, args: [{ name: w.expression, evaluateName: w.expression }] }));
        return (
          <div key={w.id} onDblClick={() => (editingWatch.value = w.id)}>
            {session && !session.ended.value ? (
              <VariableTree session={session} item={item} depth={0} onContext={(at) => (at.variable ? void showContextMenu(variableMenu(session, at)) : showMenu())} />
            ) : (
              <div ref={watchRows.row(item.watch!)} class="debug-row" role="treeitem" aria-level={1} tabIndex={0} style={{ paddingLeft: "4px" }} onContextMenu={(e) => (e.preventDefault(), showMenu())}>
                <span class="debug-twistie" />
                <span class="debug-name">{w.expression}</span>
                <span class="debug-separator">: </span>
                <span class="debug-value debug-value-null">{t("not available")}</span>
              </div>
            )}
          </div>
        );
      })}
      {editing === "new" && <WatchInput />}
    </div>
  );
}

// ---- Call stack ----

const CALL_STACK_MENU = "debug/callstack/context";
/** What menus of extensions are told of a row. */
function callStackItem(type: "session" | "thread" | "stackFrame", session: DebugSession, thread?: ThreadModel, frame?: StackFrame) {
  return {
    context: { debugType: session.configuration.type, callStackItemType: type, callStackItemStopped: thread ? !!thread.stopped.peek() : session.state.peek() === "stopped", callStackSessionIsAttach: session.isAttach },
    args: [
      {
        sessionId: session.id,
        threadId: thread && `thread:${session.id}:${thread.id}`,
        frameId: frame && `frame:${session.id}:${frame.id}`,
        name: frame?.name ?? thread?.name ?? session.name,
      },
    ],
  };
}

function threadMenu(session: DebugSession, thread: ThreadModel): ContextMenuItem[] {
  const args: [CallStackRow] = [{ session, thread }];
  const own: ContextMenuItem[] = thread.stopped.peek()
    ? [
        { label: t("Continue"), command: "workbench.action.debug.continue", args },
        { label: t("Step Over"), command: "workbench.action.debug.stepOver", args },
        { label: t("Step Into"), command: "workbench.action.debug.stepInto", args },
        { label: t("Step Out"), command: "workbench.action.debug.stepOut", args },
        "-",
        { label: t("Copy Call Stack"), command: "debug.copyStackTrace", args },
      ]
    : [{ label: t("Pause"), command: "workbench.action.debug.pause", args }];
  return contextMenu(CALL_STACK_MENU, own, callStackItem("thread", session, thread));
}
function sessionMenu(session: DebugSession): ContextMenuItem[] {
  const own: ContextMenuItem[] = [
    { label: t("Restart"), command: "workbench.action.debug.restart", args: [{ session }] },
    session.isAttach ? { label: t("Disconnect"), command: "workbench.action.debug.disconnect", args: [{ session }] } : { label: t("Stop"), command: "workbench.action.debug.stop", args: [{ session }] },
  ];
  return contextMenu(CALL_STACK_MENU, own, callStackItem("session", session));
}

function FrameRow({ session, thread, frame, depth }: { session: DebugSession; thread: ThreadModel; frame: StackFrame; depth: number }) {
  // By id within the session: a frame fetched again is a new object.
  const focused = focusedFrame.value?.id === frame.id && focusedSession.value === session;
  const source = frame.source;
  const subtle = frame.presentationHint === "subtle" || source?.presentationHint === "deemphasize";
  if (frame.presentationHint === "label") {
    return (
      <div class="debug-row debug-frame-label" role="none" style={{ paddingLeft: `${depth * 12 + 20}px` }}>
        {frame.name}
      </div>
    );
  }
  const hasSource = !!sourceUri(session, source);
  const open = (preserveFocus: boolean) => {
    focus(session, thread, frame);
    void openFrame(session, frame, preserveFocus);
  };
  return (
    <div
      ref={callStackRows.row({ session, thread, frame })}
      class={`debug-row debug-frame${focused ? " focused" : ""}${subtle || !hasSource ? " subtle" : ""}`}
      role="treeitem"
      tabIndex={0}
      aria-level={depth + 1}
      aria-selected={focused}
      aria-label={[frame.name, placeOfFrame(frame), thread.frames.value[0] === frame && t("where it is paused"), !hasSource && t("without source")].filter(Boolean).join(", ")}
      style={{ paddingLeft: `${depth * 12 + 4}px` }}
      title={source?.path ? `${frame.name} — ${shown(source.path)}:${frame.line}` : frame.name}
      onClick={() => open(true)}
      onDblClick={() => open(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter") open(false);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        const own: ContextMenuItem[] = [{ label: t("Copy Call Stack"), command: "debug.copyStackTrace", args: [{ session, thread }] }];
        void showContextMenu(contextMenu(CALL_STACK_MENU, own, callStackItem("stackFrame", session, thread, frame)));
      }}
    >
      <span class="debug-twistie">{thread.frames.value[0] === frame && <Codicon name="debug-stackframe" class="debug-frame-arrow" />}</span>
      <span class="debug-frame-name">{frame.name}</span>
      {source && (
        <span class="debug-frame-source">
          {source.name ?? (source.path ? basename(source.path) : "")}
          {frame.line > 0 && <span class="debug-frame-line">{`${frame.line}:${frame.column}`}</span>}
        </span>
      )}
    </div>
  );
}

const isPress = (e: KeyboardEvent) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ");

const expandedThreads = signal<ReadonlySet<string>>(new Set());

function ThreadNode({ thread, depth, showRow }: { thread: ThreadModel; depth: number; showRow: boolean }) {
  const session = thread.session;
  const stopped = thread.stopped.value;
  const frames = thread.frames.value;
  const key = `${session.id}/${thread.id}`;
  const expanded = !showRow || focusedThread.value === thread || expandedThreads.value.has(key);
  useEffect(() => {
    if (expanded && stopped && !frames.length) void session.fetchFrames(thread, 0, 20);
  }, [expanded, stopped, frames.length]);
  const toggle = () => {
    const next = new Set(expandedThreads.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    expandedThreads.value = next;
    if (!next.has(key) && focusedThread.peek() === thread) return;
    if (stopped) focus(session, thread);
  };
  const frameDepth = showRow ? depth + 1 : depth;
  return (
    <>
      {showRow && (
        <div
          ref={callStackRows.row({ session, thread })}
          class={`debug-row debug-thread${focusedThread.value === thread ? " focused" : ""}`}
          role="treeitem"
          tabIndex={0}
          aria-level={depth + 1}
          aria-selected={focusedThread.value === thread}
          aria-expanded={stopped ? expanded : undefined}
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
          onClick={toggle}
          onKeyDown={(e) => {
            if (isPress(e) || (stopped && e.key === (expanded ? "ArrowLeft" : "ArrowRight"))) (e.preventDefault(), toggle());
          }}
          onContextMenu={(e) => (e.preventDefault(), void showContextMenu(threadMenu(session, thread)))}
        >
          <span class="debug-twistie">{stopped && <Codicon name={expanded ? "chevron-down" : "chevron-right"} />}</span>
          <span class="debug-thread-name">{thread.name}</span>
          <span class="debug-state-label">{stopped ? stoppedLabel(stopped.reason, stopped.description) : t("Running")}</span>
        </div>
      )}
      {expanded && stopped && frames.map((frame) => <FrameRow key={frame.id} session={session} thread={thread} frame={frame} depth={frameDepth} />)}
      {expanded && stopped && thread.canLoadMore && (
        <div class="debug-row debug-load-more" role="treeitem" aria-level={frameDepth + 1} tabIndex={0} style={{ paddingLeft: `${frameDepth * 12 + 20}px` }} onClick={() => void session.fetchFrames(thread, frames.length, 20)} onKeyDown={(e) => isPress(e) && (e.preventDefault(), void session.fetchFrames(thread, frames.length, 20))}>
          {t("Load More Stack Frames")}
        </div>
      )}
    </>
  );
}

function SessionNode({ session, depth, showRow }: { session: DebugSession; depth: number; showRow: boolean }) {
  const threads = session.threads.value;
  const state = session.state.value;
  const children = sessions.value.filter((s) => s.parent === session);
  // It is only there to have the other.
  const [only] = children;
  if (only && children.length === 1 && only.options.compact && !threads.length) return <SessionNode session={only} depth={depth} showRow={showRow} />;
  return (
    <>
      {showRow && (
        <div
          ref={callStackRows.row({ session })}
          class={`debug-row debug-session${focusedSession.value === session ? " focused" : ""}`}
          role="treeitem"
          tabIndex={0}
          aria-level={depth + 1}
          aria-selected={focusedSession.value === session}
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
          onClick={() => focus(session)}
          onKeyDown={(e) => isPress(e) && (e.preventDefault(), focus(session))}
          onContextMenu={(e) => (e.preventDefault(), void showContextMenu(sessionMenu(session)))}
        >
          <span class="debug-twistie">
            <Codicon name="chevron-down" />
          </span>
          <span class="debug-thread-name">{session.name}</span>
          <span class="debug-state-label">{state === "stopped" ? t("Paused") : state === "initializing" ? t("Initializing") : t("Running")}</span>
        </div>
      )}
      {threads.map((t) => (
        <ThreadNode key={t.id} thread={t} depth={showRow ? depth + 1 : depth} showRow={threads.length > 1 || showRow} />
      ))}
      {children.map((child) => (
        <SessionNode key={child.id} session={child} depth={showRow ? depth + 1 : depth} showRow />
      ))}
    </>
  );
}

function CallStackView() {
  const roots = sessions.value.filter((s) => !s.parent);
  const many = sessions.value.length > 1;
  return (
    <div class="debug-tree" role="tree" aria-label={t("Call Stack")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".debug-row")}>
      {roots.map((s) => (
        <SessionNode key={s.id} session={s} depth={0} showRow={many} />
      ))}
    </div>
  );
}

// ---- Breakpoints ----

function openBreakpoint(b: SourceBreakpoint, preserveFocus: boolean): void {
  const line = breakpoints.status.peek().get(b.id)?.line ?? b.line;
  void editors.openPlace(placeUri(b.path), { selection: { startLineNumber: line, startColumn: b.column ?? 1, endLineNumber: line, endColumn: b.column ?? 1 }, preview: preserveFocus, preserveFocus });
}

function breakpointMenu(b: SourceBreakpoint | FunctionBreakpoint): ContextMenuItem[] {
  const isSource = "path" in b;
  const isLogpoint = isSource && !!b.logMessage;
  const args = [b];
  const own: ContextMenuItem[] = isSource ? [] : [{ label: t("Edit Function Breakpoint..."), command: "debug.editFunctionBreakpoint", args }];
  return [
    ...own,
    { label: isLogpoint ? t("Edit Logpoint...") : t("Edit Condition..."), command: "debug.editBreakpoint", args },
    { label: isLogpoint ? (b.enabled ? t("Disable Logpoint") : t("Enable Logpoint")) : b.enabled ? t("Disable Breakpoint") : t("Enable Breakpoint"), command: "debug.toggleBreakpoint", args },
    "-",
    { label: isLogpoint ? t("Remove Logpoint") : t("Remove Breakpoint"), command: "debug.removeBreakpoint", args },
    { label: t("Remove All Breakpoints"), command: "workbench.debug.viewlet.action.removeAllBreakpoints" },
    "-",
    { label: t("Enable All Breakpoints"), command: "workbench.debug.viewlet.action.enableAllBreakpoints" },
    { label: t("Disable All Breakpoints"), command: "workbench.debug.viewlet.action.disableAllBreakpoints" },
  ];
}

export async function addFunctionBreakpoint(): Promise<void> {
  sectionState.breakpoints.value = true;
  const name = await quickInput.input({ placeholder: t("Function to break on") });
  if (name?.trim()) breakpoints.addFunction(name.trim());
}

export function addWatchExpression(): void {
  sectionState.watch.value = true;
  editingWatch.value = "new";
}

function Check({ checked, label, onChange }: { checked: boolean; label: string; onChange: (checked: boolean) => void }) {
  return <input type="checkbox" class="debug-check" checked={checked} aria-label={label} onClick={(e) => e.stopPropagation()} onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)} />;
}

/** What its icon says, and what else it has. */
function spokenBreakpoint(b: SourceBreakpoint | FunctionBreakpoint, place: string, status: { verified: boolean; message?: string } | undefined, activated: boolean): string {
  const source = "path" in b ? b : undefined;
  return [
    source?.logMessage ? t("Logpoint {0}", place) : source ? t("Breakpoint {0}", place) : t("Function breakpoint {0}", place),
    !activated ? t("deactivated") : !b.enabled ? t("disabled") : status && !status.verified && (status.message ?? t("unverified")),
    b.condition && t("Condition: {0}", b.condition),
    b.hitCondition && t("Hit Count: {0}", b.hitCondition),
    source?.logMessage && t("Log Message: {0}", source.logMessage),
  ]
    .filter(Boolean)
    .join(", ");
}

const breakpointsPane = (): OwnPane => ({
  id: "workbench.debug.breakPointsView",
  title: t("Breakpoints"),
  expanded: sectionState.breakpoints,
  actions: (
    <>
      <ActionButton icon="add" title={t("Add Function Breakpoint")} command="workbench.debug.viewlet.action.addFunctionBreakpointAction" />
      <ActionButton
        icon="activate-breakpoints"
        title={t("Toggle Activate Breakpoints")}
        label={t("Deactivate All Breakpoints")}
        command="workbench.debug.viewlet.action.toggleBreakpointsActivatedAction"
        checked={!breakpoints.activated.value}
      />
      <ActionButton icon="close-all" title={t("Remove All Breakpoints")} command="workbench.debug.viewlet.action.removeAllBreakpoints" />
    </>
  ),
  body: () => <BreakpointsView />,
});

function BreakpointsView() {
  const source = breakpoints.source.value;
  const functions = breakpoints.functions.value;
  const exceptions = breakpoints.exceptions.value;
  const status = breakpoints.status.value;
  const activated = breakpoints.activated.value;
  const multiRoot = workspaceFolders.value.length > 1;
  return (
      <div class="debug-tree" role="tree" aria-label={t("Breakpoints")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".debug-row")}>
        {exceptions.map((e) => (
          <div key={e.filter} class="debug-row" role="treeitem" aria-checked={e.enabled} aria-label={e.label} tabIndex={0} title={e.description ?? e.label} onClick={() => breakpoints.setException(e.filter, { enabled: !e.enabled })} onKeyDown={(event) => isPress(event) && (event.preventDefault(), breakpoints.setException(e.filter, { enabled: !e.enabled }))}>
            <Check checked={e.enabled} label={e.label} onChange={(checked) => breakpoints.setException(e.filter, { enabled: checked })} />
            <span class="debug-bp-name">{e.label}</span>
          </div>
        ))}
        {functions.map((b) => (
          <div key={b.id} ref={breakpointRows.row(b)} class={`debug-row${activated ? "" : " deactivated"}`} role="treeitem" aria-checked={b.enabled} aria-label={spokenBreakpoint(b, b.name, status.get(b.id), activated)} tabIndex={0} title={b.condition ? t("Condition: {0}", b.condition) : b.name} onDblClick={() => void renameFunction(b)} onContextMenu={(e) => (e.preventDefault(), void showContextMenu(breakpointMenu(b)))}>
            <Check checked={b.enabled} label={b.name} onChange={(checked) => breakpoints.setEnabled([b], checked)} />
            <Codicon name={breakpointIcon(b, status.get(b.id), activated, true)} class={`debug-bp-icon ${iconTone(breakpointIcon(b, status.get(b.id), activated, true))}`} />
            <span class="debug-bp-name">{b.name}</span>
          </div>
        ))}
        {source.map((b) => {
          const s = status.get(b.id);
          const icon = breakpointIcon(b, s, activated);
          const { name, folder } = describePlace(b.path);
          const dir = relativeLabel(folder);
          return (
            <div
              key={b.id}
              ref={breakpointRows.row(b)}
              class={`debug-row${activated ? "" : " deactivated"}`}
              role="treeitem"
              aria-checked={b.enabled}
              aria-label={spokenBreakpoint(b, [name, dir, t("line {0}", s?.line ?? b.line)].filter(Boolean).join(", "), s, activated)}
              tabIndex={0}
              title={[isCell(b.path) ? name : shown(b.path), b.condition && t("Condition: {0}", b.condition), b.hitCondition && t("Hit Count: {0}", b.hitCondition), b.logMessage && t("Log Message: {0}", b.logMessage), s && !s.verified && (s.message ?? t("Unverified Breakpoint"))].filter(Boolean).join("\n")}
              onClick={() => openBreakpoint(b, true)}
              onDblClick={() => openBreakpoint(b, false)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter") openBreakpoint(b, false);
              }}
              onContextMenu={(e) => (e.preventDefault(), void showContextMenu(breakpointMenu(b)))}
            >
              <Check checked={b.enabled} label={`${name} ${b.line}`} onChange={(checked) => breakpoints.setEnabled([b], checked)} />
              <Codicon name={icon} class={`debug-bp-icon ${iconTone(icon)}`} />
              <span class="debug-bp-name">{name}</span>
              {(dir || multiRoot) && <span class="debug-bp-dir">{dir}</span>}
              <span class="debug-bp-line">{s?.line ?? b.line}</span>
            </div>
          );
        })}
      </div>
  );
}

const iconTone = (icon: string) => (icon.endsWith("disabled") ? "debug-disabled" : icon.endsWith("unverified") ? "debug-unverified" : "debug-breakpoint");
