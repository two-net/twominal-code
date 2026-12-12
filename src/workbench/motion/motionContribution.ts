// The motion setting (SRS ANI-4): what the user chose, or what the system
// prefers, applied to the window, its style sheet and Monaco.

import { computed, effect, signal } from "@preact/signals";
import { motionLevel, watchInput, type MotionLevel } from "../../base/motion";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { reduceMonacoMotion } from "../services";

export const MOTION_SETTING = "twominal.motion.level";
/** VS Code's own, which an imported settings.json may have: "on", "off" or "auto". */
const VSCODE_SETTING = "workbench.reduceMotion";

const CHOICES = [
  { value: "system", label: "System", description: "Follow the operating system: Reduced if it asks for less motion, else Full." },
  { value: "full", label: "Full", description: "Animate everything." },
  { value: "reduced", label: "Reduced", description: "Fade, but do not move anything." },
  { value: "off", label: "Off", description: "No animation at all, and a caret that does not blink." },
] as const;
type Choice = (typeof CHOICES)[number]["value"];

registerSettings([
  {
    key: MOTION_SETTING,
    type: "string",
    enum: CHOICES.map((c) => c.value),
    enumDescriptions: CHOICES.map((c) => c.description),
    default: "system",
    description: "How much the interface is animated.",
    // A matter of the person, and the same in every window.
    scope: "application",
    category: "Workbench › Appearance",
  },
]);

/** The level for a choice; anything unknown is the default, "system". */
export function levelFor(choice: unknown, vscode: unknown, systemReduces: boolean): MotionLevel {
  if (choice === "full" || choice === "reduced" || choice === "off") return choice;
  if (vscode === "on" || vscode === "off") return vscode === "on" ? "reduced" : "full";
  return systemReduces ? "reduced" : "full";
}

const choice = () => configuration.get<unknown>(MOTION_SETTING);

async function selectMotion(): Promise<void> {
  const items: (QuickPickItem & { value: Choice })[] = CHOICES.map((c) => ({ ...c }));
  const current = items.find((i) => i.value === choice()) ?? items[0];
  const chosen = await quickInput.pick(items, { placeholder: "Select How Much the Interface Is Animated", activeItem: current, keepOrder: true });
  if (chosen) await configuration.update(MOTION_SETTING, chosen.value === "system" ? undefined : chosen.value);
}

/** After the settings are loaded and before anything is drawn. */
export function startMotion(): void {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  const systemReduces = signal(query.matches);
  query.addEventListener("change", () => (systemReduces.value = query.matches));

  const level = computed(() => {
    void configuration.version.value; // re-read on every settings change
    return levelFor(choice(), configuration.inspect(VSCODE_SETTING).user, systemReduces.value);
  });
  effect(() => {
    motionLevel.value = level.value;
    const root = document.documentElement;
    root.dataset.motion = level.value;
    // Monaco sets these on the editors there are, but not on those opened later.
    root.classList.toggle("monaco-reduce-motion", level.value !== "full");
    root.classList.toggle("monaco-enable-motion", level.value === "full");
    reduceMonacoMotion(level.value !== "full");
  });
  watchInput();

  registerCommand({ id: "twominal.motion.select", title: "Motion", category: "Preferences", run: selectMotion });
}
