// The bar to find and replace in the cells of a notebook (SRS EXT-15).

import { useLayoutEffect, useRef } from "preact/hooks";
import { Codicon } from "../ui/labels";
import type { FindOptions, NotebookFind } from "./notebookFind";

const TOGGLES: readonly [keyof FindOptions, string, string][] = [
  ["matchCase", "Match Case", "case-sensitive"],
  ["wholeWord", "Match Whole Word", "whole-word"],
  ["regex", "Use Regular Expression", "regex"],
];

export function NotebookFindBar({ find }: { find: NotebookFind }) {
  const input = useRef<HTMLInputElement>(null);
  const asked = find.asked.value;
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [asked]);
  const onKey = (e: KeyboardEvent, onEnter: () => void) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Enter") onEnter();
    else find.hide();
  };
  const replacing = find.replacing.value;
  const none = !!find.text.value && !find.matches.value.length;
  return (
    <div class="terminal-find notebook-find" role="search">
      <button type="button" class="action-button" title="Toggle Replace" aria-label="Toggle Replace" aria-expanded={replacing} onClick={() => (find.replacing.value = !replacing)}>
        <Codicon name={replacing ? "chevron-down" : "chevron-right"} />
      </button>
      <div class="notebook-find-rows">
        <div class="notebook-find-row">
          <div class="terminal-find-input">
            <input
              ref={input}
              type="text"
              placeholder="Find"
              aria-label="Find"
              aria-invalid={none}
              value={find.text.value}
              onInput={(e) => find.setText(e.currentTarget.value)}
              onKeyDown={(e) => {
                const back = e.shiftKey;
                onKey(e, () => find.go(back ? -1 : 1));
              }}
            />
            {TOGGLES.map(([name, title, icon]) => (
              <button key={name} type="button" class={`search-toggle${find.options.value[name] ? " checked" : ""}`} title={title} aria-label={title} aria-pressed={find.options.value[name]} onClick={() => find.setOption(name)}>
                <Codicon name={icon} />
              </button>
            ))}
          </div>
          <span class={`terminal-find-results${none ? " none" : ""}`} role="status">
            {find.text.value && find.label.value}
          </span>
          <button type="button" class="action-button" title="Previous Match (Shift+Enter)" aria-label="Previous Match" onClick={() => find.go(-1)}>
            <Codicon name="arrow-up" />
          </button>
          <button type="button" class="action-button" title="Next Match (Enter)" aria-label="Next Match" onClick={() => find.go(1)}>
            <Codicon name="arrow-down" />
          </button>
          <button type="button" class="action-button" title="Close (Escape)" aria-label="Close" onClick={() => find.hide()}>
            <Codicon name="close" />
          </button>
        </div>
        {replacing && (
          <div class="notebook-find-row">
            <div class="terminal-find-input">
              <input type="text" placeholder="Replace" aria-label="Replace" value={find.replacement.value} onInput={(e) => (find.replacement.value = e.currentTarget.value)} onKeyDown={(e) => onKey(e, () => find.replace())} />
            </div>
            <button type="button" class="action-button" title="Replace (Enter)" aria-label="Replace" onClick={() => find.replace()}>
              <Codicon name="replace" />
            </button>
            <button type="button" class="action-button" title="Replace All" aria-label="Replace All" onClick={() => find.replaceAll()}>
              <Codicon name="replace-all" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
