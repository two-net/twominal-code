// The part of a toolbar that a menu fills (SRS EXT-5): what is in its group
// "navigation" as buttons, the rest behind "More Actions...".

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo } from "preact/hooks";
import type { IContextKeyService } from "monaco-editor/platform/contextkey/common/contextkey";
import { t } from "../../base/l10n";
import { executeCommand, type CommandIcon as Icon } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { asContextMenu, contextMenu, followContext, inGroup, menuItems, menusVersion, type MenuContext, type ResolvedItem } from "../menus";
import { activeTheme } from "../themes/themeService";
import { showContextMenu, type ContextMenuItem } from "./contextMenu";
import { Codicon } from "./labels";
import { picture } from "./pictures";

export function CommandIcon({ icon, class: extra }: { icon: Icon; class?: string }) {
  if (typeof icon === "string") return <Codicon name={icon} class={extra} />;
  const { type } = activeTheme.value;
  const address = picture(type === "light" || type === "hcLight" ? icon.light : icon.dark).value;
  return <span class={`command-icon${extra ? ` ${extra}` : ""}`}>{address && <img src={address} alt="" draggable={false} />}</span>;
}

/** Draws the component again when its menus may have changed. `base` is the context they are in, if it is not the window's. */
export function useMenus(base: IContextKeyService | undefined): void {
  void menusVersion.value;
  const own = useMemo(() => signal(0), []);
  void own.value;
  useEffect(() => {
    if (!base) return;
    let gone = false;
    let waits = false;
    // Keys change one by one, often several in a row.
    const follow = followContext(base, () => {
      if (waits) return;
      waits = true;
      queueMicrotask(() => {
        waits = false;
        if (!gone) own.value++;
      });
    });
    return () => {
      gone = true;
      follow.dispose();
    };
  }, [base]);
}

function Action({ item, args }: { item: ResolvedItem; args: readonly unknown[] }) {
  const key = item.command && keybindingLabel(item.command);
  return (
    <button
      type="button"
      class={`action-button${item.icon ? "" : " labelled"}${item.checked ? " checked" : ""}`}
      title={key ? `${item.label} (${key})` : item.label}
      aria-label={item.label}
      aria-haspopup={item.items ? "menu" : undefined}
      aria-pressed={item.checked}
      disabled={!item.enabled}
      onClick={(e) => {
        e.stopPropagation();
        if (item.items) void showContextMenu(asContextMenu(item.items, args));
        else void executeCommand((e.altKey && item.alt) || item.command!, ...args);
      }}
    >
      {item.icon ? <CommandIcon icon={item.icon} /> : item.label}
    </button>
  );
}

export interface MenuActionsProps {
  menu: string;
  context?: MenuContext;
  base?: IContextKeyService;
  /** What the commands are given. */
  args?: readonly unknown[];
  /** The toolbar's own items behind "More Actions...". */
  more?: () => ContextMenuItem[];
  /** The toolbar has a menu of its own for the rest. */
  hideMore?: boolean;
  /** The group whose items are buttons, if it is not "navigation": "inline" in rows. */
  shown?: string;
  /** The toolbar's own buttons, after those of extensions. */
  children?: ComponentChildren;
}

export function MenuActions({ menu, context, base, args = [], more, hideMore, shown = "navigation", children }: MenuActionsProps) {
  useMenus(base);
  const items = menuItems(menu, context, base);
  const rest = items.some((item) => !inGroup(item.group, shown));
  return (
    <>
      {items
        .filter((item) => inGroup(item.group, shown))
        .map((item, i) => (
          <Action key={`${i}:${item.command ?? item.label}`} item={item} args={args} />
        ))}
      {children}
      {!hideMore && (more || (rest && shown === "navigation")) && (
        <button
          type="button"
          class="action-button"
          title={t("More Actions...")}
          aria-label={t("More Actions")}
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            const hidden = contextMenu(menu, more?.() ?? [], { context, base, args, without: shown });
            void showContextMenu(hidden);
          }}
        >
          <Codicon name="ellipsis" />
        </button>
      )}
    </>
  );
}

/** Commands to run or debug the file of an editor: the first as a button, all of them in its menu. */
export function RunActions({ menu, context, base, args = [] }: Pick<MenuActionsProps, "menu" | "context" | "base" | "args">) {
  useMenus(base);
  const items = menuItems(menu, context, base);
  if (!items.length) return null;
  const first = items[0]!;
  return (
    <>
      <Action item={{ ...first, icon: first.icon ?? "play" }} args={args} />
      {items.length > 1 && (
        <button type="button" class="action-button narrow" title={t("Run or Debug...")} aria-label={t("Run or Debug...")} aria-haspopup="menu" onClick={() => void showContextMenu(asContextMenu(items, args))}>
          <Codicon name="chevron-down" />
        </button>
      )}
    </>
  );
}
