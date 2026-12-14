// The quick input: the box at the top of the window behind the command
// palette, quick open, go to line and every other picker.
//
// - `pick()` shows a list the quick input filters itself.
// - `input()` asks for a line of text.
// - `show(value)` opens quick access, where the text's prefix picks a
//   provider: ">" commands, ":" line, "@" symbol, "?" help, "" files.

import { batch, effect, signal, untracked, type Signal } from "@preact/signals";
import { fuzzyMatch, type Range } from "../../base/filters";
import { t } from "../../base/l10n";
import type { ItemIcon } from "../ui/FileIcon";

export interface QuickInputButton {
  icon: ItemIcon;
  tooltip?: string;
  /** Where one of the whole input is: beside its title (default), beneath it, or in the box. */
  location?: "title" | "inline" | "input";
  /** A button that stays pressed. */
  checked?: boolean;
  run(): void;
}

export interface QuickPickItem {
  label: string;
  description?: string;
  detail?: string;
  icon?: ItemIcon;
  /** Right-aligned text, e.g. a keybinding. */
  keybinding?: string;
  /** Highlights from a provider that matched the filter itself. */
  highlights?: { label?: Range[]; description?: Range[] };
  /** Draws a separator above this item, with this label. */
  separator?: string;
  /** It stays in the list, whatever is typed. */
  alwaysShow?: boolean;
  /** Shown at the end of its row. */
  buttons?: readonly QuickInputButton[];
}

/** What can be another while the quick input is open: an extension's is. */
export interface QuickInputLook {
  title?: string;
  placeholder?: string;
  prompt?: string;
  password?: boolean;
  enabled: boolean;
  /** It stays when the keyboard focus goes elsewhere. */
  ignoreFocusOut: boolean;
  buttons: readonly QuickInputButton[];
  /** How bad it is what `validation` says. */
  severity?: "info" | "warning" | "error";
}

export interface QuickInputSession {
  kind: "pick" | "input";
  title?: string;
  placeholder?: string;
  /** Under the box, in input mode. */
  prompt?: string;
  password?: boolean;
  value: Signal<string>;
  items: Signal<QuickPickItem[]>;
  /** The row that the arrow keys are at, or -1: none yet. */
  active: Signal<number>;
  busy: Signal<boolean>;
  validation: Signal<string | undefined>;
  /** Select the whole value when the box opens, or a part of it. */
  selectValue?: boolean | readonly [number, number];
  /** Takes the place of the fields with the same names. */
  look?: Signal<QuickInputLook>;
  /** Several can be chosen: those that are. */
  checked?: Signal<ReadonlySet<QuickPickItem>>;
  onValueChange(value: string): void;
  /** Called with the first one, too, once there is one. */
  onActiveChange(item: QuickPickItem | undefined): void;
  onAccept(item: QuickPickItem | undefined, options: { sideways: boolean }): void;
  onHide(): void;
  /** An extension opened it, and may also accept it. */
  ofExtension?: true;
  /** For quick access: the prefix of the provider showing. */
  accessPrefix?: () => string | undefined;
}

export interface QuickAccessProvider {
  prefix: string;
  placeholder: string;
  /** Shown by the "?" provider. */
  help?: string;
  provide(filter: string, token: CancellationToken): QuickPickItem[] | Promise<QuickPickItem[]>;
  accept(item: QuickPickItem, options: { sideways: boolean }): void;
  /** Called as the selection moves, e.g. to preview a line. */
  onActive?(item: QuickPickItem | undefined): void;
  /** Called when the quick input closes without accepting. */
  onCancel?(): void;
}

export interface CancellationToken {
  readonly cancelled: boolean;
}

export const currentQuickInput = signal<QuickInputSession | undefined>(undefined);

const providers: QuickAccessProvider[] = [];

