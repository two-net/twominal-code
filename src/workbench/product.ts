// Facts about this app and window, filled in from the window context at start.

import type { AppPaths, WindowContext, WindowTarget } from "../platform/ipc";

export const product = {
  name: "Twominal Code",
  version: "",
  label: "",
  target: null as WindowTarget | null,
  /** Names this window's saved state and backups. */
  workspaceId: null as string | null,
  /** Started with `--disable-extensions`: no extension may run (SRS EXT-14). */
  safeMode: false,
  paths: { userDir: "", dataDir: "", logDir: "", homeDir: null } as AppPaths,
};

export function setProduct(context: WindowContext): void {
  product.name = context.productName;
  product.version = context.version;
  product.label = context.label;
  product.target = context.target;
  product.workspaceId = context.workspaceId;
  product.paths = context.paths;
  product.safeMode = context.safeMode;
}
