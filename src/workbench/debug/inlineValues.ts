// Values beside the lines that use them, while a program is stopped
// (`debug.inlineValues`, SRS WB-13, EXT-6). Extensions say where which values
// go. Where none does, "on" shows the variables that the lines name.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { inlineValues, type InlineValue } from "../../editor-core/languageFeatures";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { debugState, focusedFrame, focusedSession, inspectionVersion } from "./debugService";
import type { DebugSession } from "./debugSession";
import { lineText, namedIn } from "./expressions";
import type { StackFrame, Variable } from "./protocol";
import { sourceUri } from "./sources";

/** How long a wait after scrolling, in ms. */
const PAUSE = 200;

/** The variables of a frame that cost little to get, the innermost first. */
async function variablesOf(session: DebugSession, frame: StackFrame): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const scope of await session.scopes(frame.id)) {
    if (scope.expensive) continue;
    const variables = await session.variables(scope.variablesReference).catch((): Variable[] => []);
    for (const { name, value } of variables) if (!found.has(name)) found.set(name, value);
  }
  return found;
}

async function valuesIn(model: monaco.editor.ITextModel, range: monaco.Range, session: DebugSession, frame: StackFrame, always: boolean, token: monaco.CancellationToken): Promise<Map<number, string>> {
  const stopped = new monaco.Range(frame.line, frame.column || 1, frame.endLine ?? frame.line, frame.endColumn ?? (frame.column || 1));
  const providers = inlineValues.ordered(model);
  if (!providers.length && !always) return new Map();
  let variables: Promise<Map<string, string>> | undefined;
  const known = () => (variables ??= variablesOf(session, frame).catch(() => new Map<string, string>()));

  let wanted: InlineValue[];
  if (providers.length) {
    const given = await Promise.all(providers.map((provider) => provider.provideValues(model, range, { frameId: frame.id, stopped }, token).catch(() => undefined)));
    wanted = given.flatMap((values) => values ?? []);
  } else {
    // What comes after the line has no value yet.
    const names = await known();
    const last = Math.min(range.endLineNumber, frame.line);
    wanted = [];
    for (let line = range.startLineNumber; line <= last; line++) wanted.push(...namedIn(model.getLineContent(line), line, names));
  }
  const lines = new Map<number, { column: number; name?: string; text: string }[]>();
  await Promise.all(
    wanted.map(async (value) => {
      const { startLineNumber: line, startColumn: column } = value.range;
      let shown: { name?: string; text: string } | undefined;
      if (value.kind === "text") shown = { text: value.text };
      else {
        const name = (value.kind === "variable" ? value.name : value.expression) ?? model.getValueInRange(value.range);
        if (value.kind === "variable") {
          const all = await known();
          const key = value.caseSensitive ? name : [...all.keys()].find((one) => one.toLowerCase() === name.toLowerCase());
          const text = key === undefined ? undefined : all.get(key);
          if (text !== undefined) shown = { name, text };
        } else {
          const result = await session.evaluate(name, frame.id, "watch").catch(() => undefined);
          if (result) shown = { name, text: result.result };
        }
      }
      if (shown) lines.set(line, [...(lines.get(line) ?? []), { column, ...shown }]);
    }),
  );
  return new Map([...lines].map(([line, values]) => [line, lineText(values.sort((a, b) => a.column - b.column))]));
}

function attach(editor: monaco.editor.ICodeEditor): void {
  const shown = editor.createDecorationsCollection();
  let running: monaco.CancellationTokenSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    running?.cancel();
    running = undefined;
  };

  async function update(): Promise<void> {
    stop();
    const model = editor.getModel();
    const session = focusedSession.peek();
    const frame = focusedFrame.peek();
    const mode = settingValue<string | boolean>("debug.inlineValues", "auto");
    const here = model && session && frame && debugState.peek() === "stopped" && mode !== "off" && mode !== false && sourceUri(session, frame.source)?.toString() === model.uri.toString();
    const [first, ...others] = here ? editor.getVisibleRanges() : [];
    if (!here || !first) return shown.clear();
    const own = (running = new monaco.CancellationTokenSource());
    const range = others.reduce((all, one) => all.plusRange(one), first);
    const lines = await valuesIn(model, range, session, frame, mode === "on" || mode === true, own.token).catch(() => new Map<number, string>());
    if (running !== own || model.isDisposed() || editor.getModel() !== model) return;
    shown.set(
      [...lines].map(([line, text]) => {
        const column = model.getLineMaxColumn(line);
        return { range: new monaco.Range(line, column, line, column), options: { description: t("inline values"), showIfCollapsed: true, after: { content: text, inlineClassName: "debug-inline-value", inlineClassNameAffectsLetterSpacing: true } } };
      }),
    );
  }
  const soon = () => {
    if (debugState.peek() !== "stopped") return;
    clearTimeout(timer);
    timer = setTimeout(() => void update(), PAUSE);
  };
  const listening = [editor.onDidChangeModel(() => void update()), editor.onDidScrollChange(soon), inlineValues.onDidChange(soon)];
  const follow = effect(() => {
    void focusedFrame.value;
    void inspectionVersion.value;
    void debugState.value;
    void configuration.version.value;
    void update();
  });
  editor.onDidDispose(() => {
    stop();
    follow();
    listening.forEach((one) => one.dispose());
  });
}

export function startInlineValues(): void {
  for (const editor of monaco.editor.getEditors()) attach(editor);
  monaco.editor.onDidCreateEditor(attach);
}
