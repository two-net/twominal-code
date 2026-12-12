// The keys of the Harness (SRS HAR-5). They are this app's own, so unlike
// those in defaultKeybindings.json they have no place in VS Code's source.
// They follow what VS Code has for its chat and for terminals side by side,
// and weigh more than what the same keys do elsewhere.

import type { DefaultKeybinding } from "../../keybindings/defaults";

const HERE = "twominal.harness.focus";
/** The cursor is in the message box. */
const WRITING = `${HERE} && twominal.harness.writing`;
const ASKED = `${HERE} && twominal.agents.permissionWaits`;

const key = (command: string, mac: string | null, win: string | null, linux = win, when = HERE, args?: unknown): DefaultKeybinding => ({
  command,
  key: { mac, win, linux },
  when,
  weight: 250,
  ...(args === undefined ? {} : { args }),
});

export const harnessKeys: readonly DefaultKeybinding[] = [
  { command: "twominal.harness.open", key: { mac: "ctrl+shift+cmd+i", win: "ctrl+shift+alt+i", linux: "ctrl+shift+alt+i" } },
  key("twominal.harness.previousLane", "alt+cmd+left", "alt+left"),
  key("twominal.harness.nextLane", "alt+cmd+right", "alt+right"),
  ...Array.from({ length: 9 }, (_, index) => key("twominal.harness.goToLane", `ctrl+${index + 1}`, `alt+${index + 1}`, undefined, HERE, index + 1)),
  key("twominal.harness.nextWaiting", "alt+cmd+down", "alt+down"),
  key("twominal.harness.addLane", "cmd+n", "ctrl+n"),
  key("twominal.harness.closeLane", "alt+cmd+w", "ctrl+alt+w"),
  // Ctrl+Escape belongs to Windows itself.
  key("twominal.agents.stop", "ctrl+escape", "alt+backspace", "ctrl+escape"),
  key("twominal.agents.allowOnce", "cmd+enter", "ctrl+enter", undefined, ASKED),
  key("twominal.agents.allowForTurn", "shift+cmd+enter", "ctrl+shift+enter", undefined, ASKED),
  key("twominal.agents.reject", "alt+cmd+enter", "ctrl+alt+enter", undefined, ASKED),
  // On a Mac the key moves the cursor to the start first.
  key("twominal.harness.focusTranscript", "cmd+up", "ctrl+up", undefined, `${WRITING} && (twominal.harness.atStart || !isMac)`),
  key("twominal.harness.focusMessage", "cmd+down", "ctrl+down", undefined, `${HERE} && !inputFocus`),
  key("twominal.harness.scroll", "pageup", "pageup", undefined, WRITING, "PageUp"),
  key("twominal.harness.scroll", "pagedown", "pagedown", undefined, WRITING, "PageDown"),
  key("twominal.agents.setMode", "cmd+.", "ctrl+."),
  key("twominal.agents.setOption", "alt+cmd+.", "ctrl+alt+."),
];
