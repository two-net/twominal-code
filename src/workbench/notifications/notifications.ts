// Notifications: toasts in the corner and a list behind the status bar bell.
// Also stands in for Monaco's notification service, so messages from the
// editor and the keybinding service (such as "(⌘K) was pressed. Waiting for
// second key of chord...") reach the user.

import { signal } from "@preact/signals";

export type Severity = "info" | "warning" | "error";

export interface NotificationAction {
  label: string;
  run: () => unknown;
}

export interface Notification {
  id: number;
  severity: Severity;
  message: string;
  source?: string;
  actions: NotificationAction[];
  /** Still shown as a toast. */
  toast: boolean;
}

export interface NotifyOptions {
  source?: string;
  actions?: NotificationAction[];
  /** Keep the toast until the user closes it. */
  sticky?: boolean;
}

const TOAST_TIMEOUT = { info: 10_000, warning: 15_000 } as const;

let nextId = 1;

export const notificationList = signal<Notification[]>([]);
/** A transient message in the status bar, e.g. a pending keyboard chord. */
export const statusMessage = signal<string | undefined>(undefined);

function update(id: number, change: Partial<Notification>) {
  notificationList.value = notificationList.value.map((n) => (n.id === id ? { ...n, ...change } : n));
}

export const notifications = {
  notify(severity: Severity, message: string, options: NotifyOptions = {}): number {
    const id = nextId++;
    const entry: Notification = {
      id,
      severity,
      message,
      source: options.source,
      actions: options.actions ?? [],
      toast: true,
    };
    // A repeat of the newest message replaces it instead of stacking.
    const list = notificationList.value.filter(
      (n) => !(n.message === message && n.severity === severity && n.toast),
    );
    notificationList.value = [...list, entry].slice(-50);
    if (severity !== "error" && !options.sticky && entry.actions.length === 0) {
      setTimeout(() => this.hideToast(id), TOAST_TIMEOUT[severity]);
    }
    return id;
  },
  info(message: string, options?: NotifyOptions) {
    return this.notify("info", message, options);
  },
  warn(message: string, options?: NotifyOptions) {
    return this.notify("warning", message, options);
  },
  error(message: string, options?: NotifyOptions) {
    return this.notify("error", message, options);
  },
  hideToast(id: number) {
    update(id, { toast: false });
  },
  hideAllToasts() {
    notificationList.value = notificationList.value.map((n) => ({ ...n, toast: false }));
  },
  close(id: number) {
    notificationList.value = notificationList.value.filter((n) => n.id !== id);
  },
  clearAll() {
    notificationList.value = [];
  },
  /** Shows a status bar message until the returned function is called. */
  status(message: string, hideAfter?: number): () => void {
    statusMessage.value = message;
    const close = () => {
      if (statusMessage.value === message) statusMessage.value = undefined;
    };
    if (hideAfter) setTimeout(close, hideAfter);
    return close;
  },
};

// Monaco's Severity values.
const MONACO_SEVERITY: Record<number, Severity> = { 0: "info", 1: "info", 2: "warning", 3: "error" };

interface MonacoNotification {
  severity: number;
  message: string | Error;
  source?: string | { label: string };
}

interface MonacoChoice {
  label: string;
  run: () => void;
}

function text(message: string | Error): string {
  return message instanceof Error ? message.message : String(message);
}

const handle = (id: number) => ({
  close: () => notifications.close(id),
  updateMessage: () => {},
  updateSeverity: () => {},
  updateActions: () => {},
  progress: { infinite() {}, total() {}, worked() {}, done() {} },
  onDidClose: () => ({ dispose() {} }),
  onDidChangeVisibility: () => ({ dispose() {} }),
});

/** Implements the part of VS Code's INotificationService Monaco calls. */
export const monacoNotificationBridge = {
  info: (message: string) => handle(notifications.info(text(message))),
  warn: (message: string) => handle(notifications.warn(text(message))),
  error: (message: string | Error) => handle(notifications.error(text(message))),
  notify: (n: MonacoNotification) =>
    handle(
      notifications.notify(MONACO_SEVERITY[n.severity] ?? "info", text(n.message), {
        source: typeof n.source === "string" ? n.source : n.source?.label,
      }),
    ),
  prompt: (severity: number, message: string, choices: MonacoChoice[]) =>
    handle(
      notifications.notify(MONACO_SEVERITY[severity] ?? "info", message, {
        actions: choices.map((c) => ({ label: c.label, run: c.run })),
      }),
    ),
  status: (message: string | Error, options?: { hideAfter?: number }) => {
    const close = notifications.status(text(message), options?.hideAfter);
    return { close, dispose: close };
  },
};
