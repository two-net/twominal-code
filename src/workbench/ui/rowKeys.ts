// Moving the focus between rows that can each be focused, for lists that
// draw all their rows: Up, Down, Home, End, PageUp and PageDown.

const PAGE = 10;

/** Handles `e`, from the list's `onKeyDown`, if it moves between the rows `selector` finds. */
export function moveBetweenRows(e: KeyboardEvent, selector: string): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const list = e.currentTarget as HTMLElement;
  const rows = [...list.querySelectorAll<HTMLElement>(selector)];
  const index = rows.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  const last = rows.length - 1;
  let next: number;
  switch (e.key) {
    case "ArrowDown":
      next = index + 1;
      break;
    case "ArrowUp":
      next = index - 1;
      break;
    case "PageDown":
      next = index + pageOf(list, rows[index]);
      break;
    case "PageUp":
      next = index - pageOf(list, rows[index]);
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = last;
      break;
    default:
      return;
  }
  e.preventDefault();
  rows[Math.max(0, Math.min(last, next))].focus();
}

/** The rows in view, less one to keep the place. */
function pageOf(list: HTMLElement, row: HTMLElement): number {
  const scroller = scrollParent(list);
  if (!scroller || !row.offsetHeight) return PAGE;
  return Math.max(1, Math.floor(scroller.clientHeight / row.offsetHeight) - 1);
}

function scrollParent(element: HTMLElement): HTMLElement | undefined {
  for (let e: HTMLElement | null = element; e; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  }
  return undefined;
}
