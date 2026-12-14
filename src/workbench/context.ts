// Global context keys: the values `when` clauses test, such as `sideBarVisible`
// or `inputFocus`. Views add their own in scoped contexts.

import type { IContextKey } from "monaco-editor/platform/contextkey/common/contextkey";
import { contextKeyService } from "./services";
import { os } from "../base/os";
import { product } from "./product";

const aboutFocus = new Set<string>();

export function createContextKey<T>(key: string, defaultValue: T): IContextKey<T> {
  if (/focus/i.test(key)) aboutFocus.add(key);
  return contextKeyService().createKey<T>(key, defaultValue);
}

/** The context keys that say where the focus is, with what they are now. */
export function focusContext(): Record<string, unknown> {
  return Object.fromEntries([...aboutFocus].map((key) => [key, contextKeyService().getContextKeyValue(key)]));
}

/** Whether typing in the element enters text. */
export function isEditable(element: Element | null): boolean {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes(element.type);
  }
  // On Windows an editor has the focus in an element that is no field: Chromium gives the text to its `editContext`.
  return element instanceof HTMLElement && (element.isContentEditable || !!(element as { editContext?: object | null }).editContext);
}

/** Sets the platform keys and keeps `inputFocus` current. */
export function startGlobalContextKeys(): void {
  createContextKey("isMac", os() === "macos");
  createContextKey("isWindows", os() === "windows");
  createContextKey("isLinux", os() === "linux");
  createContextKey("isWeb", false);
  createContextKey("isDevelopment", import.meta.env.DEV);
  createContextKey("isMacNative", os() === "macos");
  createContextKey("isIOS", false);
  // What this app can do, as VS Code's desktop build reports it.
  createContextKey("openFolderWorkspaceSupport", true);
  createContextKey("emptyWorkspaceSupport", true);
  createContextKey("isSessionsWindow", false);
  const kind = product.target?.kind;
  createContextKey("workbenchState", kind === "workspace" ? "workspace" : kind === "folder" ? "folder" : "empty");
  const inputFocus = createContextKey("inputFocus", false);
  const update = () => inputFocus.set(isEditable(document.activeElement));
  window.addEventListener("focusin", update, true);
  // On focusout the new element is not active yet.
  window.addEventListener("focusout", () => queueMicrotask(update), true);
}