export function registerQuickAccessProvider(provider: QuickAccessProvider): void {
  const index = providers.findIndex((p) => p.prefix === provider.prefix);
  if (index >= 0) providers.splice(index, 1);
  providers.push(provider);
  // Longest prefix first, so ">" wins over "".
  providers.sort((a, b) => b.prefix.length - a.prefix.length);
}

export function quickAccessProviders(): readonly QuickAccessProvider[] {
  return providers;
}

function providerFor(value: string): QuickAccessProvider | undefined {
  return providers.find((p) => value.startsWith(p.prefix));
}

let restoreFocus: HTMLElement | null = null;
let focusContext = (): Record<string, unknown> => ({});
/** Says how to read the context keys about the focus. */
export function setFocusContext(read: typeof focusContext): void {
  focusContext = read;
}
/** They, as they were before the quick input took the focus. */
let focusBefore: Record<string, unknown> = {};
/** For what is about the place the user came from, and goes back to: the commands in the palette. */
export const contextBeforeQuickInput = (): Readonly<Record<string, unknown>> => (currentQuickInput.peek() ? focusBefore : {});
let stopFollowing: (() => void) | undefined;

/** Shows a session in place of the one that is open. */
export function openQuickInput(session: QuickInputSession): void {
  currentQuickInput.value?.onHide();
  if (!currentQuickInput.value) {
    restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusBefore = focusContext();
  }
  stopFollowing?.();
  currentQuickInput.value = session;
  stopFollowing = effect(() => {
    const item = session.items.value[session.active.value];
    untracked(() => session.onActiveChange(item));
  });
}

/** Says yes to what is there, as Enter does. */
export function acceptQuickInput(options: { sideways: boolean } = { sideways: false }): void {
  const session = currentQuickInput.peek();
  if (!session || session.look?.peek().enabled === false) return;
  session.onAccept(session.kind === "input" ? undefined : session.items.peek()[session.active.peek()], options);
}

/** Checks or unchecks rows of a list of which several can be chosen. */
export function checkItems(session: QuickInputSession, items: readonly QuickPickItem[], on: boolean): void {
  if (!session.checked) return;
  const next = new Set(session.checked.peek());
  for (const item of items) next[on ? "add" : "delete"](originalItem(item));
  session.checked.value = next;
}

/** The row to check or uncheck is the active one, if no other is given. */
export function toggleItem(session = currentQuickInput.peek(), item = session?.items.peek()[session.active.peek()]): void {
  if (session?.checked && item) checkItems(session, [item], !session.checked.peek().has(originalItem(item)));
}

/** Closes the quick input. `refocus`: return focus where it was. */
export function hideQuickInput(refocus = true): void {
  const session = currentQuickInput.value;
  if (!session) return;
  stopFollowing?.();
  stopFollowing = undefined;
  currentQuickInput.value = undefined;
  session.onHide();
  if (refocus && restoreFocus?.isConnected) restoreFocus.focus();
  restoreFocus = null;
}

/** Filtered copies carry highlights; this finds the item they were made from. */
const originals = new WeakMap<QuickPickItem, QuickPickItem>();

export function originalItem<T extends QuickPickItem>(item: QuickPickItem): T {
  return (originals.get(item) ?? item) as T;
}

/** Filters and orders items for `filter`, keeping separators only when unfiltered. */
export function filterItems<T extends QuickPickItem>(
  items: readonly T[],
  filter: string,
  options: { matchOnDescription?: boolean; matchOnDetail?: boolean; sort?: boolean } = {},
): T[] {
  if (!filter.trim()) return [...items];
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const label = fuzzyMatch(filter, item.label);
    const description =
      options.matchOnDescription && item.description ? fuzzyMatch(filter, item.description) : undefined;
    const detail = options.matchOnDetail && item.detail ? fuzzyMatch(filter, item.detail) : undefined;
    if (!label && !description && !detail && !item.alwaysShow) return;
    const score = Math.max(label?.score ?? -1, (description?.score ?? -1) - 50, (detail?.score ?? -1) - 100);
    const copy: T = {
      ...item,
      separator: undefined,
      highlights: { label: label?.ranges, description: description?.ranges },
    };
    originals.set(copy, originalItem(item));
    scored.push({ item: copy, score, index });
  });
  if (options.sort !== false) scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.item);
}

