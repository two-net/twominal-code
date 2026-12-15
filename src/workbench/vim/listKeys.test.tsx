// @vitest-environment happy-dom
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({ readTextFile: async (path: string) => files.get(path) ?? null }));
let inChordMode = false;
const toWorkbench: string[] = [];
vi.mock("../services", () => ({
  keybindingService: () => ({
    get inChordMode() {
      return inChordMode;
    },
    dispatchEvent: (e: { browserEvent: KeyboardEvent }) => (toWorkbench.push(e.browserEvent.key), false),
  }),
}));

const { configuration } = await import("../config/configuration");
const { startKeyboardDispatcher } = await import("../keybindings/dispatcher");
const { moveBetweenRows } = await import("../ui/rowKeys");
const { startListKeys } = await import("./listKeys");
const { VIM_ENABLED, VIM_HANDLE_KEYS } = await import("./vimMode");

startListKeys();
startKeyboardDispatcher();

async function settings(value: object): Promise<void> {
  files.set("/s.json", JSON.stringify(value));
  await configuration.loadUser("/s.json");
}

const seen: string[] = [];
let root: HTMLElement;
/** Presses a key where the focus is; true if something took it. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  return !document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}
const focused = () => document.activeElement?.textContent;

beforeEach(async () => {
  inChordMode = false;
  seen.length = toWorkbench.length = 0;
  await settings({ [VIM_ENABLED]: true });
  root = document.body.appendChild(document.createElement("div"));
  render(
    <>
      <div
        id="list"
        data-vim-keys
        onKeyDown={(e) => {
          seen.push(e.key);
          moveBetweenRows(e, ".row");
        }}
      >
        {["a", "b", "c", "d"].map((name) => (
          <div key={name} class="row" tabIndex={0}>
            {name}
          </div>
        ))}
        <input id="rename" />
      </div>
      <input id="palette" data-vim-keys="text" onKeyDown={(e) => void seen.push(e.key)} />
      <button id="outside" onKeyDown={(e) => void seen.push(e.key)} />
    </>,
    root,
  );
  root.querySelector<HTMLElement>(".row")!.focus();
});
afterEach(() => {
  render(null, root);
  root.remove();
});

describe("Vim's keys in a list (VIM-10)", () => {
  it("work in Monaco's lists inside an editor, whose text they leave alone", () => {
    const editor = root.appendChild(document.createElement("div"));
    editor.className = "monaco-editor";
    editor.innerHTML = '<div class="monaco-list" tabindex="0"></div><textarea></textarea>';
    editor.addEventListener("keydown", (e) => void seen.push(e.key));
    editor.querySelector("div")!.focus();
    press("j");
    editor.querySelector("textarea")!.focus();
    expect(press("j")).toBe(false);
    expect([seen, toWorkbench]).toEqual([["ArrowDown", "j"], []]);
    editor.remove();
  });

  it("move as the list's own keys do", () => {
    expect(press("j")).toBe(true);
    expect(focused()).toBe("b");
    press("G");
    expect(focused()).toBe("d");
    press("k");
    expect(focused()).toBe("c");
    press("g");
    expect(focused()).toBe("c");
    press("g");
    expect(focused()).toBe("a");
    expect(seen).toEqual(["ArrowDown", "End", "ArrowUp", "Home"]);
  });

  it("open, fold and page", () => {
    for (const key of ["h", "l", "o"]) press(key);
    for (const key of ["d", "u", "f", "b"]) press(key, { ctrlKey: true });
    expect(seen).toEqual(["ArrowLeft", "ArrowRight", "Enter", "PageDown", "PageUp", "PageDown", "PageUp"]);
  });

  it("leave `/`, unknown letters and other modifiers to the list", () => {
    press("/");
    press("x");
    press("j", { metaKey: true });
    press("j", { altKey: true });
    expect(seen).toEqual(["/", "x", "j", "j"]);
  });

  it("need both g's in the same list, close together", () => {
    press("G");
    press("g");
    press("k");
    press("g");
    expect(focused()).toBe("c");
  });

  it("are text in a name being edited", () => {
    root.querySelector<HTMLElement>("#rename")!.focus();
    expect(press("j")).toBe(false);
    expect(seen).toEqual(["j"]);
  });

  it("move in a palette only with Ctrl", () => {
    root.querySelector<HTMLElement>("#palette")!.focus();
    expect(press("j")).toBe(false);
    for (const key of ["j", "k", "n", "p"]) expect(press(key, { ctrlKey: true })).toBe(true);
    press("d", { ctrlKey: true });
    expect(seen).toEqual(["j", "ArrowDown", "ArrowUp", "ArrowDown", "ArrowUp", "d"]);
  });

  it("come before the workbench's keybindings, but not in the middle of a chord", () => {
    press("d", { ctrlKey: true });
    expect(toWorkbench).not.toContain("d");
    inChordMode = true;
    press("j");
    expect(toWorkbench).toContain("j");
    expect(focused()).not.toBe("b");
  });

  it("can be left to the workbench one by one", async () => {
    await settings({ [VIM_ENABLED]: true, [VIM_HANDLE_KEYS]: { "<C-f>": false } });
    press("f", { ctrlKey: true });
    press("d", { ctrlKey: true });
    expect(seen).toEqual(["f", "PageDown"]);
  });

  it("do nothing elsewhere, or with Vim mode off", async () => {
    root.querySelector<HTMLElement>("#outside")!.focus();
    press("j");
    await settings({ [VIM_ENABLED]: false });
    root.querySelector<HTMLElement>(".row")!.focus();
    press("j");
    expect(seen).toEqual(["j", "j"]);
  });
});
