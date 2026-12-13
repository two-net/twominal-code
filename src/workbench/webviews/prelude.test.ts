// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import prelude from "./prelude.js?raw";
import { composePage } from "./page";

type Said = { type: string; [key: string]: unknown };

const theme = { kind: "vscode-dark" as const, id: "Test", name: "Test Dark", variables: { "--vscode-editor-background": "#101010", "--vscode-old": "#fff" } };
let port: MessagePort;
let said: Said[];
let acquire: () => { postMessage(message: unknown): void; setState<T>(state: T): T; getState(): unknown };

async function open(body: string, given: object = {}): Promise<void> {
  document.body.innerHTML = body;
  // happy-dom hands over no ports.
  const toParent = vi.spyOn(window, "postMessage").mockImplementationOnce(() => undefined);
  (new Function(`return (${prelude}\n)`)() as (given: object) => void)({ token: "t1", state: undefined, theme, still: false, scroll: 0, ...given });
  const [message, , ports] = toParent.mock.calls[0] as unknown as [object, string, MessagePort[]];
  expect(message).toEqual({ webview: "t1" });
  port = ports[0]!;
  said = [];
  port.onmessage = ({ data }) => said.push(data as Said);
  window.dispatchEvent(new Event("load"));
  await heard("ready");
  acquire = (window as unknown as { acquireVsCodeApi: typeof acquire }).acquireVsCodeApi;
}
const heard = (type: string) =>
  vi.waitFor(() => {
    const found = said.find((one) => one.type === type);
    if (!found) throw new Error(`Nothing of ${type}.`);
    return found;
  });
/** What the user does, not a script. */
const trusted = <T extends Event>(event: T): T => Object.defineProperty(event, "isTrusted", { value: true });

const listening: [string, EventListener, boolean | undefined][] = [];

beforeEach(() => {
  // Each page is a new one, and this one window stays.
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((...args: unknown[]) => {
    listening.push(args as (typeof listening)[number]);
    listen(...(args as Parameters<typeof listen>));
  });
  const define = Object.defineProperty.bind(Object);
  vi.spyOn(Object, "defineProperty").mockImplementation((object, name, how) => define(object, name, name === "acquireVsCodeApi" ? { ...how, configurable: true } : how));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const [type, listener, capture] of listening.splice(0)) window.removeEventListener(type, listener, capture);
  port.close();
});

it("gives the page its interface once, with what it kept", async () => {
  await open("", { state: { count: 3 } });
  const api = acquire();
  expect(() => acquire()).toThrow("already been acquired");
  expect(api.getState()).toEqual({ count: 3 });
  expect(api.setState({ count: 4, run: () => 1 })).toMatchObject({ count: 4 });
  expect(api.getState()).toMatchObject({ count: 4 });
  expect(await heard("state")).toEqual({ type: "state", state: '{"count":4}' });
  api.postMessage({ hello: "there" });
  expect(await heard("message")).toMatchObject({ message: { hello: "there" } });
});

it("gives it messages as events of its window", async () => {
  await open("");
  const got = new Promise((done) => window.addEventListener("message", (e) => done(e.data), { once: true }));
  port.postMessage({ type: "message", message: { a: 1 } });
  expect(await got).toEqual({ a: 1 });
});

it("has the colours of the app, and follows them", async () => {
  await open("");
  const root = document.documentElement;
  expect(root.style.getPropertyValue("--vscode-editor-background")).toBe("#101010");
  expect(document.body.className).toBe("vscode-dark");
  expect(document.body.dataset).toMatchObject({ vscodeThemeKind: "vscode-dark", vscodeThemeName: "Test Dark", vscodeThemeId: "Test" });
  port.postMessage({ type: "theme", still: true, theme: { ...theme, kind: "vscode-high-contrast-light", variables: { "--vscode-editor-background": "#ffffff" } } });
  await vi.waitFor(() => expect(root.style.getPropertyValue("--vscode-editor-background")).toBe("#ffffff"));
  expect(root.style.getPropertyValue("--vscode-old")).toBe("");
  expect([...document.body.classList].sort()).toEqual(["vscode-high-contrast", "vscode-high-contrast-light", "vscode-reduce-motion"]);
});

it("tells of keys of the user, not of those that a script makes up or the page takes", async () => {
  await open(`<input id="field"><button id="own">x</button>`);
  const press = (id: string, init: KeyboardEventInit, real = true) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, ...init });
    document.getElementById(id)!.dispatchEvent(real ? trusted(event) : event);
  };
  document.getElementById("own")!.addEventListener("keydown", (e) => e.preventDefault());
  press("own", { key: "p", metaKey: true });
  press("field", { key: "x" }, false);
  press("field", { key: "a" });
  press("field", { key: "p", code: "KeyP", metaKey: true });
  await vi.waitFor(() => expect(said.filter(({ type }) => type === "key")).toHaveLength(2));
  expect(said.filter(({ type }) => type === "key")).toMatchObject([
    { typed: true, key: { key: "a" } },
    { typed: false, key: { key: "p", code: "KeyP", metaKey: true } },
  ]);
});

it("tells of links as they are written, and follows those in the page", async () => {
  await open(`<a id="out" href="https://example.org/a"><b>x</b></a><a id="run" href="command:do.it?%5B1%5D">x</a><a id="in" href="#part">x</a><p id="part"></p>`);
  const scrolled = vi.fn();
  document.getElementById("part")!.scrollIntoView = scrolled;
  for (const id of ["in", "run", "out"]) (document.querySelector(`#${id} b`) ?? document.getElementById(id)!).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
  await vi.waitFor(() => expect(said.filter(({ type }) => type === "link")).toHaveLength(2));
  expect(said.filter(({ type }) => type === "link").map(({ href }) => href)).toEqual(["command:do.it?%5B1%5D", "https://example.org/a"]);
  expect(scrolled).toHaveBeenCalledOnce();
});

it("puts together what the elements under the mouse say about the menu", async () => {
  await open(`<div data-vscode-context='{"webviewSection":"outer","a":1}'><textarea id="at" data-vscode-context='{"webviewSection":"inner"}'></textarea></div>`);
  document.getElementById("at")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true }));
  expect(await heard("menu")).toEqual({ type: "menu", context: { webviewSection: "inner", a: 1 }, editable: true, selected: false });
});

it("is put before the page, whatever that starts with", () => {
  const start = { token: "t1", state: "</script><b>", theme, still: false, scroll: 0 };
  const page = composePage("<!-- x -->\n<!DOCTYPE html>\n<html><body>Hi</body></html>", start, { scripts: false, forms: false, nonce: "n1" });
  expect(page.html.match(/<!doctype/gi)).toHaveLength(1);
  expect(page.html.startsWith("<!DOCTYPE html><style>")).toBe(true);
  expect(page.html).toContain('<script nonce="n1">');
  // Nothing in what it kept can end the script.
  expect(page.html.match(/<\/script>/g)).toHaveLength(1);
  expect(page.html.endsWith("\n<html><body>Hi</body></html>")).toBe(true);
  expect(page.policy).toBe("script-src 'nonce-n1'; form-action 'none'");
  expect(composePage("", start, { scripts: true, forms: true, nonce: "n1" }).policy).toBeUndefined();
});
