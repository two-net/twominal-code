import { beforeEach, describe, expect, it, vi } from "vitest";
import { signal } from "@preact/signals";

const files = vi.hoisted(() => new Map<string, string>());
const json = vi.hoisted(() => ({ options: {} as { schemas?: { uri: string; fileMatch: string[]; schema: unknown }[] }, met: [] as (() => void)[] }));
const reads = vi.hoisted(() => ({ paths: [] as string[], warnings: [] as string[] }));
const used = signal<ReadonlySet<string>>(new Set(["json"]));
vi.mock("../platform/ipc", () => ({ errorMessage: String, readTextFile: async (path: string) => (reads.paths.push(path), files.get(path)) }));
vi.mock("./output/output", () => ({ mainLog: { warn: (text: string) => reads.warnings.push(text) } }));
vi.mock("../editor-core/monacoServices", () => ({ monacoServices: used }));
vi.mock("../editor-core/monaco", () => ({
  monaco: {
    Uri: { file: (path: string) => `file://${path}`, parse: (text: string) => ({ scheme: text.split(":")[0], toString: () => text }) },
    languages: { onLanguageEncountered: (_: string, run: () => void) => json.met.push(run) },
    json: { jsonDefaults: { diagnosticsOptions: { comments: "ignore" }, setDiagnosticsOptions: (options: typeof json.options) => (json.options = options) } },
  },
}));

const { contributeJsonSchema, onDidChangeSchemas, SCHEMA_REGISTRY, setJsonSchema, startJsonSchemas } = await import("./jsonSchemas");
const { resources } = await import("../editor-core/resources");
const uris = () => json.options.schemas?.map((s) => [s.uri, s.fileMatch]);
const settled = () => new Promise((done) => setTimeout(done));
const textAt = async (address: string) => JSON.parse(new TextDecoder().decode((await (await resources.store({ scheme: "vscode", toString: () => address } as never)).read()).bytes)) as unknown;

describe("JSON schemas (EXT-5)", () => {
  beforeEach(() => void (reads.paths = []));
  startJsonSchemas();

  it("are given to Monaco once there is JSON, if it is Monaco's matter", async () => {
    files.set("/x/a.json", `{ "type": "object", } // ok`);
    const make = vi.fn(() => ({ title: "Settings" }));
    setJsonSchema("vscode://schemas/settings", ["settings.json"], make);
    const first = contributeJsonSchema({ fileMatch: ["a.json"], path: "/x/a.json" });
    const second = contributeJsonSchema({ fileMatch: [".arc", "a.json"], path: "/x/a.json" });
    contributeJsonSchema({ fileMatch: ["b.json"], path: "/x/missing.json" });
    await settled();
    expect([reads.paths, uris()]).toEqual([[], undefined]);

    used.value = new Set();
    json.met.forEach((run) => run());
    await settled();
    expect([reads.paths, uris()]).toEqual([[], undefined]);
    expect(make).not.toHaveBeenCalled();

    used.value = new Set(["json"]);
    await settled();
    expect(reads.paths).toEqual(["/x/a.json", "/x/missing.json"]);
    expect(uris()).toEqual([
      ["vscode://schemas/settings", ["settings.json"]],
      ["file:///x/a.json", ["a.json", ".arc"]],
    ]);
    expect(json.options.schemas!.map(({ schema }) => schema)).toEqual([{ title: "Settings" }, { type: "object" }]);
    expect(json.options).toMatchObject({ comments: "ignore", validate: true });
    expect(reads.warnings).toHaveLength(1);

    first.dispose();
    second.dispose();
    await settled();
    expect(uris()).toEqual([["vscode://schemas/settings", ["settings.json"]]]);
  });

  it("of the app are files for extensions, which hear of changes", async () => {
    const changes: string[][] = [];
    onDidChangeSchemas((changed) => changes.push(changed.map(String)));
    setJsonSchema("vscode://schemas/launch", ["launch.json"], () => ({ title: "Launch" }));
    setJsonSchema("vscode://schemas/launch", ["launch.json"], () => ({ title: "Launch 2" }));
    expect(changes).toEqual([["vscode://schemas/launch", SCHEMA_REGISTRY], ["vscode://schemas/launch"]]);
    expect(await textAt("vscode://schemas/launch")).toEqual({ title: "Launch 2" });
    expect(await textAt(SCHEMA_REGISTRY)).toEqual({
      schemas: [
        { url: "vscode://schemas/settings", fileMatch: ["settings.json"] },
        { url: "vscode://schemas/launch", fileMatch: ["launch.json"] },
      ],
    });
    await expect(textAt("vscode://schemas/none")).rejects.toThrow("The app has no vscode://schemas/none.");
  });
});
