import { executeCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { Codicon } from "../ui/labels";
import { viewContainers } from "../views/views";
import { layout } from "./layout";

export function ActivityBar() {
  const activeId = layout.sideBarVisible.value ? layout.activeViewContainer.value : undefined;
  return (
    <nav class="activitybar" data-part="activitybar" aria-label="Active View Switcher">
      <ul class="activitybar-items" role="tablist" aria-orientation="vertical">
        {viewContainers.value.map((container) => {
          const key = keybindingLabel(container.id);
          const active = container.id === activeId;
          const badge = container.badge?.() ?? 0;
          const title = key ? `${container.title} (${key})` : container.title;
          const label = badge ? `${title} - ${container.badgeLabel?.(badge) ?? `${badge} pending change${badge === 1 ? "" : "s"}`}` : title;
          return (
            <li key={container.id}>
              <button
                class={`activitybar-item${active ? " active" : ""}`}
                role="tab"
                aria-selected={active}
                title={label}
                // Named explicitly: the badge's number would otherwise be the whole accessible name.
                aria-label={label}
                onClick={() => {
                  // Clicking the active container hides the side bar, as in VS Code.
                  if (active) layout.sideBarVisible.value = false;
                  else void executeCommand(container.id);
                }}
              >
                <Codicon name={container.icon} />
                {badge > 0 && (
                  <span class="activitybar-badge" aria-hidden="true">
                    {badge > 999 ? "1k+" : badge}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <ul class="activitybar-items activitybar-global">
        <li>
          <button class="activitybar-item" title="Show All Commands" onClick={() => void executeCommand("workbench.action.showCommands")}>
            <Codicon name="settings-gear" />
          </button>
        </li>
      </ul>
    </nav>
  );
}
