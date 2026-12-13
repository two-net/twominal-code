// Questions with a few answers, in a dialog of the system.

import { message } from "@tauri-apps/plugin-dialog";
import { product } from "../product";
import { quickInput } from "../quickinput/quickinput";

/** A dialog of the system has three buttons at most, and the last one stands for closing it. */
const MAX_BUTTONS = 3;
/** Gives the number of the answer. */
export async function ask(text: string, kind: "info" | "warning" | "error", labels: readonly string[]): Promise<number> {
  const last = labels.length - 1;
  if (labels.length > MAX_BUTTONS) {
    const items = labels.map((label) => ({ label }));
    const chosen = await quickInput.pick(items, { title: text.split("\n")[0], placeholder: text });
    return chosen ? items.indexOf(chosen) : last;
  }
  const [first, second, third] = labels as [string, string, string];
  const buttons = labels.length === 1 ? { ok: first } : labels.length === 2 ? { ok: first, cancel: second } : { yes: first, no: second, cancel: third };
  const answer = await message(text, { title: product.name, kind, buttons });
  const at = labels.indexOf(answer);
  // Some systems say which button it was, not what is on it.
  const known: Record<string, number> = { Ok: 0, Yes: 0, No: 1 };
  return at >= 0 ? at : (known[answer] ?? last);
}
