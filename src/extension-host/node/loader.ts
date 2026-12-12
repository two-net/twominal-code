// Loads the programs of extensions, unmodified (SRS EXT-1). Each gets an API
// of its own when it asks for "vscode", from a script and from an ES module
// alike. Everything else it asks for is Node.js's business.

import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as vscode from "vscode";
import { currentExtension, type Extension, type Extensions } from "./extension";

const SCHEME = "twominal-vscode:";
const GLOBAL = Symbol.for("twominal.vscode");

type CreateApi = (extension: Extension) => typeof vscode;

export function installVscodeModule(extensions: Extensions, createApi: CreateApi): void {
  const apis = new Map<Extension, typeof vscode>();
  const apiOf = (extension: Extension) => {
    let api = apis.get(extension);
    if (!api) apis.set(extension, (api = createApi(extension)));
    return api;
  };
  Object.defineProperty(globalThis, GLOBAL, { value: (index: number) => apiOf(extensions.byIndex(index)!) });

  registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "vscode") return next(specifier, context);
      const parent = context.parentURL;
      const extension = (parent?.startsWith("file:") ? extensions.ofFile(fileURLToPath(parent)) : undefined) ?? currentExtension();
      if (!extension) throw new Error(`Cannot find module 'vscode': ${parent ?? "the program that asks for it"} belongs to no extension.`);
      const esm = !context.conditions.includes("require");
      return { url: `${SCHEME}${extension.index}${esm ? "/esm" : ""}`, format: esm ? "module" : "commonjs", shortCircuit: true };
    },
    load(url, context, next) {
      if (!url.startsWith(SCHEME)) return next(url, context);
      const [index, kind] = url.slice(SCHEME.length).split("/");
      const api = `globalThis[Symbol.for("twominal.vscode")](${index})`;
      if (kind !== "esm") return { format: "commonjs", shortCircuit: true, source: `module.exports = ${api};` };
      // An ES module names what it exports.
      const names = Object.keys(apiOf(extensions.byIndex(Number(index))!));
      return { format: "module", shortCircuit: true, source: `const api = ${api};\nexport default api;\n${names.map((name) => `export const ${name} = api.${name};`).join("\n")}\n` };
    },
  });
}

export interface ExtensionModule {
  activate?(context: vscode.ExtensionContext): unknown;
  deactivate?(): unknown;
}

const isModule = (path: string, extension: Extension) => path.endsWith(".mjs") || (extension.manifest.esm && !path.endsWith(".cjs"));

/** Runs an extension's program. One that only declares something has none. */
export async function loadProgram(extension: Extension): Promise<ExtensionModule> {
  const { main } = extension.manifest;
  if (!main) return {};
  const require = createRequire(join(extension.data.path, "package.json"));
  // Authors leave out ".js", and name folders.
  const path = require.resolve(main.startsWith(".") || main.startsWith("/") ? `.${main.replace(/^\.?\/?/, "/")}` : `./${main}`);
  if (!isModule(path, extension)) return (extension.run(() => require(path) as unknown) ?? {}) as ExtensionModule;
  const module = (await extension.run(() => import(pathToFileURL(path).href))) as ExtensionModule & { default?: ExtensionModule };
  return module.activate ? module : (module.default ?? module);
}
