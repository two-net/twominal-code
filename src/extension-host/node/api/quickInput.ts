// Lists to pick from and boxes to type into (SRS EXT-6). The window shows
// them; what they hold is kept here.

import type * as vscode from "vscode";
import type { HostServices, QuickButtonData, QuickInputData, QuickItemData } from "../../protocol/services";
import { fromIcon } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { InputBoxValidationSeverity, QuickPickItemKind } from "./enums";
import { EventEmitter, reportError } from "./events";
import { QuickInputButtons } from "./objects";
import { extend, observed, soon } from "./observed";

type Answers = { [K in keyof HostServices["quickInput"]]: HostServices["quickInput"][K] extends (id: number, ...args: infer A) => void ? (...args: A) => void : never };

const buttonsData = (extension: Extension, buttons: readonly vscode.QuickInputButton[] | undefined): QuickButtonData[] =>
  (buttons ?? []).map((button) => ({
    icon: fromIcon(extension, button.iconPath) ?? { id: "blank" },
    tooltip: button.tooltip,
    location: button.location,
    checked: button.toggle?.checked,
    back: button === QuickInputButtons.Back || undefined,
  }));

const itemData = (extension: Extension, item: vscode.QuickPickItem): QuickItemData => ({
  label: String(item.label ?? ""),
  separator: item.kind === QuickPickItemKind.Separator || undefined,
  description: item.description,
  resource: item.resourceUri,
  detail: item.detail,
  icon: fromIcon(extension, item.iconPath),
  alwaysShow: item.alwaysShow,
  buttons: item.buttons?.length ? buttonsData(extension, item.buttons) : undefined,
});

function validationData(message: string | vscode.InputBoxValidationMessage | undefined | null): QuickInputData["validation"] {
  if (!message) return undefined;
  return typeof message === "string" ? { message, severity: InputBoxValidationSeverity.Error } : { message: message.message, severity: message.severity };
}

const common = () => ({
  title: undefined as string | undefined,
  step: undefined as number | undefined,
  totalSteps: undefined as number | undefined,
  enabled: true,
  busy: false,
  ignoreFocusOut: false,
  value: "",
  placeholder: undefined as string | undefined,
  prompt: undefined as string | undefined,
  buttons: [] as readonly vscode.QuickInputButton[],
});

export class QuickInputs {
  private readonly all = new Map<number, Answers>();
  private nextId = 0;

  constructor(private readonly host: Host) {}

  private readonly answer =
    <K extends keyof Answers>(name: K) =>
    (id: number, ...args: Parameters<Answers[K]>): void =>
      (this.all.get(id)?.[name] as ((...args: unknown[]) => void) | undefined)?.(...args);

  readonly service: HostServices["quickInput"] = {
    onValue: this.answer("onValue"),
    onActive: this.answer("onActive"),
    onSelected: this.answer("onSelected"),
    onAccept: this.answer("onAccept"),
    onHidden: this.answer("onHidden"),
    onButton: this.answer("onButton"),
    onItemButton: this.answer("onItemButton"),
  };

