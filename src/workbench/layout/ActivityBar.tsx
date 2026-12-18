import { plural, t } from "../../base/l10n";
import { services, wishes } from "../accounts/accounts";
import { executeCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { picture } from "../ui/pictures";
import { moveBetweenTabs } from "../ui/tabStrip";
import { updateMenu, updateWaits } from "../update/updateContribution";
import { hideViewContainer, viewContainers, viewContainerVisible } from "../views/views";

/** VS Code's Manage menu, under the gear. Each item is a command, so the palette has it too. */
export const manageMenu = (): ContextMenuItem[] => [
  { label: t("Command Palette..."), command: "workbench.action.showCommands" },
  "-",
  { label: t("Settings"), command: "workbench.action.openSettings" },
  { label: t("Extensions"), command: "workbench.view.extensions" },
  { label: t("Keyboard Shortcuts"), command: "workbench.action.openGlobalKeybindings" },
  { label: t("Snippets"), command: "workbench.action.openSnippets" },
  {
    label: t("Themes"),
    items: [
      { label: t("Color Theme"), command: "workbench.action.selectTheme" },
      { label: t("File Icon Theme"), command: "workbench.action.selectIconTheme" },
      { label: t("Product Icon Theme"), command: "workbench.action.selectProductIconTheme" },
    ],
  },
  ...updateMenu(),
];

/** A picture in the colour of the bar's other icons: only its shape counts, as in VS Code. */
function ShapeIcon({ path }: { path: string }) {
  const address = picture(path).value;
  const image = address && `url("${address}")`;
  return <span class="activitybar-picture" style={image ? { maskImage: image, WebkitMaskImage: image } : undefined} />;
}

export function ActivityBar() {
  // Those in the panel have a tab there.
  const containers = viewContainers.value.filter((container) => container.location?.value !== "panel");
  // Tab stops at what is open, or at the first if nothing is.
  const stop = containers.find(({ id }) => viewContainerVisible(id)) ?? containers[0];
  return (
    <nav class="activitybar" data-part="activitybar" aria-label={t("Active View Switcher")}>
      <ul class="activitybar-items" role="tablist" aria-label={t("Views")} aria-orientation="vertical" onKeyDown={moveBetweenTabs}>
        {containers.map((container) => {
          const key = keybindingLabel(container.id);
          const active = viewContainerVisible(container.id);
          const badge = container.badge?.() ?? 0;
          const title = key ? `${container.title} (${key})` : container.title;
          const label = badge ? `${title} - ${container.badgeLabel?.(badge) ?? plural(badge, "1 pending change", "{0} pending changes")}` : title;
          return (
            <li key={container.id} role="none">
              <button
                class={`activitybar-item${active ? " active" : ""}`}
                role="tab"
                tabIndex={container === stop ? 0 : -1}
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
                {typeof container.icon === "string" ? <Codicon name={container.icon} /> : <ShapeIcon path={container.icon.image} />}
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
        {/* There is nothing to sign in to without extensions that do it. */}
        {(services.value.length > 0 || wishes.value.length > 0) && (
          <li>
            <button class="activitybar-item" title={t("Accounts")} aria-label={wishes.value.length ? t("Accounts - {0} requested", wishes.value.length) : t("Accounts")} aria-haspopup="menu" onClick={() => void executeCommand("workbench.action.showAccountsMenu")}>
              <Codicon name="account" />
              {wishes.value.length > 0 && (
                <span class="activitybar-badge" aria-hidden="true">
                  {wishes.value.length}
                </span>
              )}
            </button>
          </li>
        )}
        <li>
          <button class="activitybar-item" title={t("Manage")} aria-label={updateWaits() ? t("Manage - An update is waiting") : t("Manage")} aria-haspopup="menu" onClick={() => void showContextMenu(manageMenu())}>
            <Codicon name="settings-gear" />
            {updateWaits() && (
              <span class="activitybar-badge" aria-hidden="true">
                1
              </span>
            )}
          </button>
        </li>
      </ul>
    </nav>
  );
}
