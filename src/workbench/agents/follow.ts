// Follow mode (SRS AP-6): the editor goes to where the agent of the shown
// thread works. Who scrolls, clicks or types in an editor while the agent
// works goes their own way; the button or the command joins it again.

import { computed, effect, signal, untracked } from "@preact/signals";
import type { AgentSession } from "../../agent-host/session";
import { t } from "../../base/l10n";
import { os } from "../../base/os";
import { textFiles } from "../../editor-core/textFiles";
import { stat } from "../../platform/ipc";
import { editors, inputPath } from "../editor/editors";
import { historyPaused } from "../editor/history";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { shownThread } from "./agentsService";

type Place = NonNullable<AgentSession["location"]["value"]>;

/** Each place stays in view for a moment, also if the agent is faster. */
const PACE = 400;
const STATUS_ID = "twominal.agents.follow";

const on = signal(false);
/** The editor follows the agent of the shown thread, now or with its next turn. */
export const following = computed(() => on.value);

const works = (thread: AgentSession | undefined) => thread !== undefined && ["busy", "permission"].includes(thread.status.value);
const active = computed(() => on.value && works(shownThread.value));

let seen: Place | undefined;
let seenThread: AgentSession | undefined;
let next: Place | undefined;
let showing = false;
/** The file that was opened last for this, while the user left it in view. */
let expected: string | undefined;
let opening = false;

export function follow(): void {
  seen = undefined;
  seenThread = undefined;
  on.value = true;
}

export function unfollow(): void {
  on.value = false;
  next = undefined;
  expected = undefined;
}

export const toggleFollow = (): void => (on.peek() ? unfollow() : follow());

async function show(place: Place): Promise<void> {
  next = place;
  if (showing) return;
  showing = true;
  try {
    while (next) {
      const { path, line } = next;
      next = undefined;
      if (await goTo(path, line)) await new Promise((resolve) => setTimeout(resolve, PACE));
    }
  } finally {
    showing = false;
  }
}

async function goTo(path: string, line: number | undefined): Promise<boolean> {
  const input = editors.activeInput;
  if (line === undefined && input?.kind === "text" && inputPath(input) === path) return false;
  // A folder or a file that has gone is nowhere to go.
  const info = await stat(path).catch(() => undefined);
  if (info?.kind !== "file") return false;
  // Not text: there is no place in it to look at.
  const file = await textFiles.open(path).catch(() => undefined);
  if (!file) return false;
  textFiles.acquire(file);
  try {
    // The user may have left while it was read, and be typing in the editor.
    if (!on.peek()) return false;
    historyPaused.value = active.peek();
    opening = true;
    const at = line === undefined ? undefined : Math.min(line, file.model.getLineCount());
    await editors.openFile(path, { preview: true, preserveFocus: true, ...(at === undefined ? {} : { selection: { startLineNumber: at, startColumn: 1, endLineNumber: at, endColumn: 1 } }) });
    expected = path;
    return true;
  } finally {
    opening = false;
    textFiles.release(file);
  }
}

/** The user does something in an editor, rather than anywhere else or to run a command. */
function isOwnWay(event: Event): boolean {
  if (!(event.target instanceof Element) || !event.target.closest('[data-part="editor"]')) return false;
  if (!(event instanceof KeyboardEvent)) return true;
  if (["Meta", "Control", "Alt", "Shift"].includes(event.key) || /^F\d+$/.test(event.key)) return false;
  return os() === "macos" ? !event.metaKey : !event.ctrlKey;
}

export function startFollowing(): void {
  effect(() => {
    const thread = shownThread.value;
    const place = thread?.location.value;
    if (!on.value) return;
    const other = thread !== seenThread;
    seenThread = thread;
    if (!place || place === seen) return;
    seen = place;
    // Where an agent was before is of no interest, unless it is still there.
    if (other && !active.peek()) return;
    untracked(() => void show(place));
  });

  const leave = (event: Event) => {
    if (active.peek() && isOwnWay(event)) unfollow();
  };
  for (const type of ["pointerdown", "wheel", "keydown"]) document.addEventListener(type, leave, { capture: true, passive: true });
  effect(() => {
    const input = editors.activeEntry.value?.input;
    // Another file was opened, from the Explorer or by a command.
    if (active.peek() && !opening && expected !== undefined && (input === undefined || inputPath(input) !== expected)) untracked(unfollow);
  });

  effect(() => {
    const now = active.value;
    document.documentElement.toggleAttribute("data-agent-followed", now);
    if (now) {
      setStatusbarItem({
        id: STATUS_ID,
        text: t("$(target) Following {0}", shownThread.value!.agentName),
        tooltip: t("The editor goes where the agent works, until you scroll, click or type in it. Click to stop."),
        command: "twominal.agents.toggleFollow",
        alignment: "left",
        priority: 10,
      });
    } else {
      removeStatusbarItem(STATUS_ID);
      expected = undefined;
      historyPaused.value = false;
    }
  });
}
