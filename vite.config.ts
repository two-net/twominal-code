import { existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

/**
 * Fetches the workbench's script while the splash screen is being drawn.
 * src/start.ts imports it only after that, so without this the start would
 * take as much longer as that first frame does.
 */
const preloadWorkbench: Plugin = {
  name: "preload-workbench",
  transformIndexHtml: {
    order: "post",
    handler(_html, { bundle }) {
      if (!bundle) return []; // the development server
      const workbench = Object.values(bundle).find((c) => c.type === "chunk" && c.moduleIds.some((id) => id.endsWith("/src/main.tsx")));
      if (!workbench) throw new Error("no chunk has src/main.tsx");
      return [{ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `/${workbench.fileName}` }, injectTo: "head" }];
    },
  },
};

/**
 * `virtual:monaco-texts`: Monaco's own translations, for the languages that
 * the interface has (src/locales). The others are not taken along.
 */
const monacoTexts: Plugin = {
  name: "monaco-texts",
  resolveId: (id) => (id === "virtual:monaco-texts" ? `\0${id}` : undefined),
  load(id) {
    if (id !== "\0virtual:monaco-texts") return undefined;
    const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
    const locales = path("src/locales");
    const languages = (existsSync(locales) ? readdirSync(locales) : []).filter((file) => file.endsWith(".json")).map((file) => basename(file, ".json"));
    const entries = languages.filter((language) => existsSync(path(`node_modules/monaco-editor/esm/vs/nls/lang/${language}.js`))).map((language) => `${JSON.stringify(language)}: () => import("monaco-editor/nls/lang/${language}")`);
    return `export const monacoTexts = { ${entries.join(", ")} };`;
  },
};

// Tauri serves the built files from `dist/` and, in development, loads this
// dev server (see src-tauri/tauri.conf.json).
export default defineConfig({
  clearScreen: false,
  plugins: [preloadWorkbench, monacoTexts],
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/refs/**"] },
  },
  oxc: {
    jsx: { runtime: "automatic", importSource: "preact" },
  },
  optimizeDeps: {
    // Only the app's own page; the default also crawls refs/.
    entries: ["index.html"],
    // The workbench imports Monaco's bundled VS Code platform modules
    // (keybindings, context keys, commands) next to its public API. They must
    // be the same module instances, so Monaco is served as-is, not
    // pre-bundled into separate chunks.
    exclude: ["monaco-editor"],
  },
  build: {
    outDir: "dist",
    target: "es2022",
    chunkSizeWarningLimit: 10_000,
  },
  worker: { format: "es" },
  test: {
    environment: "node",
    // Style sheets are empty in tests, except where one is read as text.
    css: { include: [/\.css\?raw$/] },
    // GitHub's computers are several times slower than one at a desk.
    testTimeout: process.env.CI ? 30_000 : 5_000,
    projects: [
      // A window that is simulated, and so is the system under it.
      { extends: true, test: { name: "window", include: ["src/**/*.test.ts", "src/**/*.test.tsx"], exclude: ["src/**/*.node.test.ts"], setupFiles: ["src/pretend.node.ts"] } },
      // Real programs, on this computer.
      { extends: true, test: { name: "computer", include: ["src/**/*.node.test.ts"] } },
    ],
  },
});
