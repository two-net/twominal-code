// The window without its Rust side, for tests with the real extension host
// (SRS EXT-6, EXT-13): the real services, editors and settings, on the real
// disk. It needs happy-dom, and has to be imported before anything else of
// the workbench.

import { vi } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat as statFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { h, render, type FunctionComponent } from "preact";
import { matchGlob } from "../../../base/glob";
import type { ExtensionSource, InstalledExtension, WebviewPage } from "../../../platform/ipc";
import { comparer, type Question } from "../../scm/comparing";
import type { Launched } from "../../../extension-host/node/launch.node";

// Longer than anything in a test waits for, so that a failure says what was missing.
vi.setConfig({ testTimeout: 30_000 });

type MenuItem = { text?: string; enabled?: boolean; handler?: { onmessage(id: string): void } };
type Call = { args: never; headers: Record<string, string> };

/** What the user and the computer are to the window. */
export const world = {
  clipboard: "",
  /** The questions that were asked in dialogs, and what the user says to the next ones. */
  dialogs: [] as Record<string, unknown>[],
  answers: [] as unknown[],
  /** The addresses that were opened in the browser. */
  opened: [] as string[],
  secrets: new Map<string, string>(),
  watches: new Map<number, (changes: object[]) => void>(),
  /** What the window wrote to its log. */
  logged: [] as string[],
  /** The pages of extensions that are served, by their tokens. */
  pages: new Map<string, WebviewPage>(),
  /** The context menu that opened last. */
  menu: [] as { text: string; enabled?: boolean; choose(): void }[],
  /** What was not saved, by its keys. */
  backups: new Map<string, { key: string; meta: object; content: string }>(),
  /** What the Rust side does, by the name of the command. */
  handlers: {} as Record<string, (call: Call) => unknown>,
};

// ---- What a web view has and happy-dom has not ----

/** Something to draw on, where nothing is drawn. */
const canvas = new Proxy({ measureText: (text: string) => ({ width: text.length * 8 }), getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) } as Record<string | symbol, unknown>, {
  get: (target, name) => (name in target ? target[name] : () => undefined),
});
HTMLCanvasElement.prototype.getContext = (() => canvas) as never;
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false, addListener: () => undefined, removeListener: () => undefined }) as unknown as MediaQueryList;
Object.assign(globalThis, {
  // Monaco's own language services have nobody to ask, and wait. Files are compared as ever.
  Worker: class extends EventTarget {
    onmessage?: (event: { data: unknown }) => void;
    private readonly answer = comparer();
    constructor(private readonly address: string | URL) {
      super();
    }
    postMessage(question: Question): void {
      if (!String(this.address).includes("comparing.worker")) return;
      const data = this.answer(question);
      if (data) queueMicrotask(() => this.onmessage?.({ data }));
    }
    terminate(): void {}
  },
  // Everything is in view.
  IntersectionObserver: class {
    constructor(private readonly tell: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe = (target: Element) => queueMicrotask(() => this.tell([{ target, isIntersecting: true }]));
    unobserve(): void {}
    disconnect(): void {}
  },
});
// Frames load nothing here. happy-dom would say so, with a stack, each time.
for (const name of Object.getOwnPropertySymbols(HTMLIFrameElement.prototype)) if (["connectedToDocument", "onSetAttribute"].includes(name.description!)) delete (HTMLIFrameElement.prototype as unknown as Record<symbol, unknown>)[name];
let callbacks = 0;
Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => ++callbacks,
    invoke: async (command: string, args?: never, options?: { headers: Record<string, string> }) => world.handlers[command]?.({ args: args ?? ({} as never), headers: options?.headers ?? {} }),
  },
});

// ---- The Rust side ----

const missing = (path: string) => ({ code: "ENOENT", message: `${path} is not there` });
const statOf = async (path: string) => {
  const found = await statFile(path).catch(() => Promise.reject(missing(path)));
  return { kind: found.isDirectory() ? "directory" : "file", size: found.size, mtime: Math.floor(found.mtimeMs), readonly: false, symlink: false };
};
const buffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const filesIn = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesIn(join(root, entry.name)) : [join(root, entry.name)]));
const answer = ({ args }: Call) => (world.dialogs.push(args), world.answers.shift() ?? null);
const secretName = ({ extension, key }: { extension: string; key: string }) => `${extension}/${key}`;

