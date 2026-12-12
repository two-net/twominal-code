// The page, the commands and the context keys of the Harness.

import { h } from "preact";
import { registerCommand } from "../../commands";
import { createContextKey } from "../../context";
import { registerCustomEditor, type CustomInput } from "../../editor/editors";
import { agentHost, HARNESS_PAGE_ID } from "../agentsService";
import { focusComposer } from "../Composer";
import { scrollTranscript } from "../TranscriptView";
import { reviewLane } from "./laneWork";
import { HarnessPage } from "./HarnessPage";
import { closeLane, goToLane, laneElement, nextWaiting, openHarness, pickLane, setHarnessPage, startHarness, stepLane } from "./harnessService";

const pageInput = (): CustomInput => ({ kind: "custom", id: HARNESS_PAGE_ID, title: "Harness", icon: "layout", single: true, render: () => h(HarnessPage, {}) });

const transcript = (): HTMLElement | null | undefined => {
  const active = agentHost().harness.active.peek();
  return active && laneElement(active.thread)?.querySelector<HTMLElement>(".agent-transcript");
};

function registerCommands(): void {
  const command = (id: string, title: string, run: (arg?: unknown) => unknown, precondition?: string) => registerCommand({ id: `twominal.harness.${id}`, title, category: "Harness", run, ...(precondition ? { precondition } : {}) });
  const lanes = "twominal.harness.hasLanes";
  const active = () => agentHost().harness.active.peek()?.thread;
  command("open", "Open the Harness", openHarness);
  command("addLane", "Add a Lane...", () => {
    openHarness();
    return pickLane();
  });
  command(
    "closeLane",
    "Close the Lane",
    () => {
      const thread = active();
      if (thread) closeLane(thread);
    },
    lanes,
  );
  command(
    "review",
    "Let Another Lane Review the Changes...",
    () => {
      const thread = active();
      if (thread) return reviewLane(thread);
    },
    lanes,
  );
  command("nextLane", "Next Lane", () => stepLane(1), lanes);
  command("previousLane", "Previous Lane", () => stepLane(-1), lanes);
  registerCommand({ id: "twominal.harness.goToLane", title: "Go to Lane by Number", category: "Harness", f1: false, run: (number: unknown) => goToLane(typeof number === "number" ? number : 1) });
  command("nextWaiting", "Go to the Next Lane That Waits for You", nextWaiting, lanes);
  command(
    "moveLaneLeft",
    "Move the Lane Left",
    () => {
      const thread = active();
      if (thread) agentHost().harness.move(thread, -1);
    },
    lanes,
  );
  command(
    "moveLaneRight",
    "Move the Lane Right",
    () => {
      const thread = active();
      if (thread) agentHost().harness.move(thread, 1);
    },
    lanes,
  );
  command("focusTranscript", "Go to the Transcript", () => transcript()?.focus(), lanes);
  command("focusMessage", "Go to the Message Box", () => focusComposer("harness"), lanes);
  registerCommand({
    id: "twominal.harness.scroll",
    title: "Scroll the Transcript",
    category: "Harness",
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
