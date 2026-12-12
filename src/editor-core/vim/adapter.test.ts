// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// What the engine's own tests leave out, and what is Monaco's or ours.
import { describe, expect, it } from "vitest";

const { monaco } = await import("../monaco");
const { VimAdapter } = await import("./adapter");
const { enterVim, feedKeys, toNormalMode } = await import("./keys");
const { openEditor, press } = await import("./testEditor");

const place = document.createElement("div");
document.body.append(place);
const open = (value: string) => openEditor(place, { value });
const cursor = (cm: InstanceType<typeof VimAdapter>) => [cm.getCursor().line, cm.getCursor().ch];

describe("undo", () => {
  it("takes back a whole Insert mode, and then the command before", () => {
    const cm = open("one");
    press(cm, "A two<CR>three four<Esc>");
    press(cm, "dd");
    expect(cm.getValue()).toBe("one two");
    press(cm, "u");
    expect(cm.getValue()).toBe("one two\nthree four");
    press(cm, "u");
    expect(cm.getValue()).toBe("one");
    press(cm, "<C-r>");
    expect(cm.getValue()).toBe("one two\nthree four");
    press(cm, "<C-r><C-r><C-r>");
    expect(cm.getValue()).toBe("one two");
  });

  it("forgets what could be redone once something else is done", () => {
    const cm = open("abc");
    press(cm, "xxuix<Esc><C-r>");
    expect(cm.getValue()).toBe("xbc");
    press(cm, "uu");
    expect(cm.getValue()).toBe("abc");
  });

  it("goes back by the same steps after edits from outside", () => {
    const cm = open("abc");
    press(cm, "x");
    cm.model.pushEditOperations(null, [{ range: new monaco.Range(1, 1, 1, 1), text: "new " }], () => null);
    press(cm, "x");
    expect(cm.getValue()).toBe("new c");
    press(cm, "uuu");
    expect(cm.getValue()).toBe("abc");
  });
});

describe("repeating what was typed", () => {
  it("repeats brackets that the editor closed as they were typed", () => {
    const cm = open("");
    cm.editor.updateOptions({ autoClosingBrackets: "always" });
    press(cm, "if(a)<Esc>");
    expect(cm.getValue()).toBe("f(a)");
    press(cm, "o<Esc>.");
    press(cm, "ccg(b)<Esc>u.");
    expect(cm.getValue().split("\n").at(-1)).toBe("g(b)");
  });

  it("repeats a completion without the letters it replaced", () => {
    const cm = open("\n");
    press(cm, "icon");
    cm.editor.executeEdits("suggest", [{ range: new monaco.Range(1, 1, 1, 4), text: "console" }], [new monaco.Selection(1, 8, 1, 8)]);
    press(cm, ".log<Esc>j.");
    expect(cm.getValue()).toBe("console.log\nconsole.log");
  });

  it("repeats typing at several cursors", () => {
    const cm = open("ab\nab\nab");
    press(cm, "<C-v>jIxy<Esc>j0.");
    expect(cm.getValue()).toBe("xyab\nxyxyab\nxyab");
  });
});

describe("places", () => {
  it("keeps marks and jumps with the text, in every editor on the file", () => {
    const cm = open("one\ntwo\nthree");
    press(cm, "jlmakO<Esc>");
    const other = monaco.editor.create(document.createElement("div"), { model: cm.model, dimension: { width: 800, height: 400 } });
    const second = new VimAdapter(other);
    enterVim(second);
    press(second, "G`a");
    expect(cursor(second)).toEqual([2, 1]);
    second.detach();
    other.dispose();
  });

  it("forgets a mark whose line is gone", () => {
    const cm = open("one\ntwo\nthree");
    press(cm, "jlmakjdd`a");
    expect(cm.state.vim!.marks.a.find()).toBeNull();
  });

  it("reads and writes texts whose lines end in two characters", () => {
    const cm = open("one\r\ntwo\r\nthree");
    press(cm, "jyyp");
    expect(cm.model.getValue()).toBe("one\r\ntwo\r\ntwo\r\nthree");
    expect(cm.posFromIndex(cm.indexFromPos({ line: 2, ch: 1 }))).toEqual({ line: 2, ch: 1 });
    press(cm, "vGy");
    expect(cm.getSelection()).toBe("");
    press(cm, "gg/tw<CR>");
  });
});

describe("scrolling", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");

  it("moves by pages that share two lines, and by half pages", () => {
    const cm = open(lines(200));
    cm.setSize(600, 10 * 18);
    cm.setCursor(100, 0);
    press(cm, "<C-f>");
    expect(cursor(cm)[0]).toBe(108);
    press(cm, "<C-b>");
    expect(cursor(cm)[0]).toBe(100);
    press(cm, "<C-d>");
    expect(cursor(cm)[0]).toBe(105);
    press(cm, "<C-u>");
    expect(cursor(cm)[0]).toBe(100);
  });

  it("goes to the top, middle and bottom of what is in view", () => {
    const cm = open(lines(200));
    cm.setSize(600, 10 * 18);
    cm.editor.setScrollTop(50 * 18);
    press(cm, "H");
    expect(cursor(cm)[0]).toBe(50);
    press(cm, "L");
    expect(cursor(cm)[0]).toBe(59);
    press(cm, "M");
    expect(cursor(cm)[0]).toBe(55);
  });

  it("scrolls by lines and takes the cursor along only when it must", () => {
    const cm = open(lines(200));
    cm.setSize(600, 10 * 18);
    cm.setCursor(2, 0);
    press(cm, "<C-e><C-e>");
    expect([cm.getScrollInfo().top, cursor(cm)[0]]).toEqual([36, 2]);
    press(cm, "<C-e>");
    expect(cursor(cm)[0]).toBe(3);
    press(cm, "<C-y>");
    expect([cm.getScrollInfo().top, cursor(cm)[0]]).toEqual([36, 3]);
  });
});

describe("keys", () => {
  it("feeds the keys of a mapping, command line and all", () => {
    const cm = open("one two one");
    feedKeys(cm, [":", "s", "/", "o", "n", "e", "/", "1", "/", "g", "<CR>"]);
    expect(cm.getValue()).toBe("1 two 1");
    expect(cm.state.dialog?.querySelector("input")).toBeFalsy();
    feedKeys(cm, ["0", "2", "x"]);
    expect(cm.getValue()).toBe("two 1");
  });

  it("records what a mapping stood for", () => {
    const cm = open("abcdef");
    press(cm, "qa");
    feedKeys(cm, ["x", "x"]);
    press(cm, "q@a");
    expect(cm.getValue()).toBe("ef");
  });

  it("goes back to Normal mode from every other", () => {
    const cm = open("one two");
    for (const keys of ["iab", "v", "V", "<C-v>", "R", "2d", '"a', "f"]) {
      press(cm, keys);
      toNormalMode(cm);
      const { vim } = cm.state;
      expect([vim!.insertMode, vim!.visualMode, vim!.inputState.keyBuffer.length, !!vim!.inputState.operator, cm.somethingSelected()]).toEqual([false, false, 0, false, false]);
    }
  });

  it("changes nothing in a file that is read only", () => {
    const cm = open("one");
    cm.editor.updateOptions({ readOnly: true });
    press(cm, "xddix<Esc>pu");
    expect(cm.getValue()).toBe("one");
  });
});
