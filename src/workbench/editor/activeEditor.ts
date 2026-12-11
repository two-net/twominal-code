// The active group's code editor, and events from it, for features that
// follow the cursor (the status bar, editor history).

import { effect, signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import type { monaco } from "../../editor-core/monaco";
import { editors } from "./editors";

/** Bumped when the active editor's cursor, model or options change. */
export const activeEditorTick = signal(0);

const cursorEmitter = new Emitter<{ editor: monaco.editor.ICodeEditor; event: monaco.editor.ICursorPositionChangedEvent }>();
/** The cursor moved in the active editor. */
export const onDidChangeActiveCursor = cursorEmitter.event;

let started = false;

export function trackActiveEditor(): void {
  if (started) return;
  started = true;
  let attached: monaco.editor.ICodeEditor | undefined;
  let listeners: monaco.IDisposable[] = [];
  const attach = (editor: monaco.editor.ICodeEditor | undefined) => {
    if (editor === attached) return;
    for (const l of listeners) l.dispose();
    attached = editor;
    listeners = editor
      ? [
          editor.onDidChangeCursorSelection(() => activeEditorTick.value++),
          editor.onDidChangeCursorPosition((event) => cursorEmitter.fire({ editor, event })),
          editor.onDidChangeModel(() => activeEditorTick.value++),
          editor.onDidChangeModelOptions(() => activeEditorTick.value++),
          editor.onDidChangeModelLanguage(() => activeEditorTick.value++),
          editor.onDidChangeModelContent((e) => {
            if (e.eol) activeEditorTick.value++;
          }),
          editor.onDidDispose(() => attach(undefined)),
        ]
      : [];
    activeEditorTick.value++;
  };
  effect(() => {
    void editors.activeEntry.value;
    void editors.activeGroup.value.viewVersion.value;
    // The group's view sets its editor's model in its own effect: look after it.
    queueMicrotask(() => attach(editors.activeCodeEditor()));
  });
}
