import { describe, expect, it } from "vitest";
import { KeyChord, KeyCodeUtils } from "monaco-editor/base/common/keyCodes";
import { parseKeybinding } from "./parse";

const CtrlCmd = 1 << 11;
const Shift = 1 << 10;
const Alt = 1 << 9;
const WinCtrl = 1 << 8;
const key = (name: string) => KeyCodeUtils.fromUserSettings(name);

describe("parseKeybinding", () => {
  it("maps cmd to CtrlCmd and ctrl to WinCtrl on macOS", () => {
    expect(parseKeybinding("cmd+shift+p", "macos")).toBe(CtrlCmd | Shift | key("p"));
    expect(parseKeybinding("ctrl+`", "macos")).toBe(WinCtrl | key("`"));
  });

  it("maps ctrl to CtrlCmd and meta/win to WinCtrl elsewhere", () => {
    expect(parseKeybinding("ctrl+shift+p", "linux")).toBe(CtrlCmd | Shift | key("p"));
    expect(parseKeybinding("win+e", "windows")).toBe(WinCtrl | key("e"));
    expect(parseKeybinding("meta+e", "linux")).toBe(WinCtrl | key("e"));
  });

  it("parses two-part chords", () => {
    expect(parseKeybinding("cmd+k cmd+s", "macos")).toBe(
      KeyChord(CtrlCmd | key("k"), CtrlCmd | key("s")),
    );
  });

  it("accepts modifiers in any order and upper case", () => {
    expect(parseKeybinding("Shift+Alt+F", "windows")).toBe(Shift | Alt | key("f"));
  });

  it("parses named keys", () => {
    expect(parseKeybinding("f5", "linux")).toBe(key("f5"));
    expect(parseKeybinding("shift+f11", "linux")).toBe(Shift | key("f11"));
    expect(parseKeybinding("cmd+\\", "macos")).toBe(CtrlCmd | key("\\"));
    expect(parseKeybinding("ctrl+pagedown", "linux")).toBe(CtrlCmd | key("pagedown"));
  });

  it("rejects unknown keys, unknown modifiers and three-part chords", () => {
    expect(parseKeybinding("cmd+nosuchkey", "macos")).toBeUndefined();
    expect(parseKeybinding("hyper+a", "macos")).toBeUndefined();
    expect(parseKeybinding("a b c", "macos")).toBeUndefined();
    expect(parseKeybinding("", "macos")).toBeUndefined();
  });
});
