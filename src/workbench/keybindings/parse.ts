// Turns keybindings written the way VS Code's keybindings.json writes them
// ("ctrl+shift+p", "cmd+k cmd+s") into Monaco's encoded keybinding numbers.

import { KeyChord, KeyCodeUtils } from "monaco-editor/base/common/keyCodes";
import type { OS } from "../../base/os";

// Monaco's KeyMod bits. Repeated here so this module (and its tests) does not
// load the whole editor.
const KeyMod = {
  CtrlCmd: 1 << 11,
  Shift: 1 << 10,
  Alt: 1 << 9,
  WinCtrl: 1 << 8,
} as const;

/** Returns the encoded keybinding, or `undefined` if it cannot be parsed. */
export function parseKeybinding(input: string, os: OS): number | undefined {
  const parts = input.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return undefined;
  const chords: number[] = [];
  for (const part of parts) {
    const chord = parseChord(part, os);
    if (chord === undefined) return undefined;
    chords.push(chord);
  }
  return chords.length === 1 ? chords[0] : KeyChord(chords[0], chords[1]);
}

function parseChord(input: string, os: OS): number | undefined {
  // A trailing "+" means the key itself is "+" (VS Code writes "ctrl+shift+=",
  // but accept it anyway).
  const tokens = input.endsWith("++") ? [...input.slice(0, -2).split("+"), "+"] : input.split("+");
  const keyName = tokens.pop();
  if (!keyName) return undefined;
  let modifiers = 0;
  for (const token of tokens) {
    switch (token) {
      case "shift":
        modifiers |= KeyMod.Shift;
        break;
      case "alt":
      case "option":
        modifiers |= KeyMod.Alt;
        break;
      case "ctrl":
        // On macOS, Ctrl is the "WinCtrl" modifier; elsewhere it is CtrlCmd.
        modifiers |= os === "macos" ? KeyMod.WinCtrl : KeyMod.CtrlCmd;
        break;
      case "cmd":
      case "meta":
      case "win":
      case "super":
        modifiers |= os === "macos" ? KeyMod.CtrlCmd : KeyMod.WinCtrl;
        break;
      default:
        return undefined;
    }
  }
  const keyCode = KeyCodeUtils.fromUserSettings(keyName);
  if (!keyCode) return undefined;
  return modifiers | keyCode;
}
