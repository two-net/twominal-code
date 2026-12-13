// The text of a page that an extension draws, as the server gives it out:
// the extension's HTML with ours before it.

import css from "./page.css?raw";
import prelude from "./prelude.js?raw";
import type { PageTheme } from "../themes/pageTheme";

export interface PageStart {
  token: string;
  /** What the page kept last time. */
  state: unknown;
  theme: PageTheme;
  /** Without movement. */
  still: boolean;
  scroll: number;
}

/** JSON inside of a script. */
const inScript = (value: unknown) => (JSON.stringify(value) ?? "undefined").replace(/</g, "\\u003c");

const DOCTYPE = /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i;

/**
 * The page and, if it may not run scripts of its own, the policy that lets
 * ours run and no other.
 */
export function composePage(html: string, start: PageStart, { scripts, forms, nonce }: { scripts: boolean; forms: boolean; nonce: string }): { html: string; policy: string | undefined } {
  const own = `<!DOCTYPE html><style>${css}</style><script nonce="${nonce}">${prelude.trim().replace(/;$/, "")}(${inScript(start)});document.currentScript.remove();</script>`;
  const policy = [!scripts && `script-src 'nonce-${nonce}'`, !forms && "form-action 'none'"].filter(Boolean).join("; ");
  return { html: own + html.replace(DOCTYPE, ""), policy: policy || undefined };
}
