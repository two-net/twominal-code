// Tests in the editor (SRS EXT-6): a button at each one, which shows how it
// went, and what failed at the end of its line.

import { effect } from "@preact/signals";
import { isMac } from "../../base/os";
import { plural, t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import type { ProfileKind } from "../../extension-host/protocol/tests";
import { settingValue } from "../config/settingValue";
import { configuration } from "../config/configuration";
import { breakpointItems } from "../debug/debugEditor";
import { editors } from "../editor/editors";
import { contextMenu, contextOfEditor } from "../menus";
import { notifications } from "../notifications/notifications";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { plainText } from "../ui/hover";
import { lastOutcome, resultsVersion, stateOf, type TestMessage } from "./results";
import { runTests } from "./runTests";
import { argumentOf, contextOfTest, menuOf, STATE_ICONS } from "./TestingView";
import { allTests, canRun, testsIn, testsVersion, type TestNode } from "./tests";

const GLYPH = "testing-glyph";
const decorated = new Map<monaco.editor.ITextModel, string[]>();

function byLine(uri: monaco.Uri): Map<number, TestNode[]> {
  const lines = new Map<number, TestNode[]>();
  for (const node of testsIn(uri)) {
    const line = node.info.range?.startLineNumber;
    if (line === undefined) continue;
    lines.set(line, [...(lines.get(line) ?? []), node]);
  }
  return lines;
}

/** What a button does to the tests of its line. */
const HINTS: Record<string, (count: number) => string> = {
  run: (count) => plural(count, "Click to run, right-click for more", "Click to run {0} tests, right-click for more"),
  debug: (count) => plural(count, "Click to debug, right-click for more", "Click to debug {0} tests, right-click for more"),
  runWithCoverage: (count) => plural(count, "Click to run with coverage, right-click for more", "Click to run {0} tests with coverage, right-click for more"),
  contextMenu: () => t("Click to see what can be done"),
};

function marks(text: monaco.editor.ITextModel, version: string): monaco.editor.IModelDeltaDecoration[] {
  if (!settingValue("testing.gutterEnabled", true)) return [];
  const action = settingValue<string>("testing.defaultGutterClickAction", "run");
  return [...byLine(text.uri)].flatMap(([line, nodes]): monaco.editor.IModelDeltaDecoration[] => {
    if (line > text.getLineCount() || !nodes.some((node) => canRun(node, "run") || canRun(node, "debug"))) return [];
    const states = nodes.map((node) => stateOf(node, version));
    const state = states.find((one) => one === "errored" || one === "failed") ?? states.find((one) => one === "running" || one === "queued") ?? states.find((one) => one !== undefined);
    const icon = state ? STATE_ICONS[state] : nodes.length > 1 || nodes[0]!.children.size ? "run-all" : "run";
    const [name, modifier] = icon.split("~");
    return [
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `codicon codicon-${name}${modifier ? ` codicon-modifier-${modifier}` : ""} glyph-button ${GLYPH} testing-${state ?? "run"}`,
          glyphMargin: { position: monaco.editor.GlyphMarginLane.Right },
          glyphMarginHoverMessage: { value: (HINTS[action] ?? HINTS.run!)(nodes.length) },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      },
    ];
  });
}

/** What failed, at the place that the messages name. */
function* messagesIn(uri: monaco.Uri): Generator<{ line: number; message: TestMessage }> {
  const address = uri.toString();
  for (const node of allTests()) {
    const { outcome } = lastOutcome(node.key) ?? {};
    if (!outcome || (outcome.state !== "failed" && outcome.state !== "errored")) continue;
    for (const message of outcome.messages) {
      const place = message.place ?? node.info;
      const line = place.range?.startLineNumber;
      if (line !== undefined && place.uri?.toString() === address) yield { line, message };
    }
  }
}

