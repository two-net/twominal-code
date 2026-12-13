// What extensions tell and ask the user (SRS EXT-6): messages, dialogs,
// progress, items of the status bar and output channels.

import { message, open, save, type DialogFilter } from "@tauri-apps/plugin-dialog";
import { isMac } from "../../../base/os";
import { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { WindowServices } from "../../../extension-host/protocol/services";
import { pickOpenPaths } from "../../../platform/ipc";
import { layout } from "../../layout/layout";
import { notifications } from "../../notifications/notifications";
import { activeOutputChannel, getOutputChannel } from "../../output/output";
import { product } from "../../product";
import { quickInput } from "../../quickinput/quickinput";
import { removeStatusbarItem, setStatusbarItem } from "../../statusbar/statusbar";
import { paneBusy, paneOf } from "../../views/paneRegistry";
import { isViewContainer, openPanel } from "../../views/views";
import { extensionCatalog } from "../extensionsService";
import { containerId } from "../viewPoints";
import { markdownOf } from "./decorations";

const nameOf = (id: string) => extensionCatalog.entry(id)?.name ?? id;
const OUTPUT_VIEW = "workbench.panel.output";

/** A dialog of the system has three buttons at most, and the last one stands for closing it. */
const MAX_BUTTONS = 3;
async function ask(text: string, kind: "info" | "warning" | "error", labels: readonly string[]): Promise<number> {
  const last = labels.length - 1;
  if (labels.length > MAX_BUTTONS) {
    const items = labels.map((label) => ({ label }));
    const chosen = await quickInput.pick(items, { title: text.split("\n")[0], placeholder: text });
    return chosen ? items.indexOf(chosen) : last;
  }
  const [first, second, third] = labels as [string, string, string];
  const buttons = labels.length === 1 ? { ok: first } : labels.length === 2 ? { ok: first, cancel: second } : { yes: first, no: second, cancel: third };
  const answer = await message(text, { title: product.name, kind, buttons });
  const at = labels.indexOf(answer);
  // Some systems say which button it was, not what is on it.
  const known: Record<string, number> = { Ok: 0, Yes: 0, No: 1 };
  return at >= 0 ? at : (known[answer] ?? last);
}

/** For a dialog. "*" is any file: the system's dialog for macOS says that by having no filters. */
function filtersOf(filters: Record<string, string[]> | undefined): DialogFilter[] | undefined {
  const list = Object.entries(filters ?? {}).map(([name, extensions]) => ({ name, extensions: extensions.map((one) => one.replace(/^\./, "")) }));
  return list.length && !(isMac() && list.some(({ extensions }) => extensions.includes("*"))) ? list : undefined;
}

export function messageServices({ store }: HostRun): WindowServices["messages"] {
  /** Texts in the status bar. The newest is shown. */
  const texts = new Map<number, string>();
  let close: (() => void) | undefined;
  const showText = () => {
    close?.();
    const newest = [...texts.values()].pop();
    close = newest === undefined ? undefined : notifications.status(newest);
  };
  store.add({ dispose: () => close?.() });

  return {
    show: async (severity, text, { modal, detail, extension, close: own }, items) => {
      if (modal) {
        // An item can be the one for closing. Some extensions bring a "Cancel" without saying that it is.
        const closing = own ?? items.findIndex((item) => item.toLowerCase() === "cancel");
        const others = items.map((_, index) => index).filter((index) => index !== closing);
        const labels = [...others.map((index) => items[index]!), ...(closing >= 0 ? [items[closing]!] : [items.length ? "Cancel" : "OK"])];
        const chosen = await ask(detail ? `${text}\n\n${detail}` : text, severity, labels);
        return others[chosen] ?? (closing >= 0 ? closing : undefined);
      }
      const options = { source: nameOf(extension) };
      // Nothing to choose: whoever waits for it need not wait until it is cleared away.
      if (!items.length) return void notifications.notify(severity, text, options);
      return new Promise<number | undefined>((done) => {
        notifications.notify(severity, text, { ...options, actions: items.map((label, index) => ({ label, run: () => done(index) })), onClose: () => done(undefined) });
      });
    },
    open: async ({ uri, label, files, folders, many, filters, title }) => {
      const defaultPath = uri?.scheme === "file" ? uri.fsPath : undefined;
      const paths = files && folders ? await pickOpenPaths() : await open({ title: title ?? label, defaultPath, directory: folders, multiple: many, filters: folders ? undefined : filtersOf(filters) });
      const list = paths === null ? [] : [paths].flat();
      return list.length ? (many ? list : list.slice(0, 1)).map((path) => monaco.Uri.file(path)) : undefined;
    },
    save: async ({ uri, label, filters, title }) => {
      const path = await save({ title: title ?? label, defaultPath: uri?.scheme === "file" ? uri.fsPath : undefined, filters: filtersOf(filters) });
      return path === null ? undefined : monaco.Uri.file(path);
    },
    onStatus: (id, text) => {
      texts.delete(id);
      if (text) texts.set(id, text);
      showText();
    },
  };
}

export function progressServices({ host, store }: HostRun): WindowServices["progress"] {
  interface Running {
    /** Percent; undefined until the extension says how far it is. */
    done?: number;
    show(message: string | undefined, done: number | undefined): void;
    end(): void;
  }
  const running = new Map<number, Running>();
  store.add({ dispose: () => running.forEach((one) => one.end()) });

  const inNotification = (id: number, title: string | undefined, cancellable: boolean, source: string): Running => {
    const text = (message: string | undefined) => (title && message ? `${title}: ${message}` : (title ?? message ?? "Working…"));
    // Closed by the user, it ends what it is about, if that can be.
    const cancel = () => cancellable && running.has(id) && host.progress.onCancel(id);
    const notice = notifications.notify("info", text(undefined), { source, progress: "running", actions: cancellable ? [{ label: "Cancel", run: cancel }] : [], onClose: cancel });
    return { show: (message, done) => notifications.update(notice, { message: text(message), progress: done ?? "running" }), end: () => notifications.close(notice) };
  };
  const inStatusBar = (id: number, title: string | undefined, source: string): Running => {
    const item = `extension-progress.${id}`;
    const show = (message: string | undefined) => {
      const text = title && message ? `${title}: ${message}` : (title ?? message);
      // Without a word it would be a riddle.
      if (text) setStatusbarItem({ id: item, text: `$(sync~spin) ${text}`, tooltip: `${source}: ${text}`, alignment: "left", priority: -1000 });
    };
    show(undefined);
    return { show, end: () => removeStatusbarItem(item) };
  };

  /** A view of an extension, or a container, as extensions name the app's own: "explorer", "scm". */
  const viewNamed = (name: string) => (paneOf(name) || isViewContainer(name) ? name : isViewContainer(containerId(name)) ? containerId(name) : undefined);
  const inView = (view: string): Running => {
    const busy = paneBusy(view);
    return { show: () => undefined, end: () => busy.dispose() };
  };

  return {
    onStart: (id, { place, title, cancellable, extension }) => {
      const source = nameOf(extension);
      const view = typeof place === "object" ? viewNamed(place.view) : place === "scm" ? viewNamed("scm") : undefined;
      running.set(id, place === "notification" ? inNotification(id, title, cancellable, source) : view ? inView(view) : inStatusBar(id, title, source));
    },
    onReport: (id, { message: text, increment }) => {
      const one = running.get(id);
      if (!one) return;
      if (increment) one.done = Math.min(100, (one.done ?? 0) + increment);
      one.show(text, one.done);
    },
    onEnd: (id) => {
      const one = running.get(id);
      running.delete(id);
      one?.end();
    },
  };
}

export function statusBarServices({ store }: HostRun): WindowServices["statusBar"] {
  const shown = new Set<string>();
  store.add({ dispose: () => shown.forEach(removeStatusbarItem) });
  return {
    onItem: (id, { text, tooltip, color, background, command, name, label, alignment, priority }) => {
      shown.add(id);
      setStatusbarItem({ id, text, tooltip: (typeof tooltip === "object" ? markdownOf(tooltip) : tooltip) ?? name, name, label, color, kind: background, command: command?.id, args: command?.args, alignment, priority: priority ?? 0 });
    },
    onRemove: (id) => {
      shown.delete(id);
      removeStatusbarItem(id);
    },
  };
}

export function outputServices({ store }: HostRun): WindowServices["output"] {
  const channels = new Map<string, ReturnType<typeof getOutputChannel>>();
  store.add({ dispose: () => channels.forEach((channel) => channel.dispose()) });
  return {
    onCreate: (id, name) => void channels.set(id, getOutputChannel(id, name)),
    onAppend: (id, text) => channels.get(id)?.append(text),
    onReplace: (id, text) => channels.get(id)?.replace(text),
    onClear: (id) => channels.get(id)?.clear(),
    onShow: (id, preserveFocus) => {
      if (!channels.has(id)) return;
      activeOutputChannel.value = id;
      openPanel(OUTPUT_VIEW, !preserveFocus);
    },
    onHide: (id) => {
      if (activeOutputChannel.peek() === id && layout.activePanel.peek() === OUTPUT_VIEW) layout.panelVisible.value = false;
    },
    onDispose: (id) => {
      channels.get(id)?.dispose();
      channels.delete(id);
    },
  };
}