Object.assign(world.handlers, {
  "plugin:log|log": ({ args }: { args: { message: string } }) => void world.logged.push(args.message),
  "plugin:clipboard-manager|read_text": () => world.clipboard,
  "plugin:clipboard-manager|write_text": ({ args }: { args: { text: string } }) => void (world.clipboard = args.text),
  "plugin:opener|open_url": ({ args }: { args: { url: string } }) => void world.opened.push(args.url),
  "plugin:dialog|message": answer,
  "plugin:dialog|open": answer,
  "plugin:dialog|save": answer,
  fs_stat: ({ args }: { args: { path: string } }) => statOf(args.path),
  fs_read: async ({ args }: { args: { path: string } }) => buffer(await readFile(args.path).catch(() => Promise.reject(missing(args.path)))),
  fs_write: async ({ args, headers }: { args: Uint8Array; headers: Record<string, string> }) => {
    const path = decodeURIComponent(headers["x-path"]!);
    if (headers["x-no-overwrite"] && existsSync(path)) throw { code: "EEXIST", message: "There is one." };
    if (headers["x-etag-mtime"] !== undefined && existsSync(path)) {
      const { mtime, size } = await statOf(path);
      if (String(mtime) !== headers["x-etag-mtime"] || String(size) !== headers["x-etag-size"]) throw { code: "ECONFLICT", message: `${path} was changed.` };
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, args);
    return statOf(path);
  },
  fs_list: async ({ args }: { args: { path: string } }) =>
    (await readdir(args.path, { withFileTypes: true }).catch(() => Promise.reject(missing(args.path)))).map((e) => ({ name: e.name, kind: e.isDirectory() ? "directory" : "file", symlink: false })),
  fs_mkdir: async ({ args }: { args: { path: string } }) => void (await mkdir(args.path, { recursive: true })),
  fs_rename: ({ args }: { args: { from: string; to: string } }) => rename(args.from, args.to),
  fs_delete: ({ args }: { args: { path: string } }) => rm(args.path, { recursive: true }),
  find_files: ({ args }: { args: { root: string; include: string; options: { excludes: { pattern: string }[] }; limit?: number } }) => {
    const { root, include, options, limit } = args;
    const matches = (pattern: string, path: string) => matchGlob(pattern, path) || path.split("/").some((_, i, parts) => matchGlob(pattern, parts.slice(0, i).join("/")));
    const inside = (path: string) => relative(root, path).replaceAll("\\", "/");
    return filesIn(root).filter((path) => matchGlob(include, inside(path)) && !options.excludes.some(({ pattern }) => matches(pattern, inside(path)))).slice(0, limit ?? undefined);
  },
  recent_list: () => [],
  // Good enough for Western texts.
  text_encode: ({ args }: { args: { text: string } }) => buffer(Buffer.from(args.text, "latin1")),
  fs_copy: ({ args }: { args: { from: string; to: string } }) => cp(args.from, args.to),
  backup_write: ({ args }: { args: Uint8Array }) => {
    const text = new TextDecoder().decode(args);
    const end = text.indexOf("\n");
    const head = JSON.parse(text.slice(0, end)) as { key: string; meta: object };
    world.backups.set(head.key, { ...head, content: text.slice(end + 1) });
  },
  backup_delete: ({ args }: { args: { key: string } }) => void world.backups.delete(args.key),
  backup_list: () => [...world.backups.values()],
  "plugin:menu|new": ({ args }: { args: { options: { items: MenuItem[] } } }) => {
    world.menu = args.options.items.flatMap(({ text, enabled, handler }) => (text === undefined ? [] : [{ text, enabled, choose: () => handler?.onmessage("") }]));
    return [1, "menu"];
  },
  webview_port: () => 4000,
  webview_set: ({ args }: { args: { token: string; page: WebviewPage } }) => void world.pages.set(args.token, args.page),
  webview_remove: ({ args }: { args: { token: string } }) => void world.pages.delete(args.token),
  terminal_default_shell: () => "/bin/sh",
  watch_start: ({ args }: { args: { id: number; channel: { onmessage(changes: object[]): void } } }) => void world.watches.set(args.id, (changes) => args.channel.onmessage(changes)),
  watch_stop: ({ args }: { args: { id: number } }) => void world.watches.delete(args.id),
  secret_get: ({ args }: { args: { extension: string; key: string } }) => world.secrets.get(secretName(args)) ?? null,
  secret_set: ({ args }: { args: { extension: string; key: string; value: string | null } }) => void (args.value === null ? world.secrets.delete(secretName(args)) : world.secrets.set(secretName(args), args.value)),
  secret_keys: ({ args }: { args: { extension: string } }) => [...world.secrets.keys()].filter((key) => key.startsWith(`${args.extension}/`)).map((key) => key.slice(args.extension.length + 1)),
});

const readJson = async (path: string): Promise<unknown> => JSON.parse((await readFile(path, "utf8")).replace(/^﻿/, ""));

/** An extension that is unpacked in `path`, as the Rust side lists it. */
export async function installedIn(path: string, source: ExtensionSource = { kind: "registry", address: "" }): Promise<InstalledExtension> {
  const manifest = (await readJson(join(path, "package.json"))) as { publisher: string; name: string; version: string };
  const nls = await readJson(join(path, "package.nls.json")).catch(() => null);
  return { id: `${manifest.publisher}.${manifest.name}`, version: manifest.version, source, preRelease: false, installedAt: 0, path, manifest, nls, problem: null };
}

export interface WindowOptions {
  /** For what the app keeps. */
  home: string;
  /** The folder that is open, and trusted. */
  folder: string;
  extensions: InstalledExtension[];
  /** The user's. A minimap is drawn only where there is something to see. */
  settings?: Record<string, unknown>;
  /** Starts more parts of the window, before any extension. */
  more?(): Promise<void>;
  /** Starts the host's process. */
  launch(on: { messages(bytes: Uint8Array): void; watchdog(bytes: Uint8Array): void; output(text: string): void }): Promise<Launched>;
}

