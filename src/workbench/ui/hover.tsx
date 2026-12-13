// What is told about something when the mouse rests on it. A short text can
// be a plain `title`; this is for texts with links, pictures and code, and
// for those that have to be asked for first.

import { signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { renderMarkdown } from "monaco-editor/base/browser/markdownRenderer";
import { monaco } from "../../editor-core/monaco";
import { executeCommand } from "../commands";
import { findLanguage } from "../../editor-core/languages";
import { commandOfLink } from "../views/paneRegistry";

export type HoverText = string | monaco.IMarkdownString;
type Content = () => HoverText | undefined | Promise<HoverText | undefined>;

interface Shown {
  text: HoverText;
  /** Where the thing is. */
  at: DOMRect;
  beside: boolean;
}

const shown = signal<Shown | undefined>(undefined);
const WAIT = 500;
/** Time to get from the thing to what is told about it. */
const GRACE = 200;
let timer: ReturnType<typeof setTimeout> | undefined;
/** What the mouse is over. */
let over: Element | undefined;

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
  };
}

/** Follows a link of a text. Commands run only if whoever wrote it may have them run. */
export function followLink(target: string, isTrusted: monaco.IMarkdownString["isTrusted"]): void {
  const command = commandOfLink(target);
  if (!command) return void executeCommand("vscode.open", target);
  const allowed = isTrusted === true || (typeof isTrusted === "object" && isTrusted.enabledCommands.includes(command.id));
  if (allowed) void executeCommand(command.id, ...command.args);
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
    window.addEventListener("keydown", hideHover, options);
    window.addEventListener("blur", hideHover, options);
    window.addEventListener("wheel", (e) => !element.contains(e.target as Node) && hideHover(), options);
    return () => stop.abort();
  }, [now]);
  if (!now) return null;
  return (
    <div ref={box} class="hover-box" role="tooltip" style={{ visibility: "hidden" }} onMouseEnter={() => clearTimeout(timer)} onMouseLeave={leave}>
      <HoverText text={now.text} />
    </div>
  );
}
