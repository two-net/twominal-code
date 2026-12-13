// Says that a task which took long is done, to a user who is in another
// program (SRS §4.4).

import { settingValue } from "../config/settingValue";
import { notifyOutside } from "../notifications/systemNotifications";
import { workspaceName } from "../workspace";

export const NOTIFY_SETTING = "task.notifyWindowOnTaskCompletion";

/** As VS Code writes it: "45s", "2m", "2m 5s". */
export function durationText(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const [minutes, seconds] = [Math.floor(total / 60), total % 60];
  return [minutes && `${minutes}m`, (seconds || !minutes) && `${seconds}s`].filter(Boolean).join(" ");
}

/** `threshold` in ms: -1 is never, 0 is always. */
export const isWorthSaying = (ms: number, threshold: number): boolean => threshold !== -1 && ms >= threshold;

/** `code`: how the program ended; none for a task that goes on in the background. */
export function taskFinished(label: string, ms: number, code: number | undefined, show: () => void): void {
  if (!isWorthSaying(ms, settingValue(NOTIFY_SETTING, 60_000))) return;
  const body = code ? `It ended with exit code ${code}.` : (workspaceName() ?? "");
  void notifyOutside(`Task "${label}" finished in ${durationText(ms)}.`, body, show).catch(() => undefined);
}