/** Starts the window, and with it the extension host, as src/main.tsx does. */
export async function startTestWindow({ home, folder, extensions, settings = {}, more, launch }: WindowOptions) {
  let host: Launched | undefined;
  /** What the host and its extensions printed. */
  const output: string[] = [];
  Object.assign(world.handlers, {
    trust_list: () => [folder],
    extensions_installed: () => ({ extensions, disabled: [] }),
    extension_host_start: async ({ args }: { args: { events: { onmessage(event: object): void }; messages: { onmessage(bytes: ArrayBuffer): void }; watchdog: { onmessage(bytes: ArrayBuffer): void } } }) => {
      host = await launch({ messages: (bytes) => args.messages.onmessage(buffer(bytes) as ArrayBuffer), watchdog: (bytes) => args.watchdog.onmessage(buffer(bytes) as ArrayBuffer), output: (text) => output.push(text) });
      void host.exited.then((code) => args.events.onmessage({ kind: "exit", code, signal: null }));
      return 1;
    },
    extension_host_stop: ({ args }: { args: { now: boolean } }) => (args.now ? host?.dispose() : host?.leave()),
    extension_host_send: ({ args }: { args: Uint8Array }) => host!.send(args),
  });

  const { setOS } = await import("../../../base/os");
  setOS({ darwin: "macos", win32: "windows" }[process.platform as string] ?? "linux");
  const { setProduct } = await import("../../product");
  setProduct({ label: "main", productName: "Twominal Code", version: "0.0.0", paths: { homeDir: home, userDir: join(home, "user"), dataDir: join(home, "data"), logDir: join(home, "logs") }, target: { kind: "folder", path: folder }, workspaceId: "w1", safeMode: false } as never);
  const { startServices } = await import("../../services");
  const { monacoNotificationBridge } = await import("../../notifications/notifications");
  const { monacoOverrides, startMonacoBridge } = await import("../../editor/monacoBridge");
  startServices({ notificationService: monacoNotificationBridge, ...monacoOverrides });
  const { configuration } = await import("../../config/configuration");
  const { setEditorSettings } = await import("../../../editor-core/settings");
  setEditorSettings(configuration);
  await mkdir(join(home, "user"), { recursive: true });
  // The window has no Vim mode (src/workbench/vim/), which is on by default (A3).
  await writeFile(join(home, "user", "settings.json"), JSON.stringify({ "editor.minimap.enabled": false, "twominal.vim.enabled": false, ...settings }));
  await configuration.loadUser(join(home, "user", "settings.json"));
  await (await import("../../workspace")).startWorkspace();
  await (await import("../../trust/trust")).startTrust();
  const { startMonaco } = await import("../../../editor-core/monaco");
  const { editors } = await import("../../editor/editors");
  startMonaco(() => editors.activeCodeEditor() ?? null);
  startMonacoBridge();
  (await import("../../themes/themeService")).startThemeService();
  (await import("../../editor/editorContribution")).startEditors();
  (await import("../../editor/editorStatus")).startEditorStatus();
  (await import("../../menus")).startMenus();
  (await import("../../webviews/webviewCommands")).startWebviews();
  (await import("../editorPoints")).startEditorPoints();
  (await import("../../notebook/notebookContribution")).startNotebooks();
  await more?.();
  const draw = (component: FunctionComponent) => {
    const root = document.createElement("div");
    document.body.append(root);
    render(h(component, {}), root);
    return root;
  };
  draw((await import("../../editor/EditorArea")).EditorArea);
  const sideBar = draw((await import("../../layout/SideBar")).SideBar);
  draw((await import("../../ui/hover")).HoverLayer);
  const { prepareExtensionHost, startExtensionHost, extensionHost } = await import("./hostService");
  prepareExtensionHost();
  await (await import("../extensionsService")).loadExtensions();
  startExtensionHost();

  return {
    output,
    /** Where the views of the side bar are drawn. */
    sideBar,
    extensionHost,
    /** The process. It is another one after a restart. */
    host: () => host,
    /** Runs a command that an extension registered. */
    run: async (command: string, ...args: unknown[]): Promise<unknown> => {
      const run = await extensionHost.whenReady();
      if (!run) throw new Error(`The host does not run. ${world.logged.join("\n")}`);
      return run.host.commands.run(command, args);
    },
    dispose: async () => {
      // So that the window does not take it for a crash.
      await extensionHost.stop(true);
      await host?.dispose();
    },
  };
}
export type TestWindow = Awaited<ReturnType<typeof startTestWindow>>;

/**
 * The program of an extension whose command `run` runs a piece of JavaScript,
 * which can use `vscode`, `context`, `args`, and the lists `seen` and `kept`.
 */
export const RUNNER = `
  const vscode = require("vscode");
  const seen = [];
  const kept = {};
  exports.activate = (context) => {
    vscode.commands.registerCommand("run", (body, args) => new Function("vscode", "seen", "kept", "context", "args", "return (async () => {" + body + "})()")(vscode, seen, kept, context, args));
  };`;
