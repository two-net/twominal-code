// A real Monaco editor with Vim mode, for tests in a DOM without layout.

import { monaco } from "../monaco";
import { setEditorSettings } from "../settings";
import { VimAdapter } from "./adapter";
import { enterVim, keyOf, pressKey } from "./keys";

setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });

export interface TestOptions {
  value: string;
  mode?: string;
  indentUnit?: number;
  tabSize?: number;
  indentWithTabs?: boolean;
  lineWrapping?: boolean;
  lineNumbers?: boolean;
}

/** Text with strings and comments, as the tests expect without asking for it. */
monaco.languages.register({ id: "code" });
monaco.languages.setLanguageConfiguration("code", { comments: { lineComment: "//", blockComment: ["/*", "*/"] }, brackets: [["{", "}"], ["(", ")"], ["[", "]"]] });
monaco.languages.setMonarchTokensProvider("code", {
  tokenizer: { root: [[/"[^"]*"?/, "string"], [/\/\/.*/, "comment"], [/\/\*.*?\*\//, "comment"]] },
});

/** What the tests call on the editor beyond what the engine does. */
export class TestEditor extends VimAdapter {
  setSize(width: number | null, height: number | null): void {
    this.editor.layout({ width: width ?? 800, height: height ?? 400 });
  }
  refresh(): void {}
  getMode() {
    const name = this.getOption("mode");
    return { name: name === "plaintext" ? "null" : name };
  }
  /** Hides the lines after the one that a `{` ends. */
  foldCode({ line }: { line: number }): void {
    const open = { line, ch: this.getLine(line).lastIndexOf("{") };
    const end = open.ch < 0 ? undefined : this.findMatchingBracket(open).to;
    if (!end) return;
    const editor = this.editor as unknown as { setHiddenAreas(areas: unknown[]): void };
    editor.setHiddenAreas([new monaco.Range(line + 2, 1, end.line + 1, 1)]);
  }
}

const opened: ReturnType<typeof monaco.editor.create>[] = [];

export function openEditor(place: HTMLElement, options: TestOptions): TestEditor {
  for (const editor of opened.splice(0)) {
    editor.getModel()?.dispose();
    editor.dispose();
  }
  const container = document.createElement("div");
  place.append(container);
  const model = monaco.editor.createModel(options.value, options.mode || "code");
  model.updateOptions({ tabSize: options.tabSize ?? options.indentUnit ?? 4, indentSize: options.indentUnit ?? 2, insertSpaces: !options.indentWithTabs });
  const editor = monaco.editor.create(container, {
    model,
    dimension: { width: 800, height: 400 },
    autoIndent: "full",
    autoClosingBrackets: "never",
    autoClosingQuotes: "never",
    lineHeight: 18,
    lineNumbers: options.lineNumbers === false ? "off" : "on",
    wordWrap: options.lineWrapping ? "on" : "off",
    quickSuggestions: false,
    // There is no canvas.
    minimap: { enabled: false },
    overviewRulerLanes: 0,
    // It takes lines from the top that the tests count.
    stickyScroll: { enabled: false },
  });
  opened.push(editor);
  // The tests keep one text, whatever it is. Monaco adds a second with its own data.
  container.addEventListener("copy", (e) => {
    const data = e.clipboardData!;
    const set = data.setData.bind(data);
    data.setData = (type, text) => void (type === "text/plain" && set(type, text));
  }, true);
  const cm = new TestEditor(editor);
  enterVim(cm);
  cm.on("dialog", () => {
    container.querySelector(".vim-dialog")?.remove();
    if (cm.state.dialog) container.append(cm.state.dialog);
  });
  editor.onKeyDown((e) => {
    // Monaco's own key for it, which the test gives no name.
    if (e.ctrlKey && e.shiftKey && e.keyCode === monaco.KeyCode.RightArrow) return editor.trigger("test", "cursorWordEndRightSelect", {});
    const key = keyOf(cm, e.browserEvent);
    if (!key || !pressKey(cm, key)) return;
    e.preventDefault();
    e.stopPropagation();
  });
  Object.assign(cm.getInputField(), {
    _handleInputEventForTest(text: string) {
      if (cm.state.vim?.insertMode) cm.type(text);
      else pressKey(cm, text);
    },
  });
  return cm;
}

/** Presses keys written as in a mapping: `ciw`, `<Esc>`. What Vim does not take in Insert mode is typed. */
export function press(cm: VimAdapter, keys: string): void {
  for (const key of keys.match(/<[\w-]+>|[\s\S]/g) ?? []) {
    if (pressKey(cm, key) || !cm.state.vim?.insertMode) continue;
    if (key === "<BS>") {
      // As the keyboard would: the engine listens there, too.
      cm.getInputField().dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace" }));
      cm.trigger("deleteLeft");
    } else cm.type(key === "<CR>" ? "\n" : key);
  }
}
