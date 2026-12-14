// The Test Results panel (SRS EXT-6): the runs with their tests and
// messages on the right, and what the chosen one says on the left.

import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { editorOptions, monaco } from "../../editor-core/monaco";
import type { TestKey } from "../../extension-host/protocol/tests";
import { executeCommand } from "../commands";
import { editors } from "../editor/editors";
import { contextMenu, type MenuContext } from "../menus";
import { activeTheme } from "../themes/themeService";
import { terminalTheme } from "../terminal/terminalTheme";
import { ansiParts, type AnsiStyle } from "../ui/ansi";
import { showContextMenu } from "../ui/contextMenu";
import { HoverText, plainText } from "../ui/hover";
import { Codicon } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { Tree, type TreeRow } from "../ui/Tree";
import { TreeModel, type TreeNode } from "../ui/treeModel";
import { isOutdated, results, resultsVersion, type Outcome, type TestMessage, type TestResult } from "./results";
import { durationText, menuOf, StateIcon, stateText } from "./TestingView";
import { findTest } from "./tests";

type Item = { id: string; result: TestResult; outcome?: Outcome; message?: TestMessage; index?: number };

const idOf = (result: TestResult, key?: TestKey, message?: number) => [result.number, ...(key === undefined ? [] : [key]), ...(message === undefined ? [] : [`#${message}`])].join("\0");
const failed = ({ state }: Outcome) => state === "failed" || state === "errored";
const firstLine = (text: string) => text.trim().split("\n")[0]!.slice(0, 200);

/** What is looked at on the left: the item's id. */
const chosen = signal<Item | undefined>(undefined);

const model = new TreeModel<Item>(
  {
    children: async (parent) => {
      if (!parent) return results.peek().map((result) => ({ id: idOf(result), result }));
      const { result, outcome } = parent;
      if (outcome) return outcome.messages.map((message, index) => ({ id: idOf(result, outcome.key, index), result, outcome, message, index }));
      // What failed is what one looks for.
      return [...result.tests.values()].sort((a, b) => Number(failed(b)) - Number(failed(a))).map((one) => ({ id: idOf(result, one.key), result, outcome: one }));
    },
    idOf: ({ id }) => id,
    stateOf: ({ result, outcome, message }) => (message ? "leaf" : outcome ? (outcome.messages.length ? "folded" : "leaf") : result === results.peek()[0] ? "open" : "folded"),
  },
  { onSelection: ([node]) => node && (chosen.value = node.value) },
);

/** Shows how a test went, or what a run printed. */
export async function showResult(result: TestResult, key?: TestKey, message?: number): Promise<void> {
  const outcome = key === undefined ? undefined : result.tests.get(key);
  chosen.value = { id: idOf(result, key, message), result, outcome, message: outcome?.messages[message ?? -1], index: message };
  await model.refresh();
  const path = [idOf(result), ...(key === undefined ? [] : [idOf(result, key)]), ...(message === undefined ? [] : [idOf(result, key, message)])];
  model.focus(await model.find(path));
}

/** The failures of the newest result that has some, in order. */
export function failures(): { result: TestResult; outcome: Outcome; index: number }[] {
  const result = results.peek().find(({ tests }) => [...tests.values()].some(failed));
  return result ? [...result.tests.values()].filter(failed).flatMap((outcome) => outcome.messages.map((_, index) => ({ result, outcome, index }))) : [];
}

export async function goToFailure(step: 1 | -1): Promise<void> {
  const all = failures();
  if (!all.length) return;
  const now = chosen.peek();
  const at = all.findIndex(({ result, outcome, index }) => now?.result === result && now.outcome?.key === outcome.key && (now.index ?? 0) === index);
  const next = all[at < 0 ? (step === 1 ? 0 : all.length - 1) : (at + step + all.length) % all.length]!;
  await showResult(next.result, next.outcome.key, next.index);
  const place = next.outcome.messages[next.index]!.place ?? findTest(next.outcome.key)?.info;
  if (place?.uri) await editors.openPlace(place.uri, { preserveFocus: true, selection: place.range });
}

function rowOf({ value: { result, outcome, message } }: TreeNode<Item>): TreeRow {
  void resultsVersion.value;
  if (message) {
    const text = firstLine(plainText(message.text));
    return { label: text, text, icon: <Codicon name="comment" /> };
  }
  if (outcome) {
    const { label, state, duration } = outcome;
    return { label, text: label, state: stateText(state, isOutdated(outcome.key)), icon: <StateIcon state={state} faded={isOutdated(outcome.key)} />, description: duration === undefined ? undefined : durationText(duration) };
  }
  const { passed, failed: bad } = result.counts();
  return {
    label: result.name,
    text: result.name,
    state: !result.ended ? t("is running") : bad ? t("{0} failed", bad) : t("passed"),
    icon: <StateIcon state={!result.ended ? "running" : bad ? "failed" : passed ? "passed" : undefined} />,
    description: `${passed}/${passed + bad}, ${result.startedAt.toLocaleTimeString()}`,
  };
}

// ---- What one says ----

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;

