import { describe, expect, it } from "vitest";

const sources = Object.entries(import.meta.glob<string>("../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }))
  .filter(([path]) => !/\.test\.tsx?$/.test(path))
  // Relative to src: files here come as "./x", the others as "../folder/x".
  .map(([path, text]) => ({ path: path.startsWith("../") ? path.slice(3) : `agent-host/${path.slice(2)}`, text }));

/** What a file imports from this app, relative to src. */
function imports({ path, text }: { path: string; text: string }): string[] {
  return [...text.matchAll(/(?:from|import|import\()\s*"(\.[^"]*)"/g)].map(([, target]) => new URL(target, `file:///${path}`).pathname.slice(1));
}

describe("dependencies point one way (ARC-2)", () => {
  it.each([
    ["agent-host", /^(agent-host|base|editor-core|platform)\//],
    ["extension-host", /^(extension-host|base|editor-core|platform)\//],
    ["editor-core", /^(editor-core|base|platform)\//],
  ])("%s imports nothing above it", (component, allowed) => {
    const own = sources.filter(({ path }) => path.startsWith(`${component}/`));
    expect(own.length).toBeGreaterThan(3);
    expect(own.flatMap((file) => imports(file).filter((path) => !allowed.test(path)).map((path) => `${file.path} -> ${path}`))).toEqual([]);
  });

  it("only the protocol folder knows the wire format (ACP-4)", () => {
    const found = sources.filter(({ path, text }) => text.includes("@agentclientprotocol/sdk") && !path.startsWith("agent-host/protocol/"));
    expect(found.map(({ path }) => path)).toEqual([]);
  });
});
