import { defineConfig } from "vite";

// Tauri serves the built files from `dist/` and, in development, loads this
// dev server (see src-tauri/tauri.conf.json).
export default defineConfig({
  clearScreen: false,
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
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
    // Style sheets are empty in tests, except where one is read as text.
    css: { include: [/\.css\?raw$/] },
  },
});
