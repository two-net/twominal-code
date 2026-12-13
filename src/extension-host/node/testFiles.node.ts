// Writes small extensions for tests.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExtensionData } from "../protocol/services";

export interface TestExtension {
  manifest?: Record<string, unknown>;
  /** By path in the extension's folder. */
  files?: Record<string, string>;
}

export async function writeFiles(folder: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
}

/** An extension for tests: `test.<name>`, with a program if it has an "extension.js" or a `main`. */
export async function makeExtension(folder: string, name: string, { manifest = {}, files = {} }: TestExtension): Promise<ExtensionData> {
  const path = join(folder, name);
  const json = { publisher: "test", name, version: "1.0.0", engines: { vscode: "^1.80.0" }, ...(files["extension.js"] !== undefined && { main: "./extension" }), ...manifest };
  await writeFiles(path, { "package.json": JSON.stringify(json), ...files });
  return { id: `test.${name}`, path, builtin: false, manifest: json };
}
