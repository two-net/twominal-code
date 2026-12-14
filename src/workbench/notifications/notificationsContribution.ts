// Commands and context keys for notifications (SRS ACC-1): the list, the
// toasts in the corner, and the one that has the focus.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { executeCommand, registerCommand } from "../commands";
import { createContextKey } from "../context";
import { notificationCenterVisible, shownToasts } from "./NotificationToasts";
import { notificationList, notifications, type Notification } from "./notifications";

const PLACES = ".notifications-toasts, .notifications-center";

/** What had the focus before it came here. */
let before: Element | null = null;

const focusedNotification = (): Notification | undefined => {
  const id = document.activeElement?.closest("[data-notification]")?.getAttribute("data-notification");
  return notificationList.peek().find((n) => String(n.id) === id);
};

/** Goes to a notification once it is drawn. */
function focusIn(place: string, id?: number): void {
  if (!document.activeElement?.closest(PLACES)) before = document.activeElement;
  requestAnimationFrame(() => {
    const root = document.querySelector(place);
    (root?.querySelector<HTMLElement>(id === undefined ? "[data-notification]" : `[data-notification="${id}"]`) ?? root?.querySelector("button"))?.focus();
  });
}

/** Puts the focus back if it is in what goes away. */
function leave(): void {
  if (!document.activeElement?.closest(PLACES)) return;
  if (before instanceof HTMLElement && before.isConnected && before !== document.body) before.focus();
  else void executeCommand("workbench.action.focusActiveEditorGroup");
}

/** After the focused one is gone, its neighbour has the focus, or else what had it before. */
function closeFocused(close: (n: Notification) => void): void {
  const n = focusedNotification();
  if (!n) return;
  const place = document.activeElement!.closest(PLACES)!;
  const rows = [...place.querySelectorAll("[data-notification]")].map((row) => Number(row.getAttribute("data-notification")));
  const next = rows[rows.indexOf(n.id) + 1] ?? rows[rows.indexOf(n.id) - 1];
  if (next === undefined) leave();
  close(n);
  if (next !== undefined) focusIn(place.matches(".notifications-center") ? ".notifications-center" : ".notifications-toasts", next);
}

export function startNotifications(): void {
  const focus = createContextKey("notificationFocus", false);
  const toasts = createContextKey("notificationToastsVisible", false);
  const center = createContextKey("notificationCenterVisible", false);
  effect(() => toasts.set(shownToasts.value.length > 0));
  effect(() => center.set(notificationCenterVisible.value));
  window.addEventListener("focusin", (e) => focus.set(e.target instanceof Element && !!e.target.closest("[data-notification]")), true);
  window.addEventListener("focusout", () => queueMicrotask(() => focus.set(!!document.activeElement?.closest("[data-notification]"))), true);

  const category = t("Notifications");
  const show = () => {
    notifications.hideAllToasts();
    notificationCenterVisible.value = true;
    focusIn(".notifications-center");
  };
  const hide = () => {
    leave();
    notificationCenterVisible.value = false;
  };
  registerCommand({ id: "notifications.showList", title: t("Show Notifications"), category, run: show });
  registerCommand({ id: "notifications.hideList", title: t("Hide Notifications"), category, precondition: "notificationCenterVisible", run: hide });
  registerCommand({ id: "notifications.toggleList", title: t("Toggle Notifications"), category, run: () => (notificationCenterVisible.peek() ? hide() : show()) });
  registerCommand({ id: "notifications.clearAll", title: t("Clear All Notifications"), category, run: () => notifications.clearAll() });
  registerCommand({
    id: "notifications.hideToasts",
    title: t("Hide Notification Toasts"),
    category,
    precondition: "notificationToastsVisible",
    run: () => {
      leave();
      notifications.hideAllToasts();
    },
  });
  registerCommand({
    id: "notifications.focusToasts",
    title: t("Focus Notification Toast"),
    category,
    precondition: "notificationToastsVisible",
    run: () => focusIn(".notifications-toasts", shownToasts.peek().at(-1)?.id),
  });
  registerCommand({
    id: "notification.clear",
    title: t("Clear Notification"),
    category,
    precondition: "notificationFocus",
    // What still runs goes on, and so does its notification.
    run: () => closeFocused((n) => (n.progress === undefined ? notifications.close(n.id) : notifications.hideToast(n.id))),
  });
  registerCommand({
    id: "notification.acceptPrimaryAction",
    title: t("Accept Notification Primary Action"),
    category,
    precondition: "notificationFocus || notificationToastsVisible",
    run: () => {
      const n = focusedNotification() ?? shownToasts.peek().findLast(({ actions }) => actions.length > 0);
      if (!n?.actions.length) return;
      leave();
      notifications.choose(n);
    },
  });
}
