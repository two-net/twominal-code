// Small shared pieces of UI: codicons, `$(icon)` labels and highlighted text.

import type { ComponentChildren } from "preact";
import type { Range } from "../../base/filters";

export function Codicon({ name, class: extra, title, style, "aria-label": ariaLabel }: { name: string; class?: string; title?: string; style?: Record<string, string>; "aria-label"?: string }) {
  const labelled = !!(title || ariaLabel);
  // "loading~spin": it turns.
  const [icon, modifier] = name.split("~");
  return <span class={`codicon codicon-${icon}${modifier ? ` codicon-modifier-${modifier}` : ""}${extra ? ` ${extra}` : ""}`} title={title} style={style} role={ariaLabel ? "img" : undefined} aria-label={ariaLabel} aria-hidden={labelled ? undefined : true} />;
}

/** Such a label without its icons: what is said of it. */
export const plainLabel = (text: string): string => text.replace(/\$\([a-z0-9-]+(?:~spin)?\)/g, " ").replace(/\s+/g, " ").trim();

/** Renders VS Code's "$(icon) text" label syntax. */
export function IconLabel({ text }: { text: string }) {
  const parts: ComponentChildren[] = [];
  const pattern = /\$\(([a-z0-9-]+(?:~spin)?)\)/g;
  let last = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(<Codicon name={m[1]} />);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** Text with `ranges` marked as matches. */
export function Highlighted({ text, ranges }: { text: string; ranges?: Range[] }) {
  if (!ranges || ranges.length === 0) return <>{text}</>;
  const parts: ComponentChildren[] = [];
  let last = 0;
  for (const [start, end] of ranges) {
    if (start > last) parts.push(text.slice(last, start));
    parts.push(<mark class="highlight">{text.slice(start, end)}</mark>);
    last = end;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
