// Shows the lists and boxes of extensions in the window's quick input (SRS
// EXT-6). What they hold is kept by the host; what the user does with them
// goes there.

import { batch, effect, signal, type Signal } from "@preact/signals";
import { t } from "../../../base/l10n";
import { basename, dirname } from "../../../base/paths";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { IconData, QuickButtonData, QuickInputData, QuickItemData, WindowServices } from "../../../extension-host/protocol/services";
import { currentQuickInput, filterItems, hideQuickInput, openQuickInput, originalItem, type QuickInputButton, type QuickInputLook, type QuickInputSession, type QuickPickItem } from "../../quickinput/quickinput";
import type { ItemIcon } from "../../ui/FileIcon";
import { relativeLabel } from "../../workspace";

const SEVERITIES = { 1: "info", 2: "warning", 3: "error" } as const;
const PLACES = { 1: "title", 2: "inline", 3: "input" } as const;

const pathOf = (uri: { scheme: string; fsPath: string; toString(skipEncoding?: boolean): string }) => (uri.scheme === "file" ? uri.fsPath : uri.toString(true));
export const iconOf = (icon: IconData): ItemIcon => ("id" in icon ? { codicon: icon.id, color: icon.color } : { light: pathOf(icon.light), dark: pathOf(icon.dark) });

/** Name, place and icon of a file, where the extension has none of its own. */
function aboutFile({ label, description, icon, resource }: QuickItemData): Pick<QuickPickItem, "label" | "description" | "icon"> {
  const own = { label, description, icon: icon && iconOf(icon) };
  if (!resource) return own;
  const path = relativeLabel(pathOf(resource));
  const isFolder = !!icon && "id" in icon && icon.id === "folder";
  return {
    label: label || basename(path),
    description: description || (label ? path : dirname(path)),
    icon: isFolder || (icon && "id" in icon && icon.id === "file") ? { path: pathOf(resource), kind: isFolder ? "folder" : "file" } : own.icon,
  };
}

/** The items as the window shows them. A separator is not one: it is above the next item. */
export function quickItems(items: readonly QuickItemData[], onButton: (item: number, button: number) => void): { shown: QuickPickItem[]; indices: Map<QuickPickItem, number> } {
  const shown: QuickPickItem[] = [];
  const indices = new Map<QuickPickItem, number>();
  let separator: string | undefined;
  items.forEach((data, index) => {
    const { detail, alwaysShow, buttons } = data;
    if (data.separator) {
      separator = data.label;
      return;
    }
    const item: QuickPickItem = {
      ...aboutFile(data),
      detail,
      alwaysShow,
      separator,
      buttons: buttons?.map((button, at): QuickInputButton => ({ icon: iconOf(button.icon), tooltip: button.tooltip, run: () => onButton(index, at) })),
    };
    separator = undefined;
    shown.push(item);
    indices.set(item, index);
  });
  return { shown, indices };
}

interface Shown {
  session: QuickInputSession;
  update(data: QuickInputData): void;
  /** Without telling the host, which knows. */
  end(): void;
}

const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((n, i) => n === b[i]);

