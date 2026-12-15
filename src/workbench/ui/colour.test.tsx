// @vitest-environment happy-dom
// No state by its colour alone (SRS ACC-2): what is drawn has a sign, a word
// or a shape as well. The signs of the Problems, of Git and of the tests have
// their own tests.
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import styles from "../workbench.css?raw";

vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async () => undefined }));
Object.defineProperty(navigator, "clipboard", { value: undefined });
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

const { setOS } = await import("../../base/os");
setOS("macos");
const { startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { registerSettings } = await import("../config/schema");
const { configuration } = await import("../config/configuration");
const { decoration } = await import("../scm/quickDiff");
const { StatusBar } = await import("../layout/StatusBar");
const { setStatusbarItem, removeStatusbarItem } = await import("../statusbar/statusbar");
const { repl } = await import("../debug/repl");
const { ReplView } = await import("../debug/ReplView");

let root: HTMLElement;
const draw = (what: preact.ComponentChildren) => act(() => render(what, root));
beforeEach(() => void (root = document.body.appendChild(document.createElement("div"))));
afterEach(() => {
  act(() => render(null, root));
  root.remove();
});

it("changed lines have stripes and new ones do not, unless the user wants it otherwise (ACC-2)", () => {
  const classOf = (kind: "added" | "modified" | "deleted") => decoration({ kind, startLine: 2, endLine: 3 } as Parameters<typeof decoration>[0], "all").options.linesDecorationsClassName;
  expect([classOf("added"), classOf("modified")]).toEqual(["dirty-diff-glyph dirty-diff-added", "dirty-diff-glyph dirty-diff-modified dirty-diff-pattern"]);
  registerSettings([{ key: "scm.diffDecorationsGutterPattern", type: "object", default: { added: true, modified: false }, description: "", category: "Test" }]);
  expect(configuration.get("scm.diffDecorationsGutterPattern")).toEqual({ added: true, modified: false });
  expect([classOf("added"), classOf("modified")]).toEqual(["dirty-diff-glyph dirty-diff-added dirty-diff-pattern", "dirty-diff-glyph dirty-diff-modified"]);
});

it("a breakpoint that is off is cut through, as its sign is the same (ACC-2)", () => {
  expect(/([^}]*debug-disabled[^}]*)\{[^}]*mask-image/.exec(styles)?.[1]).toContain(".debug-glyph");
});

it("a warning in the status bar has a sign, unless it has one of its own (ACC-2)", () => {
  setStatusbarItem({ id: "bare", text: "Out of date", alignment: "left", priority: 1, kind: "warning" });
  setStatusbarItem({ id: "own", text: "$(flame) Hot", alignment: "left", priority: 0, kind: "error" });
  draw(<StatusBar />);
  const signs = [...root.querySelectorAll(".statusbar-left .statusbar-item")].map((item) => [...item.querySelectorAll(".codicon")].map((icon) => icon.className));
  expect(signs).toEqual([["codicon codicon-warning"], ["codicon codicon-flame"]]);
  removeStatusbarItem("bare");
  removeStatusbarItem("own");
});

it("what a program prints as an error says so in the Debug Console (ACC-2)", () => {
  repl.output(undefined, { category: "stdout", output: "fine\n" });
  repl.output(undefined, { category: "stderr", output: "bad\n" });
  draw(<ReplView />);
  const items = [...root.querySelectorAll(".repl-item")].map((item) => [item.textContent, item.querySelector("[aria-label]")?.getAttribute("aria-label")]);
  expect(items).toEqual([["fine", undefined], ["bad", "Error output"]]);
});
