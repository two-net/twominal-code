// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Emitter } from "../base/event";
import { FONT_SIZE } from "./fonts";
import { applyModelOptions, editorOptions, followModelSettings, monaco } from "./monaco";
import { setEditorSettings } from "./settings";

const changes = new Emitter<{ affects(section: string): boolean }>();
let values: Record<string, unknown> = {};
setEditorSettings({ get: (key) => values[key] as never, onDidChange: changes.event });

describe("the indentation of an open text (WB-10)", () => {
  let model: monaco.editor.ITextModel;
  let following: { dispose(): void };
  const set = (more: Record<string, unknown>, section = "editor") => {
    values = { ...values, ...more };
    changes.fire({ affects: (asked) => asked === section });
  };
  const now = () => {
    const { tabSize, indentSize, insertSpaces } = model.getOptions();
    return [tabSize, indentSize, insertSpaces];
  };

  beforeEach(() => {
    values = { "editor.tabSize": 3, "editor.detectIndentation": false };
    model = monaco.editor.createModel("if (a) {\n  b();\n  c();\n}\n", "plaintext");
    following = followModelSettings();
    applyModelOptions(model, "/w/a.txt");
  });
  afterEach(() => {
    following.dispose();
    model.dispose();
  });

  it("follows the settings when they change", () => {
    expect(now()).toEqual([3, 3, true]);
    set({ "editor.tabSize": 5 });
    expect(now()).toEqual([5, 5, true]);
    set({ "editor.insertSpaces": false });
    expect(now()).toEqual([5, 5, false]);
    // What the text has itself.
    set({ "editor.detectIndentation": true });
    expect(now()).toEqual([2, 2, true]);
  });

  it("stays as the user chose it for this text while the settings say the same", () => {
    model.updateOptions({ tabSize: 8, indentSize: 8, insertSpaces: false });
    set({ "editor.lineNumbers": "off" });
    set({}, "files");
    expect(now()).toEqual([8, 8, false]);
  });

  it("is left alone in a text that never got it from the settings", () => {
    const other = monaco.editor.createModel("", "plaintext");
    const before = other.getOptions().tabSize;
    set({ "editor.tabSize": 7 });
    expect([other.getOptions().tabSize, now()[0]]).toEqual([before, 7]);
    other.dispose();
  });
});

describe("the size of the font", () => {
  it("is the default where Monaco would take its own", () => {
    const size = (fontSize: unknown) => {
      values = { editor: { fontSize } };
      return editorOptions().fontSize;
    };
    expect([size("big"), size(0), size(null), size(16), size("16")]).toEqual([FONT_SIZE, FONT_SIZE, FONT_SIZE, 16, "16"]);
  });
});
