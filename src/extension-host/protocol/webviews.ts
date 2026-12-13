// Pages that extensions draw, in editors and in views (webviews, SRS EXT-9):
// what the window and the extension host tell each other. Each page has a
// name that is hard to guess, its token, which either side makes up: the
// address of the page and of its files starts with it (webview_server.rs).

import type { Token } from "./rpc";
import type { IconData, UriLike } from "./services";
import type { ViewState } from "./views";

/**
 * What a page and its extension say to each other: JSON, as in VS Code, so
 * that an object of a class arrives there as a plain one. Bytes go beside it,
 * and come out as the kind of array that they were.
 */
export interface PageMessage {
  text: string;
  parts: Uint8Array[];
}

const PART = "$$part";
const ARRAYS = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView } as const;
type ArrayName = keyof typeof ARRAYS | "ArrayBuffer";

export function packMessage(message: unknown): PageMessage {
  const parts: Uint8Array[] = [];
  const text = JSON.stringify([message], (_key, value: unknown) => {
    if (value instanceof ArrayBuffer) return { [PART]: parts.push(new Uint8Array(value)) - 1, type: "ArrayBuffer" };
    if (ArrayBuffer.isView(value)) {
      const type = Object.keys(ARRAYS).find((name) => Object.prototype.toString.call(value) === `[object ${name}]`) ?? "Uint8Array";
      return { [PART]: parts.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) - 1, type };
    }
    return value;
  });
  return { text, parts };
}

export function unpackMessage({ text, parts }: PageMessage): unknown {
  const [message] = JSON.parse(text, (_key, value: unknown) => {
    if (typeof value !== "object" || value === null || !(PART in value)) return value;
    const { [PART]: index, type } = value as { [PART]: number; type: ArrayName };
    const part = parts[index];
    if (!part) return value;
    // In memory of its own, which starts where its numbers do.
    const { buffer } = part.slice();
    return type === "ArrayBuffer" ? buffer : new ((ARRAYS[type] as Uint8ArrayConstructor | undefined) ?? Uint8Array)(buffer as ArrayBuffer);
  }) as [unknown];
  return message;
}

export interface WebviewOptionsData {
  scripts: boolean;
  forms: boolean;
  /** Whether links may run commands, or which. */
  commands: boolean | readonly string[];
  /** The folders whose files it can load. Without them, the extension's own and the workspace's. */
  roots?: readonly string[];
}

/** An editor with a page in it. */
export interface PanelData {
  viewType: string;
  title: string;
  icon?: IconData;
  /** The page keeps running while another tab is in front. */
  retain: boolean;
  find: boolean;
}
export interface PanelState {
  active: boolean;
  visible: boolean;
  /** Counted from 1. */
  column: number | undefined;
}

export interface HostWebviews {
  onMessage(token: string, message: PageMessage): void;
  onPanel(token: string, state: PanelState): void;
  /** For a page in a view. */
  onVisible(token: string, visible: boolean): void;
  /** The user closed it, or it has no place any more. */
  onGone(token: string): void;
  /** Fills an editor that was open when the app ended. */
  restorePanel(token: string, panel: PanelData, options: WebviewOptionsData, state: PanelState, kept: unknown): Promise<void>;
  resolveView(view: string, token: string, kept: unknown, cancel?: Token): Promise<void>;
}

export interface WindowWebviews {
  /** Where the pages of an extension are. */
  port(extension: string): Promise<number>;
  onPanel(token: string, extension: string, panel: PanelData, options: WebviewOptionsData, at: { column: number; preserveFocus: boolean }): void;
  onPanelChanged(token: string, change: Pick<PanelData, "title" | "icon">): void;
  onReveal(token: string, column: number | undefined, preserveFocus: boolean): void;
  onClose(token: string): void;
  onHtml(token: string, html: string): void;
  onOptions(token: string, options: WebviewOptionsData): void;
  /** Whether the page got it. One that is not running does not. */
  post(token: string, message: PageMessage): Promise<boolean>;
  /** Editors of this type come back with the next start. */
  onSerializer(viewType: string, extension: string): void;
  onSerializerGone(viewType: string): void;
  onViewProvider(view: string, extension: string, retain: boolean): void;
  onViewProviderGone(view: string): void;
  onViewState(token: string, state: ViewState): void;
  onShowView(token: string, preserveFocus: boolean): void;
}

/** The address of a file for a page. `path` is as in a `file:` address: "/users/me/a.png", "/c:/a.png". */
export const pagePath = (token: string, path: string): string => `/${token}/file${path.startsWith("/") ? "" : "/"}${path}`;
export const pageOrigin = (port: number): string => `http://127.0.0.1:${port}`;

/** The file that an address of a page stands for, if it is one. */
export function fileOfPage(uri: UriLike): string | undefined {
  const [, path] = /^\/[0-9a-f]{32,}\/file(\/.*)$/.exec(uri.path) ?? [];
  return uri.scheme === "http" && /^127\.0\.0\.1:\d+$/.test(uri.authority) ? path : undefined;
}
