import { executeCommand } from "../commands";
import { IconLabel } from "../ui/labels";
import { notificationList, statusMessage } from "../notifications/notifications";
import { statusbarItems, type StatusbarItem } from "../statusbar/statusbar";
import { themeColor } from "../themes/themeService";
import { hover } from "../ui/hover";
import { Codicon } from "../ui/labels";
import { notificationCenterVisible } from "../notifications/NotificationToasts";

function Item({ item }: { item: StatusbarItem }) {
  // Not by its colour alone.
  const sign = (item.kind === "warning" || item.kind === "error") && !item.text.includes("$(") ? item.kind : undefined;
  const content = (
    <>
      {sign && <Codicon name={sign} />}
      <IconLabel text={item.text} />
    </>
  );
  const cls = `statusbar-item${item.kind && item.kind !== "standard" ? ` ${item.kind}` : ""}`;
  const color = typeof item.color === "object" ? themeColor(item.color.id) : item.color;
  const style = color ? { color } : undefined;
  // A short text needs no box of its own.
  const { tooltip } = item;
  const told = typeof tooltip === "object" ? hover(() => item.tooltip) : { title: tooltip };
  if (!item.command) {
    return (
      // What it tells is to be had with the keyboard, too.
      <span class={cls} {...told} role="note" tabIndex={tooltip ? 0 : undefined} aria-label={item.label} style={style}>
        {content}
      </span>
    );
  }
  return (
    <button class={cls} {...told} aria-label={item.label} style={style} onClick={() => void executeCommand(item.command!, ...(item.args ?? []))}>
      {content}
    </button>
  );
}

export function StatusBar() {
  const items = statusbarItems.value;
  const side = (alignment: "left" | "right") =>
    items.filter((i) => i.alignment === alignment).sort((a, b) => b.priority - a.priority);
  const unread = notificationList.value.length;
  return (
    <footer class="statusbar" data-part="statusbar">
      <div class="statusbar-left">
        {side("left").map((item) => (
          <Item key={item.id} item={item} />
        ))}
        {statusMessage.value && <span class="statusbar-item statusbar-message">
            <IconLabel text={statusMessage.value} />
          </span>}
      </div>
      <div class="statusbar-right">
        {side("right").map((item) => (
          <Item key={item.id} item={item} />
        ))}
        <button
          class="statusbar-item"
          title={unread ? `${unread} notification${unread === 1 ? "" : "s"}` : "No notifications"}
          aria-expanded={notificationCenterVisible.value}
          onClick={() => void executeCommand("notifications.toggleList")}
        >
          <Codicon name={unread ? "bell-dot" : "bell"} />
        </button>
      </div>
    </footer>
  );
}
