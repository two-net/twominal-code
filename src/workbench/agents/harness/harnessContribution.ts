// The page, the commands and the context keys of the Harness.

import { h } from "preact";
import { t } from "../../../base/l10n";
import { registerCommand } from "../../commands";
import { AgentSession } from "../../../agent-host/session";
import { createContextKey } from "../../context";
import { registerCustomEditor, type CustomInput } from "../../editor/editors";
import { notifications } from "../../notifications/notifications";
import { quickInput } from "../../quickinput/quickinput";
import { agentHost, HARNESS_PAGE_ID } from "../agentsService";
import { focusComposer } from "../Composer";
import { scrollTranscript } from "../TranscriptView";
import { reviewLane } from "./laneWork";
import { HarnessPage } from "./HarnessPage";
import { bringBack, closeLane, goToLane, laneElement, lastLanes, nextWaiting, openHarness, pickLane, setHarnessPage, startHarness, stepLane } from "./harnessService";

const pageInput = (): CustomInput => ({ kind: "custom", id: HARNESS_PAGE_ID, title: t("Harness"), icon: "layout", single: true, render: () => h(HarnessPage, {}) });

const transcript = (): HTMLElement | null | undefined => {
  const active = agentHost().harness.active.peek();
  return active && laneElement(active.thread)?.querySelector<HTMLElement>(".agent-transcript");
};

function registerCommands(): void {
  const command = (id: string, title: string, run: (arg?: unknown) => unknown, precondition?: string) => registerCommand({ id: `twominal.harness.${id}`, title, category: t("Harness"), run, ...(precondition ? { precondition } : {}) });
  const lanes = "twominal.harness.hasLanes";
  /** The lane that its menu gives, or the active one. */
  const onLane = (run: (thread: AgentSession) => unknown) => (given?: unknown) => {
    const thread = given instanceof AgentSession ? given : agentHost().harness.active.peek()?.thread;
    return thread && run(thread);
  };
  command("open", t("Open the Harness"), openHarness);
  command("bringBack", t("Bring Back the Last Lanes"), () => {
    openHarness();
    if (lastLanes().length) bringBack();
    else notifications.info(t("There are no lanes to bring back."));
  });
  command("addLane", t("Add a Lane..."), () => {
    openHarness();
    return pickLane();
  });
  command(
    "closeLane",
    t("Close the Lane"),
    onLane(closeLane),
    lanes,
  );
  command(
    "review",
    t("Let Another Lane Review the Changes..."),
    onLane(reviewLane),
    lanes,
  );
  command("nextLane", t("Next Lane"), () => stepLane(1), lanes);
  command("previousLane", t("Previous Lane"), () => stepLane(-1), lanes);
  registerCommand({ id: "twominal.harness.goToLane", title: t("Go to Lane by Number..."), category: t("Harness"), precondition: lanes, run: async (number: unknown) => {
    const given = number ?? (await quickInput.input({ prompt: t("The number of the lane, from the left"), validate: (text) => (/^[1-9]\d*$/.test(text) ? undefined : t("Enter a number from 1")) }));
    if (given !== undefined) goToLane(Number(given));
  } });
  command("nextWaiting", t("Go to the Next Lane That Waits for You"), nextWaiting, lanes);
  command(
    "moveLaneLeft",
    t("Move the Lane Left"),
    onLane((thread) => agentHost().harness.move(thread, -1)),
    lanes,
  );
  command(
    "moveLaneRight",
    t("Move the Lane Right"),
    onLane((thread) => agentHost().harness.move(thread, 1)),
    lanes,
  );
  command("focusTranscript", t("Go to the Transcript"), () => transcript()?.focus(), lanes);
  command("focusMessage", t("Go to the Message Box"), () => focusComposer("harness"), lanes);
  registerCommand({
    id: "twominal.harness.scroll",
    title: t("Scroll the Transcript"),
    category: t("Harness"),
    f1: false,
    run: (to: unknown) => {
      const element = transcript();
      if (element && (to === "PageUp" || to === "PageDown" || to === "Home" || to === "End")) scrollTranscript(element, to);
    },
  });
}

function startContextKeys(): void {
  const focus = createContextKey("twominal.harness.focus", false);
  const writing = createContextKey("twominal.harness.writing", false);
  const atStart = createContextKey("twominal.harness.atStart", false);
  const update = () => {
    const element = document.activeElement;
    focus.set(!!element?.closest(".harness"));
    const box = element instanceof HTMLTextAreaElement && element.closest(".harness-composer") ? element : undefined;
    writing.set(!!box);
    atStart.set(!!box && box.selectionStart === 0 && box.selectionEnd === 0);
  };
  window.addEventListener("focusin", update, true);
  // On focusout the new element is not active yet.
  window.addEventListener("focusout", () => queueMicrotask(update), true);
  // Before the key bindings see the key: the cursor may have moved since.
  window.addEventListener("keydown", update, true);
}

export function startHarnessPage(): void {
  registerCustomEditor(HARNESS_PAGE_ID, pageInput);
  setHarnessPage(pageInput);
  registerCommands();
  startContextKeys();
  startHarness();
}