export interface PickOptions<T> {
  title?: string;
  placeholder?: string;
  matchOnDescription?: boolean;
  matchOnDetail?: boolean;
  /** Keep the given order when filtering instead of sorting by match quality. */
  keepOrder?: boolean;
  activeItem?: T;
  value?: string;
  onActive?(item: T | undefined): void;
}

export const quickInput = {
  /** Shows items to choose from. Resolves with the chosen one, or undefined. */
  pick<T extends QuickPickItem>(items: readonly T[] | Promise<readonly T[]>, options: PickOptions<T> = {}): Promise<T | undefined> {
    return new Promise((resolve) => {
      let all: readonly T[] = [];
      let done = false;
      const session: QuickInputSession = {
        kind: "pick",
        title: options.title,
        placeholder: options.placeholder,
        value: signal(options.value ?? ""),
        items: signal([]),
        active: signal(0),
        busy: signal(true),
        validation: signal(undefined),
        onValueChange: (value) => {
          batch(() => {
            session.value.value = value;
            session.items.value = filterItems(all, value, {
              matchOnDescription: options.matchOnDescription,
              matchOnDetail: options.matchOnDetail,
              sort: !options.keepOrder,
            });
            session.active.value = 0;
          });
        },
        onActiveChange: (item) => options.onActive?.(item as T | undefined),
        onAccept: (item) => {
          if (!item) return;
          done = true;
          hideQuickInput();
          resolve(originalItem<T>(item));
        },
        onHide: () => {
          if (!done) {
            done = true;
            resolve(undefined);
          }
        },
      };
      openQuickInput(session);
      Promise.resolve(items).then((resolved) => {
        all = resolved;
        session.busy.value = false;
        session.onValueChange(session.value.value);
        if (options.activeItem) {
          const index = session.items.value.findIndex((i) => i.label === options.activeItem!.label);
          if (index >= 0) session.active.value = index;
        }
      });
    });
  },

  /** Shows items of which any number can be chosen. Undefined when cancelled. */
  pickMany<T extends QuickPickItem>(items: readonly T[], options: Pick<PickOptions<T>, "title" | "placeholder" | "matchOnDescription"> & { checked: readonly T[] }): Promise<T[] | undefined> {
    return new Promise((resolve) => {
      const checked = signal<ReadonlySet<QuickPickItem>>(new Set(options.checked));
      let chosen: T[] | undefined;
      const session: QuickInputSession = {
        kind: "pick",
        title: options.title,
        placeholder: options.placeholder,
        value: signal(""),
        items: signal([...items]),
        active: signal(0),
        busy: signal(false),
        validation: signal(undefined),
        checked,
        onValueChange: (value) => {
          session.value.value = value;
          session.items.value = filterItems(items, value, { matchOnDescription: options.matchOnDescription });
          session.active.value = 0;
        },
        onActiveChange: () => {},
        onAccept: () => {
          // In the list are copies while it is filtered.
          const now = new Set([...checked.value].map(originalItem));
          chosen = items.filter((item) => now.has(item));
          hideQuickInput();
        },
        onHide: () => resolve(chosen),
      };
      openQuickInput(session);
    });
  },

  /** Asks for text. Resolves with it, or undefined when cancelled. */
  input(options: {
    title?: string;
    prompt?: string;
    placeholder?: string;
    value?: string;
    password?: boolean;
    validate?: (value: string) => string | undefined;
  } = {}): Promise<string | undefined> {
    return new Promise((resolve) => {
      let done = false;
      const session: QuickInputSession = {
        kind: "input",
        title: options.title,
        prompt: options.prompt ?? t("Press 'Enter' to confirm or 'Escape' to cancel"),
        placeholder: options.placeholder,
        password: options.password,
        value: signal(options.value ?? ""),
        items: signal([]),
        active: signal(0),
        busy: signal(false),
        validation: signal(options.validate?.(options.value ?? "")),
        selectValue: true,
        onValueChange: (value) => {
          session.value.value = value;
          session.validation.value = options.validate?.(value);
        },
        onActiveChange: () => {},
        onAccept: () => {
          if (session.validation.value) return;
          done = true;
          const value = session.value.value;
          hideQuickInput();
          resolve(value);
        },
        onHide: () => {
          if (!done) {
            done = true;
            resolve(undefined);
          }
        },
      };
      openQuickInput(session);
    });
  },

  /**
   * Opens quick access with `value`; its prefix chooses the provider.
   * `activeIndex` picks the first active item (negative counts from the
   * end); `quickNavigate` accepts it when Ctrl or Cmd is released, for
   * pickers held open by a modifier such as ⌃Tab.
   */
  show(value = "", options: { activeIndex?: number; quickNavigate?: boolean } = {}): void {
    let provider: QuickAccessProvider | undefined;
    let firstItems = true;
    let stopQuickNavigate: (() => void) | undefined;
    let generation = 0;
    let token = { cancelled: false };
    let accepted = false;
    const session: QuickInputSession = {
      kind: "pick",
      placeholder: undefined,
      value: signal(value),
      items: signal([]),
      active: signal(0),
      busy: signal(false),
      validation: signal(undefined),
      onValueChange: (next) => {
        session.value.value = next;
        const nextProvider = providerFor(next);
        if (nextProvider !== provider) {
          provider?.onCancel?.();
          provider = nextProvider;
        }
        session.placeholder = provider?.placeholder;
        token.cancelled = true;
        const mine = { cancelled: false };
        token = mine;
        const run = ++generation;
        if (!provider) {
          session.items.value = [];
          return;
        }
        const result = provider.provide(next.slice(provider.prefix.length), mine);
        const apply = (items: QuickPickItem[]) => {
          if (run !== generation) return;
          session.busy.value = false;
          let active = 0;
          if (firstItems && options.activeIndex !== undefined && items.length > 0) {
            active = (options.activeIndex + items.length) % items.length;
            if (options.activeIndex >= items.length) active = items.length - 1;
          }
          firstItems = false;
          batch(() => {
            session.items.value = items;
            session.active.value = active;
          });
        };
        if (result instanceof Promise) {
          session.busy.value = true;
          result.then(apply, (err) => {
            console.error(err);
            apply([]);
          });
        } else {
          apply(result);
        }
      },
      onActiveChange: (item) => provider?.onActive?.(item),
      onAccept: (item, options) => {
        if (!item || !provider) return;
        accepted = true;
        const chosen = provider;
        // Focus goes back first, as in VS Code: a command runs where the
        // user was, and a provider that opens something moves focus itself.
        hideQuickInput();
        chosen.accept(originalItem(item), options);
      },
      accessPrefix: () => provider?.prefix,
      onHide: () => {
        token.cancelled = true;
        stopQuickNavigate?.();
        if (!accepted) provider?.onCancel?.();
      },
    };
    openQuickInput(session);
    if (options.quickNavigate) {
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.key !== "Control" && e.key !== "Meta") return;
        stopQuickNavigate?.();
        if (currentQuickInput.value === session) session.onAccept(session.items.value[session.active.value], { sideways: false });
      };
      window.addEventListener("keyup", onKeyUp, true);
      stopQuickNavigate = () => window.removeEventListener("keyup", onKeyUp, true);
    }
    session.onValueChange(value);
  },

  /** Moves the active item of the open quick input, wrapping around. */
  navigate(step: number): void {
    const session = currentQuickInput.value;
    const count = session?.items.value.length ?? 0;
    if (!session || count === 0) return;
    // From nowhere, up goes to the last one.
    const from = session.active.value < 0 && step < 0 ? 0 : session.active.value;
    session.active.value = (((from + step) % count) + count) % count;
  },
};
