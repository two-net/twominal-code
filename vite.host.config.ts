import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// The extension host: a program for the Node.js that comes with the app
// (scripts/node.mjs). It is no part of the web page.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: true,
    outDir: path("src-tauri/resources/host"),
    emptyOutDir: true,
    target: "node24",
    minify: false,
    rollupOptions: {
      input: { main: path("src/extension-host/node/main.ts"), watchdog: path("src/extension-host/node/watchdog.ts") },
      output: { entryFileNames: "[name].mjs", chunkFileNames: "[name].mjs" },
    },
  },
  ssr: { noExternal: true },
});
