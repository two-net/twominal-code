import { useEffect, useRef } from "preact/hooks";
import { computed, signal } from "@preact/signals";
import { t } from "../../base/l10n";
import { announce } from "../accessibility/announce";
import { executeCommand } from "../commands";
import { Codicon } from "../ui/labels";
import { useGlide, usePresence } from "../ui/motion";
import { moveBetweenRows } from "../ui/rowKeys";
import { notificationList, notifications, type Notification } from "./notifications";

export const notificationCenterVisible = signal(false);
/** Those in the corner, the newest last. */
export const shownToasts = computed(() => (notificationCenterVisible.value ? [] : notificationList.value.filter((n) => n.toast).slice(-3)));

const ICON = { info: "info", warning: "warning", error: "error" } as const;

const HIDDEN = { translate: "0 12px", opacity: 0 };

const SEVERITY = { info: t("Info"), warning: t("Warning"), error: t("Error") } as const;
const spoken = (n: Notification) => [`${SEVERITY[n.severity]}: ${n.message}`, n.source && t("Source: {0}", n.source)].filter(Boolean).join(", ");

/** Says each new one once, also while the list of them is open. */
function useSpoken(list: readonly Notification[]): void {
  const last = useRef(list.at(-1)?.id ?? 0);
  useEffect(() => {
    for (const n of list) {
      if (n.id <= last.current) continue;
      const answers = n.actions.map(({ label }) => label).join(", ");
      announce(answers ? `${spoken(n)}. ${answers}` : spoken(n), { urgent: n.severity === "error" });
    }
    last.current = Math.max(last.current, list.at(-1)?.id ?? 0);
  }, [list]);
}

function Entry({ n, inCenter, element }: { n: Notification; inCenter: boolean; element?: (element: HTMLElement | null) => void }) {
  return (
    <div
      ref={element}
      class={`notification ${n.severity}`}
      data-notification={n.id}
      tabIndex={0}
      role="listitem"
      aria-label={spoken(n)}
    >
      <Codicon name={ICON[n.severity]} class="notification-icon" />
      <div class="notification-body">
        <div class="notification-message">{n.message}</div>
        {n.source && <div class="notification-source">{t("Source: {0}", n.source)}</div>}
        {n.progress !== undefined && (
          <div class={`notification-progress${n.progress === "running" ? " running" : ""}`} role="progressbar" aria-label={n.message} aria-valuemin={0} aria-valuemax={100} aria-valuenow={n.progress === "running" ? undefined : n.progress}>
            <span style={n.progress === "running" ? undefined : { width: `${n.progress}%` }} />
          </div>
        )}
        {n.actions.length > 0 && (
          <div class="notification-actions">
            {n.actions.map((action) => (
              <button
                class="button"
                onClick={() => notifications.choose(n, action)}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        class="action-button"
        title={inCenter ? t("Clear Notification") : t("Hide")}
        aria-label={inCenter ? t("Clear Notification") : t("Hide")}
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
  useSpoken(list);
  const container = useRef<HTMLDivElement>(null);
  const shown = shownToasts.value;
  const toasts = usePresence(shown, (n) => n.id, HIDDEN);
  useGlide(container, shown.map((n) => n.id).join());
  const centers = usePresence(inCenter ? ["center"] : [], String, HIDDEN);
  return (
    <>
      <div class="notifications-toasts" ref={container} role="list" aria-label={t("New notifications")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".notification")}>
        {toasts.map(({ key, item, ref }) => (
          <Entry key={key} n={item} inCenter={false} element={ref} />
        ))}
      </div>
      {centers.map(({ key, ref }) => (
        <div key={key} ref={ref} class="notifications-center" role="dialog" aria-label={t("Notifications")}>
          {/* No "header": outside of a section that is a banner, and the window has one, the title bar. */}
          <div class="notifications-header">
            <span>{list.length ? t("Notifications") : t("No New Notifications")}</span>
            <div class="part-actions">
              <button class="action-button" title={t("Clear All Notifications")} onClick={() => void executeCommand("notifications.clearAll")}>
                <Codicon name="clear-all" />
              </button>
              <button class="action-button" title={t("Hide Notifications")} onClick={() => void executeCommand("notifications.hideList")}>
                <Codicon name="chevron-down" />
              </button>
            </div>
          </div>
          <div class="notifications-list" role="list" aria-label={t("Notifications")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".notification")}>
            {[...list].reverse().map((n) => (
              <Entry key={n.id} n={n} inCenter />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
