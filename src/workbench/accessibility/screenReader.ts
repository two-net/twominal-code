// Whether a screen reader reads the window (SRS ACC-3). The editor and the
// terminal draw their text so that only eyes can read it, and keep it ready
// for a screen reader only if there is one, as that costs time.

import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import { t } from "../../base/l10n";
import { screenReaderOn } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { notifications } from "../notifications/notifications";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { optimizeMonacoForScreenReader } from "../services";
import { startAnnouncing } from "./announce";
import { startReadAsText } from "./readAsText";

const SETTING = "editor.accessibilitySupport";
type Choice = "auto" | "on" | "off";

registerSettings([
  {
    key: SETTING,
    type: "string",
    enum: ["auto", "on", "off"],
    enumDescriptions: [t("Ask the operating system whether a screen reader is used. Linux does not say: choose `on` there."), t("Optimize for usage with a screen reader."), t("Assume that no screen reader is used.")],
    default: "auto",
    description: t("Controls if the editor and the terminal keep their text ready for a screen reader."),
    // A matter of the person, and the same in every window.
    scope: "application",
    category: t("Text Editor"),
  },
]);

const choice = computed((): Choice => {
  void configuration.version.value;
  const chosen = configuration.get<unknown>(SETTING);
  return chosen === "on" || chosen === "off" ? chosen : "auto";
});

/** What the system says; undefined where it does not. */
const system = signal<boolean | undefined>(undefined);

/** Whether to draw for a screen reader. Where the system does not say, only if the user does. */
export const screenReaderActive: ReadonlySignal<boolean> = computed(() => choice.value === "on" || (choice.value === "auto" && system.value === true));

async function ask(): Promise<void> {
  system.value = (await screenReaderOn().catch(() => null)) ?? undefined;
}

/** Whether one may read the window now, also where nobody can say. */
export async function screenReaderMayRead(): Promise<boolean> {
  if (choice.peek() !== "auto") return choice.peek() === "on";
  await ask();
  return system.peek() ?? true;
}

/** After the settings are loaded, and before there is an editor. */
export function startScreenReader(): void {
  startAnnouncing();
  void ask();
  // It can be turned on at any time, but hardly while one types here.
  window.addEventListener("focus", () => void ask());
  effect(() => optimizeMonacoForScreenReader(screenReaderActive.value));
  registerCommand({
    id: "editor.action.toggleScreenReaderAccessibilityMode",
    title: t("Toggle Screen Reader Accessibility Mode"),
    category: t("Preferences"),
    run: async () => {
      const on = !screenReaderActive.peek();
      await configuration.update(SETTING, on ? "on" : "off");
      notifications.info(on ? t("The editor and the terminal keep their text ready for a screen reader.") : t("The editor and the terminal no longer keep their text ready for a screen reader."));
    },
  });
  startReadAsText();
  registerDefaultKeybindings([{ command: "editor.action.toggleScreenReaderAccessibilityMode", key: { mac: "shift+alt+f1", win: "shift+alt+f1", linux: "shift+alt+f1" } }]);
}
