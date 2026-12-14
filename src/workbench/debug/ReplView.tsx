// The Debug Console (SRS WB-13): what sessions print, and an input that
// evaluates in the focused frame, with history on Up and Down.

import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { focusedSession, evaluateInRepl, sessions } from "./debugService";
import { VariableTree } from "./DebugView";
import { repl, type ReplItem } from "./repl";

let historyIndex = -1;

export function focusReplInput(): void {
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".repl-input textarea")?.focus());
}

function Item({ item }: { item: ReplItem }) {
  const indent = { paddingLeft: `${item.depth * 12 + 8}px` };
  const className = `repl-item repl-kind-${item.kind}${item.category ? ` repl-${item.category}` : ""}`;
  if (item.variablesReference && item.session && !item.session.ended.value) {
    return (
      <div class={className} style={indent} role="tree" aria-label={item.kind === "result" ? t("Result") : t("Output")}>
        {item.kind === "result" && <Codicon name="chevron-left" class="repl-marker" />}
        <VariableTree session={item.session} item={{ key: `repl/${item.id}`, name: "", value: item.text, reference: item.variablesReference }} depth={0} />
      </div>
    );
  }
  return (
    <div class={className} style={indent}>
      {item.kind === "input" && <Codicon name="chevron-right" class="repl-marker" />}
      {item.kind === "output" && item.category === "stderr" && <Codicon name="error" class="repl-marker repl-error-marker" aria-label={t("Error output")} />}
      {item.kind === "result" && <Codicon name="chevron-left" class="repl-marker" />}
      {item.kind === "error" && <Codicon name="error" class="repl-marker repl-error-marker" aria-label={t("Error")} />}
      <span class="repl-text">{item.text}</span>
    </div>
  );
}

export function ReplView() {
  const items = repl.items.value;
  void configuration.version.value;
  const size = settingValue("debug.console.fontSize", 13);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const active = !!focusedSession.value && sessions.value.length > 0;
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);
  useEffect(() => {
    historyIndex = -1;
  }, []);
  const submit = () => {
    const el = input.current;
    if (!el || !el.value.trim()) return;
    const text = el.value;
    el.value = "";
    el.rows = 1;
    historyIndex = -1;
    stick.current = true;
    void evaluateInRepl(text);
  };
  return (
    <div class="repl" style={{ fontSize: `${size}px`, "--repl-line": `${Math.round(size * 1.45)}px` }} onContextMenu={(e) => (e.preventDefault(), void showContextMenu([
      { label: t("Copy All"), command: "workbench.debug.action.copyAll" },
      "-",
      { label: t("Clear Console"), command: "workbench.debug.panel.action.clearReplAction" },
    ]))}>
      <div
        class="repl-items"
        ref={list}
        // Not a log: programs print more than one can listen to. Answers to what is typed below are announced.
        role="region"
        aria-label={t("Debug Console")}
        tabIndex={0}
        onKeyDown={(e) => moveBetweenRows(e, ".debug-row")}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
        }}
      >
        {items.map((item) => (
          <Item key={item.id} item={item} />
        ))}
      </div>
      <div class="repl-input">
        <Codicon name="chevron-right" class="repl-marker" />
        <textarea
          ref={input}
          rows={1}
          data-autofocus
          aria-label={t("Debug Console input")}
          placeholder={active ? "" : t("Please start a debug session to evaluate expressions")}
          disabled={!active}
          onInput={(e) => {
            const el = e.currentTarget;
            el.rows = Math.min(10, el.value.split("\n").length);
          }}
          onKeyDown={(e) => {
            const el = e.currentTarget;
            const history = repl.history;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            } else if (e.key === "ArrowUp" && !el.value.slice(0, el.selectionStart).includes("\n") && history.length) {
              e.preventDefault();
              historyIndex = historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
              el.value = history[historyIndex]!;
            } else if (e.key === "ArrowDown" && !el.value.slice(el.selectionEnd).includes("\n") && historyIndex >= 0) {
              e.preventDefault();
              historyIndex = historyIndex + 1 < history.length ? historyIndex + 1 : -1;
              el.value = historyIndex < 0 ? "" : history[historyIndex]!;
            }
          }}
        />
      </div>
    </div>
  );
}

export function ReplActions() {
  return (
    <button class="action-button" title={t("Clear Console")} aria-label={t("Clear Console")} onClick={() => repl.clear()}>
      <Codicon name="clear-all" />
    </button>
  );
}