function Output({ text }: { text: string }) {
  const element = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const colors = terminalTheme(activeTheme.value);
  const colorOf = (color: AnsiStyle["color"]) => (typeof color === "number" ? colors[ANSI_NAMES[color]!] : color);
  useLayoutEffect(() => {
    if (stick.current && element.current) element.current.scrollTop = element.current.scrollHeight;
  }, [text]);
  return (
    <pre ref={element} class="testing-output" tabIndex={0} aria-label={t("Output of the tests")} onScroll={({ currentTarget: pre }) => (stick.current = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4)}>
      {ansiParts(text).map(({ text: part, style }, i) => {
        const { color, background, bold, dim, italic, underline } = style;
        if (!Object.values(style).some((one) => one !== undefined)) return part;
        return (
          <span key={i} style={{ color: colorOf(color), background: colorOf(background), fontWeight: bold ? "bold" : undefined, opacity: dim ? 0.7 : undefined, fontStyle: italic ? "italic" : undefined, textDecoration: underline ? "underline" : undefined }}>
            {part}
          </span>
        );
      })}
    </pre>
  );
}

function Difference({ expected, actual }: { expected: string; actual: string }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Beside each other also in a narrow panel: the titles above say which is which.
    const original = monaco.editor.createModel(expected, "plaintext");
    const modified = monaco.editor.createModel(actual, "plaintext");
    const editor = monaco.editor.createDiffEditor(element.current!, { ...editorOptions(undefined), renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false, enableSplitViewResizing: false, renderOverviewRuler: false, automaticLayout: true, readOnly: true, originalEditable: false, lineNumbers: "off", minimap: { enabled: false }, scrollBeyondLastLine: false, glyphMargin: false, folding: false, originalAriaLabel: t("Expected"), modifiedAriaLabel: t("Actual") });
    editor.setModel({ original, modified });
    return () => {
      editor.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [expected, actual]);
  return <div ref={element} class="testing-diff" />;
}

function Message({ message }: { message: TestMessage }) {
  const { text, expected, actual, stack, context } = message;
  const differs = expected !== undefined && actual !== undefined;
  const around: MenuContext = { testMessage: context ?? "" };
  return (
    <div class={`testing-message${differs ? " differs" : ""}`} role="group" aria-label={t("What went wrong")} tabIndex={0}>
      <div class="testing-message-text">
        <HoverText text={text} />
        <MenuActions menu="testing/message/content" shown="navigation" hideMore context={around} args={[message.argument]} />
      </div>
      {!!stack?.length && (
        <ol class="testing-stack" aria-label={t("Where it happened")}>
          {stack.map(({ label, uri, line, column }, i) => (
            <li key={i}>
              {uri ? (
                <button type="button" class="link-button" onClick={() => void editors.openPlace(uri, { selection: line === undefined ? undefined : new monaco.Range(line, column ?? 1, line, column ?? 1) })}>
                  {label} {line !== undefined && `(${uri.path.split("/").at(-1)}:${line})`}
                </button>
              ) : (
                label
              )}
            </li>
          ))}
        </ol>
      )}
      {differs && (
        <>
          <div class="testing-diff-titles" aria-hidden="true">
            <span>{t("Expected")}</span>
            <span>{t("Actual")}</span>
          </div>
          <Difference expected={expected} actual={actual} />
        </>
      )}
    </div>
  );
}

function Detail() {
  void resultsVersion.value;
  const now = chosen.value;
  const result = now && results.value.includes(now.result) ? now.result : results.value[0];
  if (!result) return <div class="view-empty">{t("No tests have been run yet.")}</div>;
  const outcome = now?.result === result && now.outcome ? result.tests.get(now.outcome.key) : undefined;
  const message = outcome?.messages[now?.index ?? 0];
  // Of one test first what it says is wrong, then what it printed.
  if (message) return <Message message={message} />;
  const own = outcome && result.textOf(outcome.key);
  const text = own || result.textOf();
  if (!text) return <div class="view-empty">{result.ended ? t("The tests printed nothing.") : t("The tests are running...")}</div>;
  return <Output text={text} />;
}

export function TestResults() {
  const known = resultsVersion.value;
  const all = results.value;
  useEffect(() => void model.refresh(), [known, all]);
  return (
    <div class="testing-results">
      <div class="testing-detail">
        <Detail />
      </div>
      {all.length > 0 && (
        <div class="testing-runs">
          <Tree
            model={model}
            label={t("Test Runs")}
            row={rowOf}
            onOpen={({ value: { message, outcome } }) => {
              const { uri, range } = message?.place ?? (outcome ? (findTest(outcome.key)?.info ?? {}) : {});
              if (message && uri) void editors.openPlace(uri, { preserveFocus: true, selection: range });
            }}
            foldsOnClick={({ value }) => !value.outcome}
            onMenu={(node) => {
              const { outcome, message } = node?.value ?? {};
              const test = outcome && findTest(outcome.key);
              const own = test ? menuOf(test) : [];
              if (message) return void showContextMenu(contextMenu("testing/message/context", own, { context: { testMessage: message.context ?? "", testResultOutdated: isOutdated(outcome!.key) }, args: [message.argument], without: "inline" }));
              if (own.length) void showContextMenu(own);
            }}
          />
        </div>
      )}
    </div>
  );
}

export function TestResultsActions() {
  const running = results.value.some(({ ended }) => !ended) && resultsVersion.value >= 0;
  const button = (icon: string, title: string, command: string) => (
    <button type="button" class="action-button" title={title} aria-label={title} onClick={() => void executeCommand(command)}>
      <Codicon name={icon} />
    </button>
  );
  return (
    <>
      {button("arrow-up", t("Go to Previous Test Failure"), "testing.goToPreviousMessage")}
      {button("arrow-down", t("Go to Next Test Failure"), "testing.goToNextMessage")}
      {running ? button("debug-stop", t("Cancel Test Run"), "testing.cancelRun") : button("debug-rerun", t("Repeat the Last Run"), "testing.reRunLastRun")}
      {button("clear-all", t("Clear All Results"), "testing.clearTestResults")}
    </>
  );
}
