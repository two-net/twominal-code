import { useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { Codicon } from "../ui/labels";
import { useGlide, usePresence } from "../ui/motion";
import { notificationList, notifications, type Notification } from "./notifications";

export const notificationCenterVisible = signal(false);

const ICON = { info: "info", warning: "warning", error: "error" } as const;

const HIDDEN = { translate: "0 12px", opacity: 0 };

function Entry({ n, inCenter, element }: { n: Notification; inCenter: boolean; element?: (element: HTMLElement | null) => void }) {
  return (
    <div
      ref={element}
      class={`notification ${n.severity}`}
      role={n.severity === "error" ? "alert" : "status"}
    >
      <Codicon name={ICON[n.severity]} class="notification-icon" />
      <div class="notification-body">
        <div class="notification-message">{n.message}</div>
        {n.source && <div class="notification-source">Source: {n.source}</div>}
        {n.progress !== undefined && (
          <div class={`notification-progress${n.progress === "running" ? " running" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={n.progress === "running" ? undefined : n.progress}>
            <span style={n.progress === "running" ? undefined : { width: `${n.progress}%` }} />
          </div>
        )}
        {n.actions.length > 0 && (
          <div class="notification-actions">
            {n.actions.map((action) => (
              <button
                class="button"
                onClick={() => {
                  // What was chosen counts before that the notification is gone.
                  void action.run();
                  notifications.close(n.id);
                }}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        class="action-button"
        title={inCenter ? "Clear Notification" : "Hide"}
        onClick={() => (inCenter && n.progress === undefined ? notifications.close(n.id) : notifications.hideToast(n.id))}
      >
        <Codicon name="close" />
      </button>
    </div>
  );
}

export function Notifications() {
  const list = notificationList.value;
  const inCenter = notificationCenterVisible.value;
  const container = useRef<HTMLDivElement>(null);
  const shown = inCenter ? [] : list.filter((n) => n.toast).slice(-3);
  const toasts = usePresence(shown, (n) => n.id, HIDDEN);
  useGlide(container, shown.map((n) => n.id).join());
  const centers = usePresence(inCenter ? ["center"] : [], String, HIDDEN);
  return (
    <>
      <div class="notifications-toasts" ref={container}>
        {toasts.map(({ key, item, ref }) => (
          <Entry key={key} n={item} inCenter={false} element={ref} />
        ))}
      </div>
      {centers.map(({ key, ref }) => (
        <div key={key} ref={ref} class="notifications-center" aria-label="Notifications">
          <header class="notifications-header">
            <span>{list.length ? "Notifications" : "No New Notifications"}</span>
            <div class="part-actions">
              <button class="action-button" title="Clear All Notifications" onClick={() => notifications.clearAll()}>
                <Codicon name="clear-all" />
              </button>
              <button class="action-button" title="Hide Notifications" onClick={() => (notificationCenterVisible.value = false)}>
                <Codicon name="chevron-down" />
              </button>
            </div>
          </header>
          <div class="notifications-list">
            {[...list].reverse().map((n) => (
              <Entry key={n.id} n={n} inCenter />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