  /** What a list and a box have in common. `data` says what the window is to show. */
  private create<F extends ReturnType<typeof common>>(extension: Extension, fields: F, changed: (key: keyof F) => void, data: (first: boolean) => QuickInputData, more: Pick<Answers, "onActive" | "onSelected" | "onItemButton">) {
    const id = ++this.nextId;
    const { quickInput } = this.host.window;
    const events = { value: new EventEmitter<string>(), accept: new EventEmitter<void>(), hide: new EventEmitter<void>(), button: new EventEmitter<vscode.QuickInputButton>() };
    let visible = false;
    let disposed = false;
    let hideEvents = 0;
    let changes = false;
    let valueSet = false;
    const update = soon(() => {
      if (visible && changes) quickInput.onUpdate(id, { ...data(false), ...(!valueSet && { value: undefined }) });
      changes = valueSet = false;
    });
    const fireHide = () => {
      if (hideEvents === 0) return;
      hideEvents--;
      events.hide.fire();
    };
    const hidden = () => {
      if (!visible) return;
      visible = false;
      this.all.delete(id);
      hideEvents++;
    };
    const answers: Answers = {
      ...more,
      onValue: (value) => {
        if (fields.value === value) return;
        fields.value = value;
        events.value.fire(value);
      },
      onAccept: () => events.accept.fire(),
      onHidden: () => {
        hidden();
        fireHide();
      },
      onButton: (index, checked) => {
        const button = fields.buttons[index];
        if (!button) return;
        if (button.toggle && checked !== undefined) button.toggle.checked = checked;
        events.button.fire(button);
      },
    };
    const object = observed(fields, (key) => {
      changed(key);
      changes = true;
      valueSet ||= key === "value";
      update();
    });
    const hide = () => {
      if (!visible) return;
      quickInput.onHide(id);
      hidden();
      // As in VS Code, whoever listens only after the call hears of it too.
      queueMicrotask(fireHide);
    };
    return extend(object, {
      onDidChangeValue: extension.event(events.value.event),
      onDidAccept: extension.event(events.accept.event),
      onDidHide: extension.event(events.hide.event),
      onDidTriggerButton: extension.event(events.button.event),
      show: () => {
        if (disposed) return;
        visible = true;
        // All that was set until now goes along.
        changes = valueSet = false;
        this.all.set(id, answers);
        quickInput.onShow(id, data(true));
      },
      hide,
      dispose: () => {
        if (disposed) return;
        hide();
        disposed = true;
        fireHide();
        for (const emitter of Object.values(events)) emitter.dispose();
      },
    });
  }

  private static commonData(extension: Extension, fields: ReturnType<typeof common>): Omit<QuickInputData, "kind"> {
    const { title, step, totalSteps, enabled, busy, ignoreFocusOut, value, placeholder, prompt, buttons } = fields;
    return { title, step, totalSteps, enabled, busy, ignoreFocusOut, value: value ?? "", placeholder, prompt, buttons: buttonsData(extension, buttons) };
  }

  createQuickPick<T extends vscode.QuickPickItem>(extension: Extension): vscode.QuickPick<T> {
    const active = new EventEmitter<readonly T[]>();
    const selection = new EventEmitter<readonly T[]>();
    const itemButton = new EventEmitter<vscode.QuickPickItemButtonEvent<T>>();
    const fields = {
      ...common(),
      items: [] as readonly T[],
      canSelectMany: false,
      matchOnDescription: false,
      matchOnDetail: false,
      keepScrollPosition: false as boolean | undefined,
      activeItems: [] as readonly T[],
      selectedItems: [] as readonly T[],
    };
    /** What the extension has set since the window was told. */
    const set = new Set<keyof typeof fields>();
    const indices = (items: readonly T[]) => items.map((item) => fields.items.indexOf(item)).filter((index) => index >= 0);
    const itemsAt = (list: number[]) => list.flatMap((index) => fields.items[index] ?? []);
    const data = (first: boolean): QuickInputData => {
      const has = (key: keyof typeof fields) => first || set.has(key);
      const found: QuickInputData = {
        kind: "pick",
        ...QuickInputs.commonData(extension, fields),
        many: fields.canSelectMany,
        matchOnDescription: fields.matchOnDescription,
        matchOnDetail: fields.matchOnDetail,
        items: has("items") ? fields.items.map((item) => itemData(extension, item)) : undefined,
        active: has("activeItems") && (!first || fields.activeItems.length) ? indices(fields.activeItems) : undefined,
        selected: has("selectedItems") ? indices(fields.selectedItems) : undefined,
      };
      set.clear();
      return found;
    };
    const base = this.create(extension, fields, (key) => set.add(key), data, {
      onActive: (list) => active.fire((fields.activeItems = itemsAt(list))),
      onSelected: (list) => selection.fire((fields.selectedItems = itemsAt(list))),
      onItemButton: (index, at) => {
        const item = fields.items[index];
        const button = item?.buttons?.[at];
        if (item && button) itemButton.fire({ item, button });
      },
    });
    return extend(base, {
      onDidChangeActive: extension.event(active.event),
      onDidChangeSelection: extension.event(selection.event),
      onDidTriggerItemButton: extension.event(itemButton.event),
    });
  }

