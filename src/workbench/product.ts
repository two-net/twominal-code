// Facts about this app and window, filled in from the window context at start.

import type { AppPaths, WindowContext, WindowTarget } from "../platform/ipc";

export const product = {
  name: "Twominal Code",
  version: "",
  label: "",
  target: null as WindowTarget | null,
  paths: { userDir: "", dataDir: "", logDir: "", homeDir: null } as AppPaths,
};

export function setProduct(context: WindowContext): void {
  product.name = context.productName;
  product.version = context.version;
  product.label = context.label;
  product.target = context.target;
  product.paths = context.paths;
}
