import { useEffect, useRef } from "preact/hooks";
import { useSignalEffect } from "@preact/signals";
import { plural, t } from "../../base/l10n";
import { AnyIcon } from "../ui/FileIcon";
import { Highlighted, IconLabel, plainLabel } from "../ui/labels";
import { usePresence } from "../ui/motion";
import { acceptQuickInput, checkItems, currentQuickInput, hideQuickInput, originalItem, toggleItem, type QuickInputButton, type QuickInputSession, type QuickPickItem } from "./quickinput";
import { useAnnounced } from "../accessibility/useAnnounced";
import { createContextKey } from "../context";
import { isMac } from "../../base/os";

const PAGE = 10;

/** An id for each item, whatever place it has: else nobody is told that another one is the active one now. */
const ids = new WeakMap<object, number>();
let lastId = 0;
function idOf(item: QuickPickItem): string {
  const original = originalItem(item);
  let id = ids.get(original);
  if (!id) ids.set(original, (id = ++lastId));
  return `quick-input-item-${id}`;
}
let inQuickOpenKey: ReturnType<typeof createContextKey<boolean>> | undefined;

export function QuickInput() {
  const session = currentQuickInput.value;
  inQuickOpenKey ??= createContextKey("inQuickOpen", false);
  inQuickOpenKey.set(!!session);
  // One place for every session: a picker that opens from another takes over without moving.
  const layers = usePresence(session ? [session] : [], () => "quick-input", { translate: "0 -8px", opacity: 0 });
  return (
    <>
      {layers.map(({ key, item, ref }) => (
        <div key={key} ref={ref} class="quick-input-layer">
          <QuickInputBox key={item as unknown as string} session={item} />
        </div>
      ))}
    </>
  );
}

/** What a row says: not the names of the icons and the buttons in it. */
const spokenItem = ({ label, description, detail, keybinding }: QuickPickItem) =>
  [plainLabel(label) || label, description, detail, keybinding].filter(Boolean).join(", ");

function Buttons({ buttons, class: name }: { buttons: readonly QuickInputButton[]; class: string }) {
  if (!buttons.length) return null;
  return (
    <span class={name}>
      {buttons.map((button, index) => (
        <button
          key={index}
          class={`action-button${button.checked ? " checked" : ""}`}
          title={button.tooltip}
          aria-label={button.tooltip}
          aria-pressed={button.checked}
          // The text box keeps the focus.
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            button.run();
          }}
        >
          <AnyIcon icon={button.icon} />
        </button>
      ))}
    </span>
  );
}

