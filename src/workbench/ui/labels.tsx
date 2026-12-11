// Small shared pieces of UI: codicons, `$(icon)` labels and highlighted text.

import type { ComponentChildren } from "preact";
import type { Range } from "../../base/filters";

export function Codicon({ name, class: extra, title }: { name: string; class?: string; title?: string }) {
  return <span class={`codicon codicon-${name}${extra ? ` ${extra}` : ""}`} title={title} aria-hidden={title ? undefined : true} />;
}

/** Renders VS Code's "$(icon) text" label syntax. */
export function IconLabel({ text }: { text: string }) {
  const parts: ComponentChildren[] = [];
  const pattern = /\$\(([a-z0-9-]+(?:~spin)?)\)/g;
  let last = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const [name, spin] = m[1].split("~");
    parts.push(<Codicon name={name} class={spin ? "codicon-modifier-spin" : undefined} />);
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
