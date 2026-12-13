import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// One trial of the compatibility run (see run.mjs). It is a test only in
// that it needs what the tests of the window need.
export default defineConfig({
  cacheDir: join(tmpdir(), "vite"),
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  test: { include: ["scripts/compat/*.node.test.ts"], testTimeout: 200_000 },
});
