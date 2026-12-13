// Notifications of the system, for a user who is in another program
// (SRS §4.4). A click on one comes to the window that sent it.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { isPermissionGranted, onAction, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { errorMessage } from "../../platform/ipc";
import { mainLog } from "../output/output";

/** What a click does, by the number of the notification. Every window hears of every click. */
const clicks = new Map<number, () => void>();
/** The system does not say when one is gone. Those before the last few are not waited for any more. */
const KEPT = 50;

let listening: Promise<unknown> | undefined;
/** The plugin reports clicks only on what was sent after this. */
const listen = () =>
  (listening ??= onAction(({ notification }) => {
    const id = notification?.id ?? -1;
    const run = clicks.get(id);
    if (!run) return;
    clicks.delete(id);
    void comeForward().then(run);
  }).catch((error) => mainLog.warn(`Clicks on notifications are not heard: ${errorMessage(error)}`)));

async function comeForward(): Promise<void> {
  const window = getCurrentWindow();
  await window.unminimize().catch(() => undefined);
  await window.setFocus().catch(() => undefined);
}

/** Says something by the system, unless this window has the focus. `onClick` runs once this window is in front. */
export async function notifyOutside(title: string, body: string, onClick?: () => void): Promise<void> {
  if (await getCurrentWindow().isFocused().catch(() => true)) return;
  if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") return;
  await listen();
  // Other windows choose numbers as well. The plugin takes 32 bits.
  const id = Math.floor(Math.random() * 2 ** 31);
  clicks.set(id, onClick ?? (() => undefined));
  const [oldest] = clicks.keys();
  if (clicks.size > KEPT) clicks.delete(oldest!);
  sendNotification({ id, title, body });
}
