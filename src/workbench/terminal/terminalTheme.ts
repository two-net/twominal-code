// The terminal's colours, from the colour theme.

import type { ITheme } from "@xterm/xterm";
import { slotOf, type ColorTheme } from "../themes/colorTheme";
import { resolveColor } from "../themes/workbenchColors";
import { ansiTheme, type AnsiTheme } from "./terminalModel";

/** The theme's `terminal.ansi*` colours, or VS Code's for the appearance. */
function ansiColors(theme: ColorTheme): AnsiTheme {
  const colors = { ...ansiTheme(slotOf(theme)) };
  for (const name of Object.keys(colors) as (keyof AnsiTheme)[]) {
    // "brightRed" is "terminal.ansiBrightRed".
    colors[name] = theme.colors[`terminal.ansi${name[0].toUpperCase()}${name.slice(1)}`] ?? colors[name];
  }
  return colors;
}

export function terminalTheme(theme: ColorTheme): ITheme {
  const background = resolveColor(theme, "terminal.background", "panel.background", "editor.background");
  return {
    background,
    foreground: resolveColor(theme, "terminal.foreground", "foreground", "editor.foreground"),
    cursor: resolveColor(theme, "terminalCursor.foreground", "editorCursor.foreground"),
    cursorAccent: theme.colors["terminalCursor.background"] ?? background,
    selectionBackground: resolveColor(theme, "terminal.selectionBackground", "editor.selectionBackground"),
    scrollbarSliderBackground: resolveColor(theme, "scrollbarSlider.background"),
    scrollbarSliderHoverBackground: resolveColor(theme, "scrollbarSlider.hoverBackground"),
    scrollbarSliderActiveBackground: resolveColor(theme, "scrollbarSlider.activeBackground"),
    ...ansiColors(theme),
  };
}
