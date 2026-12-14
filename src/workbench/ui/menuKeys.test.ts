// @vitest-environment happy-dom
// Alt on Windows: the menu bar gets what nothing in the page wants.
import { beforeEach, expect, it, vi } from "vitest";

const menuOpen = vi.hoisted(() => vi.fn(async (_letter: string | null) => undefined));
vi.mock("../../platform/ipc", async (original) => ({ ...(await original<object>()), menuOpen }));

const { setOS } = await import("../../base/os");
const { startMenuKeys } = await import("./menuKeys");

const press = (type: "keydown" | "keyup", key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
};
const asked = () => menuOpen.mock.calls.map(([letter]) => letter);
setOS("macos");
startMenuKeys();
press("keydown", "f", { altKey: true });
const elsewhere = asked();
setOS("windows");
startMenuKeys();
beforeEach(() => menuOpen.mockClear());

it("is only for Windows", () => expect(elsewhere).toEqual([]));

it("opens the menu with the letter", () => {
  press("keydown", "Alt", { altKey: true });
  expect(press("keydown", "F", { altKey: true }).defaultPrevented).toBe(true);
  press("keyup", "Alt");
  // With Cyrillic letters, too.
  press("keydown", "а", { altKey: true, code: "KeyF" });
  expect(asked()).toEqual(["f", "f"]);
});

it("leaves the keys that are used, and those of other modifiers", () => {
  const use = (e: Event) => e.preventDefault();
  document.body.addEventListener("keydown", use);
  press("keydown", "z", { altKey: true });
  document.body.removeEventListener("keydown", use);
  // Alt Gr writes a letter.
  press("keydown", "q", { altKey: true, ctrlKey: true });
  press("keydown", "f", { altKey: true, shiftKey: true });
  press("keydown", "f");
  press("keydown", "ArrowUp", { altKey: true });
  expect(asked()).toEqual([]);
});

it("goes to the menu bar with Alt alone", () => {
  press("keydown", "Alt", { altKey: true });
  press("keydown", "Alt", { altKey: true, repeat: true });
  press("keyup", "Alt");
  expect(asked()).toEqual([null]);
});

it("does not if something else was done meanwhile", () => {
  // Alt and a click puts another cursor.
  press("keydown", "Alt", { altKey: true });
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  press("keydown", "Alt", { altKey: true, repeat: true });
  press("keyup", "Alt");
  press("keydown", "Alt", { altKey: true });
  press("keydown", "ArrowUp", { altKey: true });
  press("keyup", "Alt");
  // Another window came to the front.
  press("keydown", "Alt", { altKey: true });
  window.dispatchEvent(new Event("blur"));
  press("keyup", "Alt");
  expect(asked()).toEqual([]);
});