function QuickInputBox({ session }: { session: QuickInputSession }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    if (Array.isArray(session.selectValue)) el.setSelectionRange(session.selectValue[0], session.selectValue[1]);
    else if (session.selectValue) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, [session]);

  // Keep the active row in view.
  useSignalEffect(() => {
    const index = session.active.value;
    void session.items.value;
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  });

  const items = session.items.value;
  const active = session.active.value;
  const look = { title: session.title, placeholder: session.placeholder, prompt: session.prompt, password: session.password, enabled: true, ignoreFocusOut: false, buttons: [], severity: "error", ...session.look?.value };
  const at = (location: QuickInputButton["location"]) => look.buttons.filter((button: QuickInputButton) => (button.location ?? "title") === location);
  const { checked } = session;
  const allChecked = !!checked && items.length > 0 && items.every((item) => checked.value.has(originalItem(item)));
  /** The arrow keys were used last: then a space is for the row, not for the text. */
  const inList = useRef(false);
  const move = (delta: number, wrap: boolean) => {
    if (items.length === 0) return;
    // From nowhere, up goes to the last one.
    let next = (active < 0 && delta < 0 ? 0 : active) + delta;
    if (wrap) next = (next + items.length) % items.length;
    else next = Math.max(0, Math.min(items.length - 1, next));
    session.active.value = next;
    inList.current = true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const ctrlOnly = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    switch (e.key) {
      case "ArrowDown":
        move(1, true);
        break;
      case "ArrowUp":
        move(-1, true);
        break;
      case "PageDown":
        move(PAGE, false);
        break;
      case "PageUp":
        move(-PAGE, false);
        break;
      case "Enter": {
        acceptQuickInput({ sideways: isMac() ? e.metaKey : e.ctrlKey || e.altKey });
        break;
      }
      case "Escape":
        hideQuickInput();
        break;
      case " ":
        if (!checked || !inList.current) return;
        toggleItem(session);
        break;
      default:
        // Ctrl+N / Ctrl+P move through the list on macOS, as in VS Code.
        if (isMac() && ctrlOnly && (e.key === "n" || e.key === "p")) {
          move(e.key === "n" ? 1 : -1, true);
          break;
        }
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onFocusOut = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && root.current?.contains(next)) return;
    // Clicking a row moves focus to the list first; let the click land.
    setTimeout(() => {
      if (!session.look?.peek().ignoreFocusOut && currentQuickInput.value === session && !root.current?.contains(document.activeElement)) {
        hideQuickInput(false);
      }
    }, 0);
  };

  const validation = session.validation.value;
  useAnnounced(validation, "quick input");
  useAnnounced(session.kind !== "pick" || session.busy.value ? undefined : items.length === 0 ? t("No matching results") : plural(items.length, "1 result", "{0} results"), "quick input results");
  const textProps = {
    value: session.value.value,
    placeholder: look.placeholder,
    disabled: !look.enabled,
    spellcheck: false,
    autocomplete: "off",
    "aria-label": look.placeholder ?? look.title ?? look.prompt,
    "aria-describedby": validation || look.prompt ? "quick-input-message" : undefined,
    "aria-invalid": !!validation && look.severity === "error",
    onInput: (e: Event) => session.onValueChange((e.target as HTMLInputElement).value),
    onKeyDown,
  };
  return (
    <div class="quick-input" ref={root} onFocusOut={onFocusOut} role="dialog" aria-modal="true" aria-label={look.title ?? t("Quick input")}>
      {(look.title || at("title").length > 0) && (
        <div class="quick-input-title">
          <span>{look.title}</span>
          <Buttons buttons={at("title")} class="quick-input-actions" />
        </div>
      )}
      <div class={`quick-input-box${validation ? ` invalid ${look.severity}` : ""}${checked ? " many" : ""}`}>
        {checked && (
          <input type="checkbox" class="quick-input-check-all" aria-label={t("Toggle all")} checked={allChecked} disabled={!look.enabled} onMouseDown={(e) => e.preventDefault()} onClick={() => checkItems(session, items, !allChecked)} />
        )}
        {session.kind === "pick" ? (
          <input
            ref={input}
            type="text"
            value={session.value.value}
            placeholder={look.placeholder}
            disabled={!look.enabled}
            spellcheck={false}
            autocomplete="off"
            role="combobox"
            aria-expanded={true}
            data-vim-keys="text"
            aria-controls="quick-input-list"
            aria-activedescendant={items[active] ? idOf(items[active]) : undefined}
            aria-autocomplete="list"
            aria-label={look.placeholder ?? look.title ?? t("Search")}
            onInput={(e) => {
              inList.current = false;
              session.onValueChange((e.target as HTMLInputElement).value);
            }}
            onKeyDown={onKeyDown}
          />
        ) : look.password ? (
          <input ref={input} type="password" {...textProps} />
        ) : (
          <input ref={input} type="text" {...textProps} />
        )}
        <Buttons buttons={at("input")} class="quick-input-box-actions" />
        {checked && (
          <button class="button primary" disabled={!look.enabled} onMouseDown={(e) => e.preventDefault()} onClick={() => acceptQuickInput()}>
            {t("OK")}
          </button>
        )}
        {session.busy.value && <div class="quick-input-progress" />}
      </div>
      {(session.kind === "input" || look.prompt || at("inline").length > 0) && (
        <div class={`quick-input-message${validation ? ` ${look.severity}` : ""}`}>
          <span id="quick-input-message">{validation ?? look.prompt}</span>
          <Buttons buttons={at("inline")} class="quick-input-actions" />
        </div>
      )}
      {session.kind === "pick" && (
        <div class={`quick-input-list${checked ? " many" : ""}`} id="quick-input-list" role="listbox" aria-label={look.placeholder ?? look.title ?? t("Results")} aria-multiselectable={!!checked} ref={list} tabIndex={-1}>
          {items.length === 0 && !session.busy.value && <div class="quick-input-empty">{t("No matching results")}</div>}
          {items.map((item, index) => (
            <div
              key={index}
              id={idOf(item)}
              data-index={index}
              role="option"
              aria-selected={index === active}
              aria-checked={checked?.value.has(originalItem(item))}
              aria-label={spokenItem(item)}
              aria-setsize={items.length}
              aria-posinset={index + 1}
              class={`quick-input-item${index === active ? " active" : ""}${item.separator !== undefined && index > 0 ? " separated" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                session.active.value = index;
                if (!look.enabled) return;
                if (checked) toggleItem(session, item);
                else session.onAccept(item, { sideways: isMac() ? e.metaKey : e.ctrlKey });
              }}
            >
              <div class="quick-input-item-main">
                {checked && <input type="checkbox" tabIndex={-1} aria-hidden checked={checked.value.has(originalItem(item))} onClick={(e) => e.preventDefault()} />}
                {item.icon && <AnyIcon icon={item.icon} class="quick-input-item-icon" />}
                <span class="quick-input-item-label">
                  {item.label.includes("$(") && !item.highlights?.label ? <IconLabel text={item.label} /> : <Highlighted text={item.label} ranges={item.highlights?.label} />}
                </span>
                {item.description && (
                  <span class="quick-input-item-description">
                    <Highlighted text={item.description} ranges={item.highlights?.description} />
                  </span>
                )}
                {item.separator && <span class="quick-input-item-separator-label">{item.separator}</span>}
                {item.keybinding && <span class="quick-input-item-keybinding">{item.keybinding}</span>}
                <Buttons buttons={item.buttons ?? []} class="quick-input-item-actions" />
              </div>
              {item.detail && <div class="quick-input-item-detail">{item.detail}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
