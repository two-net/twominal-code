import { useEffect, useRef } from "preact/hooks";
import { useSignalEffect } from "@preact/signals";
import { AnyIcon } from "../ui/FileIcon";
import { Highlighted } from "../ui/labels";
import { usePresence } from "../ui/motion";
import { currentQuickInput, hideQuickInput, type QuickInputSession } from "./quickinput";
import { createContextKey } from "../context";
import { isMac } from "../../base/os";

const PAGE = 10;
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

function QuickInputBox({ session }: { session: QuickInputSession }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    if (session.selectValue) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  }, [session]);

  // Keep the active row in view and tell the session.
  useSignalEffect(() => {
    const index = session.active.value;
    const items = session.items.value;
    session.onActiveChange(items[index]);
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  });

  const items = session.items.value;
  const active = session.active.value;
  const move = (delta: number, wrap: boolean) => {
    if (items.length === 0) return;
    let next = active + delta;
    if (wrap) next = (next + items.length) % items.length;
    else next = Math.max(0, Math.min(items.length - 1, next));
    session.active.value = next;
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
        const sideways = isMac() ? e.metaKey : e.ctrlKey || e.altKey;
        session.onAccept(session.kind === "input" ? undefined : items[active], { sideways });
        break;
      }
      case "Escape":
        hideQuickInput();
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
      if (currentQuickInput.value === session && !root.current?.contains(document.activeElement)) {
        hideQuickInput(false);
      }
    }, 0);
  };

  const validation = session.validation.value;
  const textProps = {
    value: session.value.value,
    placeholder: session.placeholder,
    spellcheck: false,
    autocomplete: "off",
    "aria-label": session.prompt,
    onInput: (e: Event) => session.onValueChange((e.target as HTMLInputElement).value),
    onKeyDown,
  };
  return (
    <div class="quick-input" ref={root} onFocusOut={onFocusOut} role="dialog" aria-label={session.title ?? "Quick input"}>
      {session.title && <div class="quick-input-title">{session.title}</div>}
      <div class={`quick-input-box${validation ? " invalid" : ""}`}>
        {session.kind === "pick" ? (
          <input
            ref={input}
            type="text"
            value={session.value.value}
            placeholder={session.placeholder}
            spellcheck={false}
            autocomplete="off"
            role="combobox"
            aria-expanded={true}
            data-vim-keys="text"
            aria-controls="quick-input-list"
            aria-activedescendant={items[active] ? `quick-input-item-${active}` : undefined}
            onInput={(e) => session.onValueChange((e.target as HTMLInputElement).value)}
            onKeyDown={onKeyDown}
          />
        ) : session.password ? (
          <input ref={input} type="password" {...textProps} />
        ) : (
          <input ref={input} type="text" {...textProps} />
        )}
        {session.busy.value && <div class="quick-input-progress" />}
      </div>
      {session.kind === "input" && <div class={`quick-input-message${validation ? " error" : ""}`}>{validation ?? session.prompt}</div>}
      {session.kind === "pick" && (
        <div class="quick-input-list" id="quick-input-list" role="listbox" ref={list} tabIndex={-1}>
          {items.length === 0 && !session.busy.value && <div class="quick-input-empty">No matching results</div>}
          {items.map((item, index) => (
            <div
              key={index}
              id={`quick-input-item-${index}`}
              data-index={index}
              role="option"
              aria-selected={index === active}
              class={`quick-input-item${index === active ? " active" : ""}${item.separator !== undefined && index > 0 ? " separated" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                session.active.value = index;
                session.onAccept(item, { sideways: isMac() ? e.metaKey : e.ctrlKey });
              }}
            >
              <div class="quick-input-item-main">
                {item.icon && <AnyIcon icon={item.icon} class="quick-input-item-icon" />}
                <span class="quick-input-item-label">
                  <Highlighted text={item.label} ranges={item.highlights?.label} />
                </span>
                {item.description && (
                  <span class="quick-input-item-description">
                    <Highlighted text={item.description} ranges={item.highlights?.description} />
                  </span>
                )}
                {item.separator && <span class="quick-input-item-separator-label">{item.separator}</span>}
                {item.keybinding && <span class="quick-input-item-keybinding">{item.keybinding}</span>}
              </div>
              {item.detail && <div class="quick-input-item-detail">{item.detail}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
