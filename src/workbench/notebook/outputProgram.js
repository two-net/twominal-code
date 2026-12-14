// @ts-check
// Runs in the page of a notebook, behind its cells (SRS EXT-15). It loads
// the renderers of extensions and gives them a place for each output and
// each rendered text. Where those places are is up to the window; how high
// they are is found out here.
//
// The names of classes, ids and variables are those that renderers for
// VS Code look for, such as #container and .output.

/**
 * @typedef {{ id: string, mime: string, renderer?: string, data: Uint8Array, metadata?: unknown, more?: Uint8Array }} Item
 *   `more`: what came at the end, if the rest is the same as before. `data` is empty then.
 * @typedef {{ zone: string, top: number, text: boolean, items: Item[] }} Zone
 * @typedef {{ id: string, address: string, extends?: string, messages: boolean }} Renderer
 * @typedef {{ renderers: Renderer[], settings: Record<string, unknown>, variables: Record<string, string>, trusted: boolean }} Start
 * @typedef {import("vscode-notebook-renderer").RendererApi} RendererApi
 */

/** @param {Start} given */
(function (given) {
  "use strict";
  const api = /** @type {{ acquireVsCodeApi(): { postMessage(message: unknown): void, setState(state: unknown): void, getState(): unknown } }} */ (/** @type {unknown} */ (window)).acquireVsCodeApi();
  /** @param {object} message */
  const tell = (message) => api.postMessage(message);
  const container = /** @type {HTMLElement} */ (document.getElementById("container"));

  /** The API's way to listen. @template T */
  class Emitter {
    constructor() {
      /** @type {Set<(value: T) => void>} */
      this.listeners = new Set();
      /** @type {(listener: (value: T) => void, self?: unknown, store?: { dispose(): void }[]) => { dispose(): void }} */
      this.event = (listener, self, store) => {
        const own = /** @param {T} value */ (value) => listener.call(self, value);
        this.listeners.add(own);
        const registration = { dispose: () => void this.listeners.delete(own) };
        store?.push(registration);
        return registration;
      };
    }
    /** @param {T} value */
    fire(value) {
      for (const listener of [...this.listeners]) {
        try {
          listener(value);
        } catch (error) {
          console.error(error);
        }
      }
    }
  }

  // ---- Renderers ----

  /** @type {Map<string, Renderer>} */
  const known = new Map();
  /** @type {Map<string, Promise<RendererApi | undefined>>} */
  const started = new Map();
  /** @type {Map<string, Promise<RendererApi | undefined>>} */
  const whole = new Map();
  /** @type {Map<string, Emitter<unknown>>} */
  const messages = new Map();
  let { settings } = given;
  const settingsChanged = /** @type {Emitter<Record<string, unknown>>} */ (new Emitter());

  /** @param {Renderer} renderer */
  const contextOf = ({ id, messages: talks }) => {
    const states = () => /** @type {Record<string, unknown>} */ (api.getState() ?? {});
    /** @type {Emitter<unknown>} */
    const received = new Emitter();
    if (talks) messages.set(id, received);
    return Object.freeze({
      /** @param {unknown} state */
      setState: (state) => api.setState({ ...states(), [id]: state }),
      getState: () => states()[id],
      /** @param {string} other */
      getRenderer: (other) => start(other),
      workspace: Object.freeze({ isTrusted: given.trusted }),
      get settings() {
        return settings;
      },
      onDidChangeSettings: settingsChanged.event,
      ...(talks && { postMessage: /** @param {unknown} message */ (message) => tell({ type: "message", renderer: id, message }), onDidReceiveMessage: received.event }),
    });
  };

  /** The renderer, without what others add to it: they ask for it themselves. @param {string} id */
  const start = (id) => {
    const renderer = known.get(id);
    if (!renderer) return Promise.resolve(undefined);
    let found = started.get(id);
    if (!found) {
      found = import(/* @vite-ignore */ renderer.address).then(({ activate }) => activate?.(contextOf(renderer)));
      started.set(id, found);
    }
    return found;
  };
  /** With what others add to it. @param {string} id */
  const load = (id) => {
    let found = whole.get(id);
    if (!found) {
      found = start(id).then(async (renderer) => {
        const others = [...known.values()].filter((one) => one.extends === id);
        await Promise.all(others.map((one) => start(one.id).catch((error) => console.error(`The renderer ${one.id} could not start.`, error))));
        return renderer;
      });
      whole.set(id, found);
    }
    return found;
  };
  /** @param {Renderer[]} renderers */
  const add = (renderers) => {
    for (const renderer of renderers) {
      if (known.has(renderer.id)) continue;
      known.set(renderer.id, renderer);
      // One that comes later adds to what is there.
      if (renderer.extends && whole.has(renderer.extends)) void start(renderer.id).catch((error) => console.error(error));
    }
  };
  add(given.renderers);

  // ---- Items ----

  /** @typedef {{ item: Item, element: HTMLElement, holder: HTMLElement, decoder: TextDecoder, text: string | undefined, abort: AbortController }} Shown */

  /** A part of a letter at the end waits for the rest of it. @param {Shown} shown */
  const textOf = (shown) => (shown.text ??= shown.decoder.decode(shown.item.data, { stream: true }));
  /** @param {Shown} shown @param {string | undefined} appended */
  const outputItem = (shown, appended) => {
    const { id, mime, metadata, data } = shown.item;
    const text = () => textOf(shown);
    return Object.freeze({ id, mime, metadata, text, json: () => JSON.parse(text()), data: () => data, blob: () => new Blob([/** @type {BlobPart} */ (data)], { type: mime }), appendedText: () => appended });
  };

  /** What no extension draws. @param {Item} item @param {HTMLElement} element */
  const drawPlainly = (item, element) => {
    const text = () => new TextDecoder().decode(item.data);
    if (item.mime.startsWith("image/")) {
      const image = document.createElement("img");
      const address = URL.createObjectURL(new Blob([/** @type {BlobPart} */ (item.data)], { type: item.mime }));
      image.onload = image.onerror = () => URL.revokeObjectURL(address);
      image.src = address;
      image.alt = "Picture without a description";
      element.replaceChildren(image);
      return;
    }
    const pre = document.createElement("pre");
    pre.className = "plain";
    if (item.mime === "application/vnd.code.notebook.error") {
      const { name, message, stack } = JSON.parse(text());
      pre.textContent = stack || [name, message].filter(Boolean).join(": ");
      pre.classList.add("failure");
    } else pre.textContent = text();
    element.replaceChildren(pre);
  };

  /** @param {Shown} shown @param {string} [appended] */
  const draw = async (shown, appended) => {
    const { item, element, abort } = shown;
    try {
      const renderer = item.renderer === undefined ? undefined : await load(item.renderer);
      if (abort.signal.aborted) return;
      if (renderer?.renderOutputItem) await renderer.renderOutputItem(outputItem(shown, appended), element, abort.signal);
      else drawPlainly(item, element);
    } catch (error) {
      if (abort.signal.aborted) return;
      console.error(error);
      const pre = document.createElement("pre");
      pre.className = "plain failure";
      pre.textContent = `This output cannot be shown: ${error instanceof Error ? error.message : String(error)}`;
      element.replaceChildren(pre);
    }
  };
  /** @param {Shown} shown */
  const drop = (shown) => {
    shown.abort.abort();
    shown.holder.remove();
    const { renderer, id } = shown.item;
    if (renderer !== undefined) void started.get(renderer)?.then((one) => one?.disposeOutputItem?.(id)).catch((error) => console.error(error));
  };

  // ---- Zones: the place for a cell's outputs, or for its rendered text ----

  /** @typedef {{ name: string, element: HTMLElement, text: boolean, items: Shown[], work: Promise<void> }} Place */
  /** @type {Map<string, Place>} */
  const places = new Map();
  /** @type {Map<string, number>} */
  const heights = new Map();

  const sizes = new ResizeObserver((entries) => {
    /** @type {[string, number][]} */
    const changed = [];
    for (const { target } of entries) {
      const name = /** @type {HTMLElement} */ (target).dataset.zone ?? "";
      const place = places.get(name);
      if (place?.element !== target) continue;
      const height = Math.ceil(target.getBoundingClientRect().height);
      if (heights.get(name) === height) continue;
      heights.set(name, height);
      changed.push([name, height]);
    }
    if (changed.length) tell({ type: "sizes", sizes: changed });
  });

  /** @param {string} name @param {boolean} text @returns {Place} */
  const placeFor = (name, text) => {
    const found = places.get(name);
    if (found) return found;
    const element = document.createElement("div");
    element.className = `cell_container ${text ? "text" : "outputs"}`;
    element.dataset.zone = name;
    element.tabIndex = -1;
    container.append(element);
    const place = { name, element, text, items: [], work: Promise.resolve() };
    places.set(name, place);
    return place;
  };
  /** @param {string} name */
  const remove = (name) => {
    const place = places.get(name);
    if (!place) return;
    places.delete(name);
    heights.delete(name);
    sizes.unobserve(place.element);
    for (const shown of place.items) drop(shown);
    place.element.remove();
  };

  /** @param {Place} place @param {Item[]} items */
  const fill = async (place, items) => {
    const before = place.items;
    /** @type {{ shown: Shown, appended?: string }[]} */
    const work = [];
    place.items = items.map((item) => {
      const old = before.find(({ item: one }) => one.id === item.id && one.mime === item.mime && one.renderer === item.renderer);
      if (old) {
        // The renderer gets the same element again, and changes what is in it.
        /** @type {string | undefined} */
        let appended;
        if (item.more) {
          const start = textOf(old);
          appended = old.decoder.decode(item.more, { stream: true });
          old.text = start + appended;
          old.item = { ...item, more: undefined, data: joined(old.item.data, item.more) };
        } else {
          old.item = item;
          old.text = undefined;
          old.decoder = new TextDecoder();
        }
        work.push({ shown: old, appended });
        return old;
      }
      const holder = document.createElement("div");
      holder.className = "output_container";
      const element = document.createElement("div");
      element.className = place.text ? "preview" : "output";
      holder.append(element);
      const shown = { item, element, holder, decoder: new TextDecoder(), text: undefined, abort: new AbortController() };
      work.push({ shown });
      return shown;
    });
    for (const shown of before) if (!place.items.includes(shown)) drop(shown);
    // Only what is not where it belongs moves: a frame in an output would load again.
    place.items.forEach(({ holder }, i) => {
      if (place.element.children[i] !== holder) place.element.insertBefore(holder, place.element.children[i] ?? null);
    });
    // One after the other: what a program prints goes on in the output before.
    for (const { shown, appended } of work) await draw(shown, appended);
  };
  /** @param {Uint8Array} a @param {Uint8Array} b */
  const joined = (a, b) => {
    const all = new Uint8Array(a.length + b.length);
    all.set(a);
    all.set(b, a.length);
    return all;
  };

  // ---- From the window ----

  /** @param {Record<string, string>} variables */
  const setVariables = (variables) => {
    for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value);
  };
  setVariables(given.variables);

  window.addEventListener("message", ({ data, source }) => {
    // The prelude passes on what the window says as a message of this page. A frame in an output is another one.
    if (source !== window || typeof data !== "object" || data === null) return;
    switch (data.type) {
      case "renderers":
        return add(data.renderers);
      case "settings":
        settings = data.settings;
        setVariables(data.variables);
        return settingsChanged.fire(settings);
      case "show":
        for (const { zone, top, text, items } of /** @type {Zone[]} */ (data.zones)) {
          const place = placeFor(zone, text);
          place.element.style.top = `${top}px`;
          place.element.classList.remove("hidden");
          place.work = place.work.then(() => fill(place, items)).then(() => {
            if (places.get(zone) === place) sizes.observe(place.element);
          });
        }
        return;
      case "place":
        for (const [zone, top] of /** @type {[string, number][]} */ (data.tops)) {
          const place = places.get(zone);
          if (place) place.element.style.top = `${top}px`;
        }
        return;
      case "hide":
        for (const zone of data.zones) places.get(zone)?.element.classList.add("hidden");
        return;
      case "remove":
        return data.zones.forEach(remove);
      case "focus": {
        const place = places.get(data.zone);
        const inside = /** @type {HTMLElement | null | undefined} */ (place?.element.querySelector("a[href], button, input, select, textarea, [tabindex='0']"));
        return (inside ?? place?.element)?.focus();
      }
      case "message":
        return messages.get(data.renderer)?.fire(data.message);
    }
  });

  // ---- What the user does ----

  /** @param {Event} e */
  const zoneOf = (e) => /** @type {HTMLElement | undefined} */ (e.composedPath().find((node) => node instanceof HTMLElement && node.dataset.zone !== undefined))?.dataset.zone;
  window.addEventListener("pointerdown", (e) => {
    const zone = zoneOf(e);
    if (zone && e.button === 0) tell({ type: "press", zone, extend: e.shiftKey, toggle: e.metaKey || e.ctrlKey });
  }, true);
  window.addEventListener("dblclick", (e) => {
    const zone = zoneOf(e);
    if (!zone || !places.get(zone)?.text) return;
    window.getSelection()?.removeAllRanges();
    tell({ type: "open", zone });
  });
  /** @type {string | undefined} */
  let over;
  /** @param {string | undefined} zone */
  const hover = (zone) => {
    if (zone === over) return;
    over = zone;
    tell({ type: "hover", zone });
  };
  window.addEventListener("pointerover", (e) => hover(zoneOf(e)));
  document.documentElement.addEventListener("pointerleave", () => hover(undefined));

  let typing = false;
  const checkTyping = () => {
    /** @type {Element | null} */
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const now = document.hasFocus() && ((active instanceof HTMLInputElement && !/^(?:button|checkbox|radio|submit|reset|range|color|file)$/.test(active.type)) || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && (active.isContentEditable || ("editContext" in active && !!active.editContext))));
    if (now === typing) return;
    typing = now;
    tell({ type: "typing", typing });
  };
  for (const type of ["focusin", "focusout", "focus", "blur"]) window.addEventListener(type, () => setTimeout(checkTyping), true);

  // A heading of another cell: it is in this page, but the window scrolls.
  window.addEventListener("click", (e) => {
    const link = /** @type {Element | undefined} */ (e.composedPath().find((node) => node instanceof Element && /^a$/i.test(node.tagName)));
    const written = link?.getAttribute("href");
    if (!written?.startsWith("#") || written.length < 2) return;
    for (const { name, element, items } of places.values()) {
      for (const id of new Set([written.slice(1), decodeURIComponent(written.slice(1))])) {
        const roots = [element, ...items.flatMap((shown) => shown.element.shadowRoot ?? [])];
        const target = roots.map((root) => root.querySelector(`[id="${CSS.escape(id)}"], [name="${CSS.escape(id)}"]`)).find((one) => one);
        if (!target) continue;
        e.preventDefault();
        tell({ type: "reveal", zone: name, top: target.getBoundingClientRect().top - element.getBoundingClientRect().top });
        return;
      }
    }
  }, true);

  tell({ type: "there" });
})
