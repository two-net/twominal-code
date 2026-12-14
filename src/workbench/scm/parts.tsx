// What the Source Control view is made of, for Git and for the source
// control of extensions.

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { Codicon } from "../ui/labels";

/** Collapsed groups and repository sections, by "root" or "root:group". */
const collapsed = signal<Record<string, boolean>>({});
export const isCollapsed = (key: string): boolean => !!collapsed.value[key];
export const toggle = (key: string) => (collapsed.value = { ...collapsed.value, [key]: !collapsed.peek()[key] });

let inputKey: ReturnType<typeof createContextKey<boolean>> | undefined;

export function action(icon: string, title: string, run: () => unknown) {
  return (
    <button
      class="action-button"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        void run();
      }}
    >
      <Codicon name={icon} />
    </button>
  );
}

const onMenu = (menu: (() => unknown) | undefined) => (e: MouseEvent) => {
  if (!menu) return;
  e.preventDefault();
  void menu();
};

interface HeaderProps {
  /** What is folded with it. */
  id: string;
  actions: ComponentChildren;
  onMenu?: () => unknown;
}

export function SectionHeader({ id, title, name, detail, active, count, actions, onMenu: menu }: HeaderProps & { title: string; name: string; detail?: ComponentChildren; active: boolean; count: number }) {
  return (
    <div
      class={`scm-row scm-repository-header${active ? " active" : ""}`}
      title={title}
      onClick={() => toggle(id)}
      onContextMenu={onMenu(menu)}
    >
      {/* A click on it is one on the header. */}
      <button type="button" class="header-toggle" aria-expanded={!isCollapsed(id)} aria-current={active ? "true" : undefined}>
        <Codicon name={isCollapsed(id) ? "chevron-right" : "chevron-down"} class="scm-twistie" />
        <Codicon name="repo" class="scm-file-icon" />
        <span class="scm-group-title">{name}</span>
        {detail && <span class="scm-folder">{detail}</span>}
      </button>
      <span class="scm-row-actions">{actions}</span>
      {count > 0 && (
        <span class="scm-count" role="img" aria-label={changesText(count)}>
          {count}
        </span>
      )}
    </div>
  );
}

const changesText = (count: number) => (plural(count, "1 change", "{0} changes"));

export function GroupHeader({ id, label, count, actions, onMenu: menu }: HeaderProps & { label: string; count: number }) {
  const folded = isCollapsed(id);
  return (
    <div
      class="scm-row scm-group-header"
      role="treeitem"
      aria-level={1}
      aria-expanded={!folded}
      aria-label={`${label}, ${changesText(count)}`}
      tabIndex={0}
      onClick={() => toggle(id)}
      onContextMenu={onMenu(menu)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " " || e.key === (folded ? "ArrowRight" : "ArrowLeft")) {
          e.preventDefault();
          toggle(id);
        }
      }}
    >
      <Codicon name={folded ? "chevron-right" : "chevron-down"} class="scm-twistie" />
      <span class="scm-group-title">{label}</span>
      <span class="scm-row-actions">{actions}</span>
      <span class="scm-count">{count}</span>
    </div>
  );
}

/** The box for the message. It grows with it, up to ten lines. */
export function MessageBox({ value, placeholder, disabled, onInput, onFocus }: { value: string; placeholder: string; disabled?: boolean; onInput: (text: string) => void; onFocus: () => void }) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  void configuration.version.value;
  const size = settingValue("scm.inputFontSize", 13);
  const line = Math.round(size * 1.4);
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 10 * line + 8)}px`;
  }, [value, line]);
  return (
    <textarea
      ref={textarea}
      class="scm-message"
      style={{ fontSize: `${size}px`, lineHeight: `${line}px` }}
      rows={1}
      data-autofocus
      aria-label={t("Source Control Input")}
      aria-description={placeholder}
      placeholder={placeholder}
      disabled={disabled}
      value={value}
      onInput={(e) => onInput(e.currentTarget.value)}
      onFocus={() => {
        inputKey ??= createContextKey("scmRepository", false);
        inputKey.set(true);
        onFocus();
      }}
      onBlur={() => inputKey?.set(false)}
    />
  );
}
