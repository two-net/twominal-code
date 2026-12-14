// @ts-check
// Runs first in every page that an extension draws (webview, SRS EXT-9). It
// gives the page `acquireVsCodeApi`, keeps its colours those of the app, and
// tells the window what it cannot see in a frame: keys, links, the focus.
//
// The channel to the window stays in here, so what the page's own scripts say
// comes marked as theirs, and they do not press keys in the app.

/**
 * @param {{ token: string, state: unknown, theme: { kind: string, id: string, name: string, variables: Record<string, string> }, still: boolean, scroll: number }} given
 */
(function (given) {
  "use strict";
  const KINDS = ["vscode-light", "vscode-dark", "vscode-high-contrast", "vscode-high-contrast-light"];
  const { port1: port, port2 } = new MessageChannel();
  // Bound now: the page may put other functions in their place.
  const send = /** @type {(message: object, transfer: Transferable[]) => void} */ (port.postMessage.bind(port));
  const open = port.start.bind(port);
  /** @param {object} message @param {Transferable[]} [transfer] */
  const tell = (message, transfer = []) => send(message, transfer);
  window.parent.postMessage({ webview: given.token }, "*", [port2]);

  // ---- For the page ----

  let state = given.state;
  let acquired = false;
  const api = Object.freeze({
    /** @param {unknown} message @param {Transferable[]} [transfer] */
    postMessage: (message, transfer) => tell({ type: "message", message }, transfer),
    /** @param {unknown} next */
    setState: (next) => {
      state = next;
      // It is kept as text, so it may have in it what cannot be sent.
      tell({ type: "state", state: JSON.stringify(next) });
      return next;
    },
    getState: () => state,
  });
  Object.defineProperty(window, "acquireVsCodeApi", {
    value: () => {
      if (acquired) throw new Error("An instance of the VS Code API has already been acquired");
      acquired = true;
      return api;
    },
  });

  // ---- How it looks ----

  let { theme } = given;
  const root = document.documentElement;
  /** @type {string[]} */
  let set = [];
  const paintRoot = () => {
    for (const name of set) if (!(name in theme.variables)) root.style.removeProperty(name);
    set = Object.keys(theme.variables);
    for (const name of set) root.style.setProperty(name, theme.variables[name] ?? "");
    root.style.colorScheme = /light/.test(theme.kind) ? "light" : "dark";
  };
  const paintBody = () => {
    const { body } = document;
    if (!body) return false;
    body.classList.remove(...KINDS);
    body.classList.add(theme.kind);
    // High contrast with a light background counts as both, as in VS Code.
    if (theme.kind === "vscode-high-contrast-light") body.classList.add("vscode-high-contrast");
    body.classList.toggle("vscode-reduce-motion", given.still);
    Object.assign(body.dataset, { vscodeThemeKind: theme.kind, vscodeThemeName: theme.name, vscodeThemeId: theme.id });
    return true;
  };
  paintRoot();
  if (!paintBody()) {
    // Before the first script in the body runs.
    const observer = new MutationObserver(() => paintBody() && observer.disconnect());
    observer.observe(document, { childList: true, subtree: true });
  }

  // ---- Keys, the mouse and the focus ----

  /** @param {EventTarget | undefined} target */
  const isEditable = (target) => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && (target.isContentEditable || ("editContext" in target && !!target.editContext)));
  window.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.defaultPrevented) return;
    const { key, code, keyCode, ctrlKey, shiftKey, altKey, metaKey, repeat } = e;
    const typed = key.length === 1 && !ctrlKey && !metaKey && isEditable(e.composedPath()[0]);
    // What a browser would do by itself, and an editor should not.
    if ((ctrlKey || metaKey) && !altKey && /^(?:Key[FGOPRSWYZ]|Digit0|Equal|Minus)$/.test(code)) e.preventDefault();
    tell({ type: "key", typed, key: { key, code, keyCode, ctrlKey, shiftKey, altKey, metaKey, repeat } });
  });
  window.addEventListener("focus", () => tell({ type: "focus" }));
  window.addEventListener("blur", () => tell({ type: "blur" }));
  window.addEventListener("pointerdown", (e) => e.isTrusted && tell({ type: "press" }), true);

  /** @param {Event} e */
  const linkAt = (e) => /** @type {HTMLAnchorElement | undefined} */ (e.composedPath().find((node) => node instanceof Element && /^a$/i.test(node.tagName) && (node.hasAttribute("href") || node.hasAttribute("xlink:href"))));
  window.addEventListener("click", (e) => {
    const link = linkAt(e);
    if (!link || e.defaultPrevented) return;
    const written = link.getAttribute("href") ?? link.getAttribute("xlink:href") ?? "";
    if (written.startsWith("#")) {
      // With a <base>, the browser would go there.
      e.preventDefault();
      const name = decodeURIComponent(written.slice(1));
      const target = document.getElementById(name) ?? document.getElementsByName(name)[0];
      if (target) target.scrollIntoView();
      else if (!name || name === "top") window.scrollTo(0, 0);
      return;
    }
    if (/^(?:blob|data|javascript):/i.test(written)) return;
    e.preventDefault();
    // As it is written: a browser would put the parts of a command in another form.
    tell({ type: "link", href: /^[a-z][a-z0-9+.-]*:/i.test(written) ? written : link.href.toString() });
  });
  // A middle click would open it in this frame.
  window.addEventListener("auxclick", (e) => e.button === 1 && linkAt(e) && e.preventDefault());

  window.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    /** @type {Record<string, unknown>} */
    let context = {};
    for (const node of e.composedPath().reverse()) {
      if (!(node instanceof Element)) continue;
      const own = node.getAttribute("data-vscode-context");
      if (!own) continue;
      try {
        context = { ...context, ...JSON.parse(own) };
      } catch (error) {
        console.error("This data-vscode-context is no JSON:", own, error);
      }
    }
    const target = e.composedPath()[0];
    const editable = isEditable(target);
    const selected = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.selectionStart !== target.selectionEnd : !!window.getSelection()?.toString();
    tell({ type: "menu", context, editable, selected });
  });

  // ---- The clipboard, where the browser does not give it to a frame ----

  if (!navigator.clipboard) {
    let last = 0;
    /** @type {Map<number, (text: string) => void>} */
    const waiting = new Map();
    Object.defineProperty(navigator, "clipboard", {
      value: {
        /** @param {string} text */
        writeText: async (text) => tell({ type: "copy", text: String(text) }),
        readText: () =>
          new Promise((done) => {
            waiting.set(++last, done);
            tell({ type: "paste", id: last });
          }),
      },
    });
    port.addEventListener("message", ({ data }) => {
      if (data.type !== "pasted") return;
      waiting.get(data.id)?.(data.text);
      waiting.delete(data.id);
    });
  }

  // ---- From the window ----

  port.addEventListener("message", ({ data }) => {
    switch (data.type) {
      case "message":
        // An event from the page itself, like those that the page may wait for.
        window.postMessage(data.message, "*", data.transfer ?? []);
        break;
      case "theme":
        theme = data.theme;
        given.still = data.still;
        paintRoot();
        paintBody();
        break;
      case "do":
        document.execCommand(data.command, false, data.value);
        break;
      case "find": {
        const { find } = /** @type {{ find?: (text: string, matchCase: boolean, backwards: boolean, wrap: boolean) => boolean }} */ (/** @type {unknown} */ (window));
        const selection = window.getSelection();
        // While it is typed, the same place counts again.
        if (data.again && selection?.rangeCount) selection.collapseToStart();
        tell({ type: "found", found: !data.text || !!find?.call(window, data.text, false, !!data.backwards, true) });
        if (!data.text) selection?.removeAllRanges();
        break;
      }
    }
  });

  // ---- When it is there ----

  let ready = false;
  const onReady = () => {
    if (ready) return;
    ready = true;
    if (given.scroll) window.scrollTo(0, given.scroll);
    open();
    tell({ type: "ready" });
  };
  // Its scripts have run by then. A picture that takes long does not hold up messages.
  document.addEventListener("DOMContentLoaded", () => setTimeout(onReady, 200));
  window.addEventListener("load", onReady);
  let scrolling = 0;
  window.addEventListener("scroll", () => {
    clearTimeout(scrolling);
    scrolling = window.setTimeout(() => tell({ type: "scroll", at: window.scrollY }), 100);
  });
  // Another page comes, or this one again: that has a channel of its own.
  window.addEventListener("pagehide", (e) => e.isTrusted && tell({ type: "leaving" }));
})
