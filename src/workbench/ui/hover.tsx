// What is told about something when the mouse rests on it. A short text can
// be a plain `title`; this is for texts with links, pictures and code, and
// for those that have to be asked for first. A command shows the same about
// what has the keyboard focus.

import { signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { renderMarkdown } from "monaco-editor/base/browser/markdownRenderer";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IHoverService } from "monaco-editor/platform/hover/browser/hover";
import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { executeCommand, followCommandLink, registerCommand } from "../commands";
import { findLanguage } from "../../editor-core/languages";
import { commandOfLink } from "../views/paneRegistry";
import { focusedRow } from "./rowKeys";

export type HoverText = string | monaco.IMarkdownString;
type Content = () => HoverText | undefined | Promise<HoverText | undefined>;

interface Shown {
  text: HoverText;
  /** Where the thing is. */
  at: DOMRect;
  beside: boolean;
  /** A key asked for it: it has the focus until it closes. */
  focus?: boolean;
}

const shown = signal<Shown | undefined>(undefined);
const WAIT = 500;
/** Time to get from the thing to what is told about it. */
const GRACE = 200;
let timer: ReturnType<typeof setTimeout> | undefined;
/** What the mouse is over. */
let over: Element | undefined;

/** Where the focus goes back to. */
let before: HTMLElement | undefined;

export function hideHover(): void {
  clearTimeout(timer);
  over = undefined;
  shown.value = undefined;
}
const leave = () => {
  over = undefined;
  clearTimeout(timer);
  timer = setTimeout(hideHover, GRACE);
};

const isEmpty = (text: HoverText | undefined) => !(typeof text === "object" ? text.value : text)?.trim();

/** What a key asks an element for, see `showFocusedHover`. */
const ASKED = "showhover";

/** For an element: tells `content` when the mouse rests on it. `beside` puts it to the side, as for rows, which have others beneath them. */
export function hover(content: Content, { beside = false }: { beside?: boolean } = {}) {
  return {
    onMouseEnter: (e: MouseEvent) => {
      const element = e.currentTarget as HTMLElement;
      clearTimeout(timer);
      over = element;
      timer = setTimeout(
        () =>
          void (async () => {
            const text = await Promise.resolve(content()).catch(() => undefined);
            if (over !== element || !element.isConnected) return;
            shown.value = isEmpty(text) ? undefined : { text: text!, at: element.getBoundingClientRect(), beside };
          })(),
        shown.peek() ? GRACE : WAIT,
      );
    },
    onMouseLeave: leave,
    onMouseDown: hideHover,
    [`on${ASKED}`]: (e: Event) => {
      const element = e.currentTarget as HTMLElement;
      e.preventDefault();
      e.stopPropagation();
      void Promise.resolve(content())
        .catch(() => undefined)
        .then((text) => showAt(element, isEmpty(text) ? element.title : text!, beside));
    },
  };
}

function showAt(element: HTMLElement, text: HoverText, beside: boolean): void {
  if (isEmpty(text) || !element.isConnected) return;
  hideHover();
  before = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  shown.value = { text, at: element.getBoundingClientRect(), beside, focus: true };
}

/** Shows what is told about the element with the focus, and goes there. */
function showFocusedHover(): void {
  const row = focusedRow();
  if (!row || !row.dispatchEvent(new CustomEvent(ASKED, { bubbles: true, cancelable: true }))) return;
  const titled = row.closest<HTMLElement>("[title]:not([title=''])") ?? row.querySelector<HTMLElement>("[title]:not([title=''])");
  if (titled) showAt(titled, titled.title, false);
}

export function startHovers(): void {
  // Monaco's own service adds a command of this name when it is first used,
  // and of two the last one counts. So it has to be there before ours.
  StandaloneServices.get(IHoverService).hideHover();
  registerCommand({ id: "workbench.action.showHover", title: t("Show or Focus Hover"), category: t("View"), run: showFocusedHover });
}