function texts(text: monaco.editor.ITextModel): monaco.editor.IModelDeltaDecoration[] {
  if (!settingValue("testing.showInlineMessages", true)) return [];
  const lines = new Map<number, TestMessage[]>();
  for (const { line, message } of messagesIn(text.uri)) if (line <= text.getLineCount()) lines.set(line, [...(lines.get(line) ?? []), message]);
  return [...lines].map(([line, messages]) => {
    const first = plainText(messages[0]!.text).trim().replace(/\s+/g, " ");
    const end = text.getLineMaxColumn(line);
    return {
      range: new monaco.Range(line, end, line, end),
      options: {
        isWholeLine: true,
        className: "testing-failed-line",
        showIfCollapsed: true,
        after: { content: `  ${first.slice(0, 200)}${first.length > 200 ? "…" : ""}`, inlineClassName: "testing-inline-message" },
        hoverMessage: messages.map(({ text: said }) => (typeof said === "string" ? { value: said } : said)),
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    };
  });
}

function redecorate(version: string): void {
  const open = textFiles.files.peek().flatMap(({ model }) => (model.isDisposed() ? [] : [model]));
  for (const model of decorated.keys()) if (!open.includes(model)) decorated.delete(model);
  for (const model of open) {
    const before = decorated.get(model) ?? [];
    const now = [...marks(model, version), ...texts(model)];
    if (before.length || now.length) decorated.set(model, model.deltaDecorations(before, now));
  }
}

/** The tests of a line, as it is now: the text may have changed since they were found. */
function testsAt(model: monaco.editor.ITextModel, line: number): TestNode[] {
  const marked = (decorated.get(model) ?? []).some((id) => model.getDecorationRange(id)?.startLineNumber === line);
  if (!marked) return [];
  const here = byLine(model.uri).get(line);
  if (here) return here;
  // Those whose mark has moved to this line.
  const before = [...byLine(model.uri)].sort(([a], [b]) => a - b);
  const now = (decorated.get(model) ?? []).flatMap((id) => (model.getDecorationOptions(id)?.glyphMarginClassName?.includes(GLYPH) ? [model.getDecorationRange(id)!.startLineNumber] : []));
  return before[now.indexOf(line)]?.[1] ?? [];
}

function menuAt(editor: monaco.editor.ICodeEditor, model: monaco.editor.ITextModel, line: number, nodes: readonly TestNode[]): ContextMenuItem[] {
  const itemsOf = (node: TestNode) => contextMenu("testing/item/gutter", menuOf(node), { context: contextOfTest(node), args: [argumentOf(node)] });
  const own = nodes.length === 1 ? itemsOf(nodes[0]!) : nodes.map((node): ContextMenuItem => ({ label: node.info.label, items: itemsOf(node) }));
  const breakpoints = breakpointItems(model, line);
  return contextMenu("editor/lineNumber/context", [...own, ...(breakpoints.length ? ["-" as const, ...breakpoints] : [])], { base: contextOfEditor(editor), args: [{ uri: model.uri, lineNumber: line }] });
}

function attach(editor: monaco.editor.ICodeEditor): void {
  const listener = editor.onMouseDown((e) => {
    const model = editor.getModel();
    const line = e.target.position?.lineNumber;
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.element?.classList.contains(GLYPH) || !line || !model) return;
    const nodes = testsAt(model, line);
    if (!nodes.length) return;
    e.event.preventDefault();
    const action = settingValue<string>("testing.defaultGutterClickAction", "run");
    const second = e.event.rightButton || (e.event.ctrlKey && isMac());
    if (second || action === "contextMenu") return void showContextMenu(menuAt(editor, model, line, nodes));
    if (!e.event.leftButton) return;
    const kind: ProfileKind = e.event.altKey || action === "debug" ? "debug" : action === "runWithCoverage" ? "coverage" : "run";
    void runTests(kind, nodes.filter((node) => canRun(node, kind)));
  });
  editor.onDidDispose(() => listener.dispose());
}

/** The same menu without a mouse, for the line of the cursor. */
export function showTestMenu(): void {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  const line = editor?.getPosition()?.lineNumber;
  if (!editor || !model || !line) return;
  const nodes = testsAt(model, line);
  if (nodes.length) void showContextMenu(menuAt(editor, model, line, nodes));
  else notifications.status(t("There is no test on this line."), 5000);
}

export function startTestEditor(): void {
  for (const editor of monaco.editor.getEditors()) attach(editor);
  monaco.editor.onDidCreateEditor(attach);
  effect(() => {
    void textFiles.files.value;
    void configuration.version.value;
    redecorate(`${testsVersion.value}/${resultsVersion.value}`);
  });
}
