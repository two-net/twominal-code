import { executeCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { Codicon } from "../ui/labels";
import { hideViewContainer, viewContainers, viewContainerVisible } from "../views/views";

export function ActivityBar() {
  return (
    <nav class="activitybar" data-part="activitybar" aria-label="Active View Switcher">
      <ul class="activitybar-items" role="tablist" aria-orientation="vertical">
        {/* Those in the panel have a tab there. */}
        {viewContainers.value.filter((container) => container.location?.value !== "panel").map((container) => {
          const key = keybindingLabel(container.id);
          const active = viewContainerVisible(container.id);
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
                  if (active) hideViewContainer(container.id);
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
