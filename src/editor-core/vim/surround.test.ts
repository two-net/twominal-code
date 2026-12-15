// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
import { describe, expect, it } from "vitest";

await import("./surround");
const { openEditor, press } = await import("./testEditor");

const place = document.createElement("div");
document.body.append(place);

/** Presses keys with the cursor at `|`. */
function edit(text: string, keys: string): string {
  const before = text.slice(0, text.indexOf("|")).split("\n");
  const cm = openEditor(place, { value: text.replace("|", "") });
  cm.on("dialog", () => {
    const input = cm.state.dialog?.querySelector("input");
    if (!input) return;
    input.value = "div class='a'";
    queueMicrotask(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })));
  });
  cm.setCursor(before.length - 1, before[before.length - 1].length);
  press(cm, keys);
  return cm.getValue();
}

describe("surround (VIM-12)", () => {
  it.each([
    ["a w|ord b", "ysiw)", "a (word) b"],
    ["a w|ord b", "ysiw(", "a ( word ) b"],
    ["a |word b", 'ysw"', 'a "word" b'],
    ["  one |two ", "yss]", "  [one two] "],
    ["one |two three", "ysiw`3w.", "one `two` `three`"],
    ["a |b c d", "vlS}", "a {b }c d"],
    ["a |bc de", "vlS}fd.", "a {bc} {de}"],
  ])("puts a pair around text: %j %s", (text, keys, result) => expect(edit(text, keys)).toBe(result));

  it("puts whole lines between lines of their own", () => {
    expect(edit("  on|e\n  two", "VjS{")).toBe("  {\n  one\n  two\n  }");
  });

  it.each([
    ["f(a, |b)", "dsb", "fa, b"],
    ["f( a|b )", "ds(", "fab"],
    ["f( a|b )", "ds)", "f ab "],
    ["f|(ab)", "ds(", "fab"],
    ["'a' \"b|c\" 'd'", 'ds"', "'a' bc 'd'"],
    ["<p><b>x|y</b></p>", "dst", "<p>xy</p>"],
    ["((a|))", "ds).", "a"],
    ["a|b", "ds)", "ab"],
  ])("takes a pair away: %j %s", (text, keys, result) => expect(edit(text, keys)).toBe(result));

  it.each([
    ['say "h|i"', "cs\"'", "say 'hi'"],
    ["f(a|)", "cs)]", "f[a]"],
    ["f[a|]", "cs]{", "f{ a }"],
    ["'a|' 'b'", "cs'\"f'.", '"a" "b"'],
  ])("changes a pair: %j %s", (text, keys, result) => expect(edit(text, keys)).toBe(result));

  it("asks for a tag", async () => {
    const cm = openEditor(place, { value: '"one"' });
    press(cm, 'cs"t');
    const input = cm.state.dialog!.querySelector("input")!;
    input.value = "a href='#'";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(cm.getValue()).toBe("<a href='#'>one</a>");
    expect(cm.state.dialog).toBeFalsy();
  });

  it("is one step back, and works in macros", () => {
    expect(edit("a|b", "ysiw)u")).toBe("ab");
    expect(edit("|one\ntwo\nthree", "qaysiw)jq2@a")).toBe("(one)\n(two)\n(three)");
    expect(edit("(|one)\n(two)", "qads)jq@a")).toBe("one\ntwo");
  });

  it("leaves the plain keys alone", () => {
    expect(edit("|abc", "sx<Esc>")).toBe("xbc");
    expect(edit("a|bc\nd", "Sx<Esc>")).toBe("x\nd");
    expect(edit("a|b s", "dfs")).toBe("a");
    // A character that names no pair, and leaving half way.
    expect(edit("a|b", "ysiwx")).toBe("ab");
    expect(edit("a|b", "ysiw<Esc>.")).toBe("ab");
  });
});
