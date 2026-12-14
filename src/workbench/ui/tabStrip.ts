// What rows of tabs have in common: if there is not room for all, they can
// be scrolled, and the one that is chosen is always to be seen. The arrow
// keys go from one to the next.

import type { RefObject } from "preact";
import { useEffect } from "preact/hooks";
import { rowId } from "./rowKeys";

/** Says which tab shows what: for a tab, and for what is beneath the tabs while it is the open one. */
export const tabProps = (strip: string, id: string, open: boolean) => ({ role: "tab", id: rowId(`${strip}-tab`, id), tabIndex: open ? 0 : -1, "aria-selected": open, "aria-controls": open ? `${strip}-content` : undefined }) as const;
export const tabContentProps = (strip: string, id: string) => ({ role: "tabpanel", id: `${strip}-content`, "aria-labelledby": rowId(`${strip}-tab`, id) }) as const;

/** Keeps the chosen tab in view, also when there is less room. `now` says what is chosen, and among how many. */
export function useActiveInView(strip: RefObject<HTMLElement | null>, now: string): void {
  useEffect(() => {
    const element = strip.current;
    if (!element) return undefined;
    const show = () => element.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    show();
    const sizes = new ResizeObserver(show);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [now]);
}

/** For `onWheel`: a vertical wheel scrolls the tabs sideways. */
export function scrollSideways(e: WheelEvent & { currentTarget: HTMLElement }): void {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
}

/**
 * For `onKeyDown` of a tablist: the arrows, Home and End move the focus
 * between its tabs, and Enter or Space opens the one with the focus. Only the
 * tab that is open can be reached with Tab, so give the others `tabIndex={-1}`.
 */
export function moveBetweenTabs(e: KeyboardEvent & { currentTarget: HTMLElement }): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const index = tabs.indexOf(e.target as HTMLElement);
  if (index < 0) return;
  const [back, on] = e.currentTarget.getAttribute("aria-orientation") === "vertical" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  const next = e.key === back ? index - 1 + tabs.length : e.key === on ? index + 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : undefined;
  if (next === undefined) return;
  e.preventDefault();
  const tab = tabs[next % tabs.length]!;
  tab.focus();
  tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
