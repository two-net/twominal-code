import { beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => new Map<string, string>());
const json = vi.hoisted(() => ({ options: {} as { schemas?: { uri: string; fileMatch: string[]; schema: unknown }[] }, met: [] as (() => void)[] }));
const reads = vi.hoisted(() => ({ paths: [] as string[], warnings: [] as string[] }));
vi.mock("../platform/ipc", () => ({ errorMessage: String, readTextFile: async (path: string) => (reads.paths.push(path), files.get(path)) }));
vi.mock("./output/output", () => ({ mainLog: { warn: (text: string) => reads.warnings.push(text) } }));
vi.mock("../editor-core/monaco", () => ({
  monaco: {
    Uri: { file: (path: string) => `file://${path}` },
    languages: { onLanguageEncountered: (_: string, run: () => void) => json.met.push(run) },
    json: { jsonDefaults: { diagnosticsOptions: { comments: "ignore" }, setDiagnosticsOptions: (options: typeof json.options) => (json.options = options) } },
  },
}));

const { contributeJsonSchema, setOwnJsonSchemas } = await import("./jsonSchemas");
const uris = () => json.options.schemas?.map((s) => [s.uri, s.fileMatch]);
const settled = () => new Promise((done) => setTimeout(done));

describe("JSON schemas (EXT-5)", () => {
  beforeEach(() => void (reads.paths = []));

  it("come from extensions once there is JSON, beside the app's own", async () => {
    files.set("/x/a.json", `{ "type": "object", } // ok`);
    setOwnJsonSchemas([{ uri: "own", fileMatch: ["settings.json"], schema: {} }]);
    const first = contributeJsonSchema({ fileMatch: ["a.json"], path: "/x/a.json" });
    const second = contributeJsonSchema({ fileMatch: [".arc", "a.json"], path: "/x/a.json" });
    contributeJsonSchema({ fileMatch: ["b.json"], path: "/x/missing.json" });
    await settled();
    expect(reads.paths).toEqual([]);
    expect(uris()).toEqual([["own", ["settings.json"]]]);

    json.met.forEach((run) => run());
    await settled();
    expect(reads.paths).toEqual(["/x/a.json", "/x/missing.json"]);
    expect(uris()).toEqual([
      ["own", ["settings.json"]],
      ["file:///x/a.json", ["a.json", ".arc"]],
    ]);
    expect(json.options.schemas![1]!.schema).toEqual({ type: "object" });
    expect(json.options).toMatchObject({ comments: "ignore", validate: true });
    expect(reads.warnings).toHaveLength(1);

    first.dispose();
    second.dispose();
    await settled();
    expect(uris()).toEqual([["own", ["settings.json"]]]);
  });
});
