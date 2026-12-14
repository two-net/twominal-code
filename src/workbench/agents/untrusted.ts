// Agents in Restricted Mode (SRS SEC-2). A folder can bring settings for
// agents along that run programs as soon as a session opens. Some agents can be
// told to leave those alone (`agent-host/profiles.ts`); for the others the user
// is asked here before one starts.

import { effect, untracked } from "@preact/signals";
import { t } from "../../base/l10n";
import { product } from "../product";
import { workspaceMemento } from "../session/session";
import { workspaceTrusted } from "../trust/trust";
import { confirm } from "./confirm";

const ALLOWED = "agents.startUntrusted";
const allowed = () => workspaceMemento.get<string[]>(ALLOWED) ?? [];
const questions = new Map<string, Promise<boolean>>();

/** Only a yes is kept, for this workspace. Several threads that start at once ask once. */
export function allowUntrusted(id: string, name: string): Promise<boolean> {
  if (allowed().includes(id)) return Promise.resolve(true);
  const asked = questions.get(id);
  if (asked) return asked;
  const question = confirm(
    t("Start {0} in a folder that you do not trust?\n\nA folder can bring settings for agents along: programs to run, tools, and rules that let the agent act without asking. {0} may follow them, and {1} knows no way to keep it from that. Start it only if you know what is in this folder.", name, product.name),
    t("Start Anyway"),
  )
    .then((yes) => {
      if (yes) workspaceMemento.set(ALLOWED, [...allowed(), id]);
      return yes;
    })
    .finally(() => questions.delete(id));
  questions.set(id, question);
  return question;
}

export function forgetUntrusted(): void {
  workspaceMemento.set(ALLOWED, undefined);
}

/** Calls `ended` when the workspace was trusted and is not any more. What the user allowed before that does not count for what comes after. */
export function followTrust(ended: () => void): () => void {
  let trusted = workspaceTrusted.peek();
  return effect(() => {
    const before = trusted;
    trusted = workspaceTrusted.value;
    if (!before || trusted) return;
    untracked(() => {
      forgetUntrusted();
      ended();
    });
  });
}
