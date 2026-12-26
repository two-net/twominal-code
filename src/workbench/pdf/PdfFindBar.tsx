// The bar to find a text in a PDF.

import { useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { Codicon } from "../ui/labels";
import type { PdfInput } from "./pdfInput";
import type { PdfMatches } from "./pdfPages";

const TOGGLES = [
  ["matchCase", t("Match Case"), "case-sensitive"],
  ["wholeWord", t("Match Whole Word"), "whole-word"],
] as const;

export function matchesText({ current, total, searching }: PdfMatches): string {
  if (total) return t("{0} of {1}", current, total);
  return searching ? t("Searching...") : t("No results");
}

export function PdfFindBar({ input }: { input: PdfInput }) {
  const field = useRef<HTMLInputElement>(null);
  const asked = input.findAsked.value;
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [asked]);
  const { query } = input.find.value;
  const matches = input.pages.value?.matches.value;
  const none = !!matches && !matches.total && !matches.searching;
  return (
    <div class="terminal-find pdf-find" role="search">
      <div class="terminal-find-input">
        <input
          ref={field}
          type="text"
          placeholder={t("Find")}
          aria-label={t("Find")}
          aria-invalid={none}
          value={query.text}
          onInput={(e) => input.setQuery({ text: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Enter") input.findNext(e.shiftKey ? -1 : 1);
            else input.hideFind();
          }}
        />
        {TOGGLES.map(([name, title, icon]) => (
          <button key={name} type="button" class={`search-toggle${query[name] ? " checked" : ""}`} title={title} aria-label={title} aria-pressed={query[name]} onClick={() => input.setQuery({ [name]: !query[name] })}>
            <Codicon name={icon} />
          </button>
        ))}
      </div>
      <span class={`terminal-find-results${none ? " none" : ""}`} role="status">
        {matches && matchesText(matches)}
      </span>
      <button type="button" class="action-button" title={t("Previous Match (Shift+Enter)")} aria-label={t("Previous Match")} onClick={() => input.findNext(-1)}>
        <Codicon name="arrow-up" />
      </button>
      <button type="button" class="action-button" title={t("Next Match (Enter)")} aria-label={t("Next Match")} onClick={() => input.findNext(1)}>
        <Codicon name="arrow-down" />
      </button>
      <button type="button" class="action-button" title={t("Close (Escape)")} aria-label={t("Close")} onClick={() => input.hideFind()}>
        <Codicon name="close" />
      </button>
    </div>
  );
}