  createInputBox(extension: Extension): vscode.InputBox {
    const fields = {
      ...common(),
      password: false,
      valueSelection: undefined as readonly [number, number] | undefined,
      validationMessage: undefined as string | vscode.InputBoxValidationMessage | undefined,
    };
    let selectionSet = false;
    const data = (first: boolean): QuickInputData => {
      const valueSelection = first || selectionSet ? fields.valueSelection : undefined;
      selectionSet = false;
      return { kind: "input", ...QuickInputs.commonData(extension, fields), password: fields.password, valueSelection, validation: validationData(fields.validationMessage) };
    };
    return this.create(extension, fields, (key) => (selectionSet ||= key === "valueSelection"), data, { onActive: () => undefined, onSelected: () => undefined, onItemButton: () => undefined });
  }

  async showQuickPick(extension: Extension, given: unknown, options: vscode.QuickPickOptions = {}, token?: vscode.CancellationToken): Promise<unknown> {
    if (token?.isCancellationRequested) return undefined;
    type Item = vscode.QuickPickItem & { given: unknown };
    const pick = this.createQuickPick<Item>(extension);
    const many = !!options.canPickMany;
    Object.assign(pick, {
      title: options.title,
      placeholder: options.placeHolder,
      prompt: options.prompt,
      ignoreFocusOut: !!options.ignoreFocusOut,
      matchOnDescription: !!options.matchOnDescription,
      matchOnDetail: !!options.matchOnDetail,
      canSelectMany: many,
      busy: true,
    });
    return new Promise<unknown>((done, fail) => {
      const end = (result: unknown) => {
        done(result);
        cancelled?.dispose();
        pick.dispose();
      };
      const cancelled = token?.onCancellationRequested(() => end(undefined));
      pick.onDidAccept(() => {
        if (many) end(pick.selectedItems.map((item) => item.given));
        else if (pick.activeItems[0]) end(pick.activeItems[0].given);
      });
      pick.onDidHide(() => end(undefined));
      if (options.onDidSelectItem) {
        pick.onDidChangeActive(([item]) => {
          if (item) options.onDidSelectItem!(item.given as string);
        });
      }
      pick.show();
      Promise.resolve(given as readonly unknown[] | PromiseLike<readonly unknown[]>).then(
        (list) => {
          pick.busy = false;
          pick.items = (list ?? []).filter((item) => item !== undefined && item !== null).map((item) => (typeof item === "string" ? { label: item, given: item } : { ...(item as vscode.QuickPickItem), given: item }));
          if (many) pick.selectedItems = pick.items.filter((item) => item.picked);
        },
        (error: unknown) => {
          fail(error);
          end(undefined);
        },
      );
    });
  }

  async showInputBox(extension: Extension, options: vscode.InputBoxOptions = {}, token?: vscode.CancellationToken): Promise<string | undefined> {
    if (token?.isCancellationRequested) return undefined;
    const box = this.createInputBox(extension);
    Object.assign(box, {
      title: options.title,
      value: options.value ?? "",
      valueSelection: options.valueSelection,
      prompt: options.prompt,
      placeholder: options.placeHolder,
      password: !!options.password,
      ignoreFocusOut: !!options.ignoreFocusOut,
    });
    /** Whether the text that is there now may be taken. An older answer that comes late does not count. */
    let checked: Promise<boolean> = Promise.resolve(true);
    let turn = 0;
    const validate = async (value: string, mine: number): Promise<boolean> => {
      let message: string | vscode.InputBoxValidationMessage | undefined | null;
      try {
        message = await extension.run(() => options.validateInput!(value));
      } catch (error) {
        extension.run(() => reportError(error));
      }
      if (turn === mine) box.validationMessage = message || undefined;
      return validationData(message)?.severity !== InputBoxValidationSeverity.Error;
    };
    const check = () => {
      if (options.validateInput) checked = validate(box.value, ++turn);
    };
    return new Promise<string | undefined>((done) => {
      const end = (result: string | undefined) => {
        done(result);
        cancelled?.dispose();
        box.dispose();
      };
      const cancelled = token?.onCancellationRequested(() => end(undefined));
      box.onDidChangeValue(check);
      box.onDidAccept(async () => {
        const { value } = box;
        if ((await checked) && box.value === value) end(value);
      });
      box.onDidHide(() => end(undefined));
      box.show();
      check();
    });
  }
}