/** Follows a link of a text. Commands run only if whoever wrote it may have them run. */
export function followLink(target: string, isTrusted: monaco.IMarkdownString["isTrusted"]): void {
  const command = commandOfLink(target);
  if (!command) return void executeCommand("vscode.open", target);
  const allowed = isTrusted === true || (typeof isTrusted === "object" && isTrusted.enabledCommands.includes(command.id));
  if (allowed) followCommandLink(command);
}

function codeBlock(language: string, text: string): HTMLElement {
  const block = document.createElement("pre");
  block.textContent = text;
  const known = language ? findLanguage(language) : undefined;
  // Monaco escapes the text it colours.
  if (known) void monaco.editor.colorize(text, known.id, {}).then((html) => (block.innerHTML = html), () => undefined);
  return block;
}

export function HoverText({ text }: { text: HoverText }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof text === "string") return undefined;
    const element = ref.current!;
    const { dispose } = renderMarkdown(
      { value: text.value, isTrusted: !!text.isTrusted, supportHtml: text.supportHtml, supportThemeIcons: text.supportThemeIcons },
      { codeBlockRendererSync: codeBlock, actionHandler: (target) => followLink(target, text.isTrusted) },
      element,
    );
    return () => {
      dispose();
      element.replaceChildren();
    };
  }, [text]);
  return typeof text === "string" ? <div class="hover-text">{text}</div> : <div ref={ref} class="hover-text hover-markdown" />;
}

/** What a text says, without its Markdown: for where there is only a line for it. */
export function plainText(text: HoverText): string {
  if (typeof text === "string") return text;
  // Nothing is fetched for pictures that nobody sees.
  const { element, dispose } = renderMarkdown({ value: text.value, supportHtml: text.supportHtml, supportThemeIcons: text.supportThemeIcons }, { sanitizerConfig: { remoteImageIsAllowed: () => false } });
  for (const start of element.querySelectorAll("br, pre, ul, ol, table, blockquote")) start.before("\n");
  dispose();
  return element.textContent!.trim();
}

const GAP = 4;

/** Draws what is told, once for the window. */
export function HoverLayer() {
  const now = shown.value;
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!now || !element) return undefined;
    const { at, beside } = now;
    const { width, height } = element.getBoundingClientRect();
    const place = (start: number, size: number, all: number) => Math.max(GAP, Math.min(start, all - size - GAP));
    if (beside) {
      const right = at.right + width + GAP < window.innerWidth;
      element.style.left = `${right ? at.right + GAP : Math.max(GAP, at.left - width - GAP)}px`;
      element.style.top = `${place(at.top, height, window.innerHeight)}px`;
    } else {
      const beneath = at.bottom + height + GAP < window.innerHeight;
      element.style.left = `${place(at.left, width, window.innerWidth)}px`;
      element.style.top = `${beneath ? at.bottom + GAP : Math.max(GAP, at.top - height - GAP)}px`;
    }
    element.style.visibility = "visible";
    const stop = new AbortController();
    const options = { capture: true, signal: stop.signal };
    if (now.focus) {
      element.focus({ preventScroll: true });
      element.addEventListener("focusout", (e) => !element.contains(e.relatedTarget as Node | null) && hideHover(), options);
    }
    window.addEventListener(
      "keydown",
      (e) => {
        if (!now.focus) return hideHover();
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        hideHover();
        before?.focus();
      },
      options,
    );
    // Also when something else loses the focus, but not to this.
    window.addEventListener("blur", (e) => (!now.focus || e.target === window) && hideHover(), options);
    window.addEventListener("wheel", (e) => !element.contains(e.target as Node) && hideHover(), options);
    return () => stop.abort();
  }, [now]);
  if (!now) return null;
  return (
    <div ref={box} class="hover-box" role="tooltip" tabIndex={-1} style={{ visibility: "hidden" }} onMouseEnter={() => clearTimeout(timer)} onMouseLeave={() => !now.focus && leave()}>
      <HoverText text={now.text} />
    </div>
  );
}