export function quickInputServices({ host, store }: HostRun): WindowServices["quickInput"] {
  const { quickInput } = host;
  const all = new Map<number, Shown>();
  store.add({ dispose: () => all.forEach((one) => one.end()) });

  const lookOf = (id: number, data: QuickInputData): QuickInputLook => {
    const steps = data.step === undefined ? undefined : data.totalSteps === undefined ? `${data.step}` : `${data.step}/${data.totalSteps}`;
    return {
      title: data.title && steps ? `${data.title} (${steps})` : (data.title ?? steps),
      placeholder: data.placeholder,
      prompt: data.prompt,
      password: data.password,
      enabled: data.enabled,
      ignoreFocusOut: data.ignoreFocusOut,
      severity: SEVERITIES[(data.validation?.severity ?? 3) as 1 | 2 | 3] ?? "error",
      buttons: data.buttons.map(({ icon, tooltip, location, checked, back }: QuickButtonData, index): QuickInputButton => ({
        icon: iconOf(icon),
        tooltip: tooltip ?? (back ? t("Back") : undefined),
        location: PLACES[(location ?? 1) as 1 | 2 | 3] ?? "title",
        checked,
        run: () => quickInput.onButton(id, index, checked === undefined ? undefined : !checked),
      })),
    };
  };

  const show = (id: number, first: QuickInputData): Shown => {
    const isList = first.kind === "pick";
    let items: QuickPickItem[] = [];
    let indices = new Map<QuickPickItem, number>();
    let match = { matchOnDescription: first.matchOnDescription, matchOnDetail: first.matchOnDetail };
    /** What the host knows of. */
    let active: readonly number[] = [];
    let selected: readonly number[] = [];
    let silent = false;
    const checked: Signal<ReadonlySet<QuickPickItem>> | undefined = first.many ? signal(new Set()) : undefined;
    const indexOf = (item: QuickPickItem | undefined) => (item ? (indices.get(originalItem(item)) ?? -1) : -1);
    const tellActive = (item: QuickPickItem | undefined) => {
      const index = indexOf(item);
      const next = index < 0 ? [] : [index];
      if (!same(next, active)) quickInput.onActive(id, [...(active = next)]);
    };
    const tellSelected = (next: readonly number[]) => {
      if (!same(next, selected)) quickInput.onSelected(id, [...(selected = next)]);
    };
    const look = signal(lookOf(id, first));
    const session: QuickInputSession = {
      kind: first.kind,
      ofExtension: true,
      value: signal(first.value ?? ""),
      items: signal([]),
      active: signal(-1),
      busy: signal(first.busy),
      validation: signal(first.validation?.message),
      selectValue: isList ? false : (first.valueSelection ?? true),
      look,
      checked,
      onValueChange: (value) => {
        session.value.value = value;
        // Before what it does to the list: whoever asks for items as the user types wants to know the text first.
        quickInput.onValue(id, value);
        if (isList) filter(start);
      },
      onActiveChange: (item) => isList && tellActive(item),
      onAccept: (item) => {
        if (isList) {
          tellActive(item);
          if (!checked) tellSelected(indexOf(item) < 0 ? [] : [indexOf(item)]);
        }
        quickInput.onAccept(id);
      },
      onHide: () => {
        stop();
        all.delete(id);
        if (!silent) quickInput.onHidden(id);
      },
    };
    // Where several can be chosen, no row is the active one until the user goes there.
    const start = checked ? -1 : 0;
    const filter = (at: number) =>
      batch(() => {
        session.items.value = filterItems(items, session.value.peek(), match);
        session.active.value = at;
      });
    const stop = checked
      ? effect(() => {
          const next = [...checked.value].map(indexOf).filter((index) => index >= 0);
          tellSelected(next.sort((a, b) => a - b));
        })
      : () => undefined;

    const apply = (data: QuickInputData, isFirst = false) => batch(() => {
      look.value = lookOf(id, data);
      session.busy.value = data.busy;
      session.validation.value = data.validation?.message;
      if (data.value !== undefined) session.value.value = data.value;
      if (!isList) return;
      const other = data.matchOnDescription !== match.matchOnDescription || data.matchOnDetail !== match.matchOnDetail;
      match = { matchOnDescription: data.matchOnDescription, matchOnDetail: data.matchOnDetail };
      if (data.items) {
        ({ shown: items, indices } = quickItems(data.items, (item, button) => quickInput.onItemButton(id, item, button)));
        // The numbers mean other items now.
        active = [];
        if (!checked) selected = [];
        else if (!data.selected) checked.value = new Set();
      }
      if (data.selected && checked) {
        selected = [...data.selected].sort((a, b) => a - b);
        checked.value = new Set([...indices].filter(([, index]) => data.selected!.includes(index)).map(([item]) => item));
      }
      if (data.items || data.value !== undefined || other) filter(data.items ? start : session.active.peek());
      const wanted = data.active?.[0];
      if (wanted !== undefined) session.active.value = Math.max(start, session.items.peek().findIndex((item) => indexOf(item) === wanted));
      // Where only one can be chosen, choosing it is the answer.
      if (!checked && !isFirst && data.selected?.length && !same(data.selected, selected)) {
        tellSelected(data.selected);
        quickInput.onAccept(id);
      }
    });
    apply(first, true);
    openQuickInput(session);
    return {
      session,
      update: (data) => apply(data),
      end: () => {
        silent = true;
        if (currentQuickInput.peek() === session) hideQuickInput();
        stop();
        all.delete(id);
      },
    };
  };

  return {
    onShow: (id, data) => {
      all.get(id)?.end();
      all.set(id, show(id, data));
    },
    onUpdate: (id, data) => all.get(id)?.update(data),
    onHide: (id) => all.get(id)?.end(),
  };
}
