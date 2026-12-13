// What rows of tabs have in common: if there is not room for all, they can
// be scrolled, and the one that is chosen is always to be seen.

import type { RefObject } from "preact";
import { useEffect } from "preact/hooks";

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
