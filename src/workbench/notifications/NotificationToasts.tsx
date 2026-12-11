import { signal } from "@preact/signals";
import { Codicon } from "../ui/labels";
import { notificationList, notifications, type Notification } from "./notifications";

export const notificationCenterVisible = signal(false);

const ICON = { info: "info", warning: "warning", error: "error" } as const;

function Entry({ n, inCenter }: { n: Notification; inCenter: boolean }) {
  return (
    <div class={`notification ${n.severity}`} role={n.severity === "error" ? "alert" : "status"}>
      <Codicon name={ICON[n.severity]} class="notification-icon" />
      <div class="notification-body">
        <div class="notification-message">{n.message}</div>
        {n.source && <div class="notification-source">Source: {n.source}</div>}
        {n.actions.length > 0 && (
          <div class="notification-actions">
            {n.actions.map((action) => (
              <button
                class="button"
                onClick={() => {
                  notifications.close(n.id);
                  void action.run();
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
        onClick={() => (inCenter ? notifications.close(n.id) : notifications.hideToast(n.id))}
      >
        <Codicon name="close" />
      </button>
    </div>
  );
}

export function Notifications() {
  const list = notificationList.value;
  if (notificationCenterVisible.value) {
    return (
      <div class="notifications-center" aria-label="Notifications">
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
    );
  }
  const toasts = list.filter((n) => n.toast).slice(-3);
  return (
    <div class="notifications-toasts">
      {toasts.map((n) => (
        <Entry key={n.id} n={n} inCenter={false} />
      ))}
    </div>
  );
}
