// The rows of lists. `moveBetweenRows` is for lists that draw all their rows,
// each of which can have the focus: Up, Down, Home, End, PageUp and PageDown.
// Others draw what is on the screen (`drawnRows`), keep the focus themselves,
// and say with `aria-activedescendant` which row it is on.

const PAGE = 10;

/** Handles `e`, from the list's `onKeyDown`, if it moves between the rows `selector` finds. */
export function moveBetweenRows(e: KeyboardEvent, selector: string): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey) return;
  // With Alt the focus moves without the selection, and here it is the focus alone.
  if (e.altKey && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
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

const ROW = ":is([role=treeitem], [role=option], [role=listitem])";

/**
 * When the row with the focus goes, such as a file that is staged, the next
 * one gets the focus, or else the one before. Keys would lead nowhere
 * otherwise. This is for every list that gives its rows the focus.
 */
export function startRowFocus(): void {
  let row: Element | undefined;
  let list: Element | undefined;
  let rows: HTMLElement[] = [];
  const read = () => void (rows = [...list!.querySelectorAll<HTMLElement>(ROW)]);
  const observer = new MutationObserver(() => {
    if (!row || !list) return;
    if (row.isConnected) return read();
    const index = rows.indexOf(row as HTMLElement);
    const next = [...rows.slice(index + 1), ...rows.slice(0, index).reverse()].find((other) => other.isConnected);
    row = undefined;
    if (document.activeElement === document.body || !document.activeElement) next?.focus();
  });
  window.addEventListener(
    "focusin",
    ({ target }) => {
      observer.disconnect();
      row = (target as Element).closest?.(ROW) ?? undefined;
      list = row?.closest("[data-vim-keys]") ?? undefined;
      if (!list) return void (row = undefined);
      read();
      observer.observe(list, { childList: true, subtree: true });
    },
    true,
  );
  // The user went elsewhere, to nothing that has the focus.
  window.addEventListener("focusout", () => queueMicrotask(() => row?.isConnected && !list?.contains(document.activeElement) && (row = undefined)), true);
}

/** The rows in view, less one to keep the place. */
function pageOf(list: HTMLElement, row: HTMLElement): number {
  const scroller = scrollParent(list);
  if (!scroller || !row.offsetHeight) return PAGE;
  return Math.max(1, Math.floor(scroller.clientHeight / row.offsetHeight) - 1);
}

/**
 * The rows from `first` to before `last`, with their places. The one with the
 * focus is always there: a menu opens at it, and its name is read out.
 */
export function drawnRows<T>(rows: readonly T[], first: number, last: number, focused: number): [index: number, row: T][] {
  const drawn = rows.slice(first, last).map((row, i): [number, T] => [first + i, row]);
  if (focused >= 0 && focused < rows.length && (focused < first || focused >= last)) drawn.push([focused, rows[focused]!]);
  return drawn;
}

/** What the focus is on: a row, also in a list that keeps the focus for itself, or another element. */
export function focusedRow(element: Element | null = document.activeElement): HTMLElement | undefined {
  const id = element?.getAttribute("aria-activedescendant");
  const row = (id && document.getElementById(id)) || element;
  return row instanceof HTMLElement && row !== document.body ? row : undefined;
}

function scrollParent(element: HTMLElement): HTMLElement | undefined {
  for (let e: HTMLElement | null = element; e; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  }
  return undefined;
}
