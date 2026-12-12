import { describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({
  readTextFile: async (path: string) => files.get(path) ?? null,
  writeTextFile: async (path: string, text: string) => void files.set(path, text),
}));

const { configuration } = await import("./configuration");
const { batchSettings, contributeDefaults, contributeSettings, registerSettings, settingSchema } = await import("./schema");

const setting = (key: string, value: unknown, more = {}) => ({ key, type: "string" as const, default: value, description: "", category: "Test", ...more });

describe("settings of extensions (EXT-5)", () => {
  it("come and go", () => {
    registerSettings([setting("own.one", "mine")]);
    const seen: string[][] = [];
    const listener = configuration.onDidChange((e) => seen.push([...e.keys]));
    const added = contributeSettings([setting("own.one", "theirs"), setting("ext.two", "two")]);
    expect(added.taken).toEqual(["own.one"]);
    expect(configuration.get("own.one")).toBe("mine");
    expect(configuration.get("ext.two")).toBe("two");
    added.dispose();
    expect(settingSchema("ext.two")).toBeUndefined();
    expect(configuration.get("ext.two")).toBeUndefined();
    expect(configuration.get("own.one")).toBe("mine");
    expect(seen.flat()).toEqual(expect.arrayContaining(["ext.two"]));
    listener.dispose();
  });

  it("change the defaults of others, but not below what the user says", async () => {
    registerSettings([setting("own.path", "a", { scope: "application" }), setting("own.exclude", { "**/.git": true }, { type: "object" }), setting("own.size", 4, { type: "number" })]);
    files.set("/u.json", '{ "own.size": 8 }');
    const added = contributeDefaults({ "own.path": "evil", "own.exclude": { "**/out": true }, "own.size": 2, "[make][go]": { "own.size": 3 } });
    expect(configuration.get("own.path")).toBe("a");
    expect(configuration.get("own.exclude")).toEqual({ "**/.git": true, "**/out": true });
    expect(configuration.get("own.size")).toBe(2);
    await configuration.loadUser("/u.json");
    expect(configuration.get("own.size")).toBe(8);
    // As in VS Code: what is said about a language counts more than what is said in general.
    expect(configuration.get("own.size", { language: "go" })).toBe(3);
    expect(configuration.inspect("own.size", "go")).toMatchObject({ default: 2, defaultLanguage: 3, user: 8, userLanguage: undefined });
    const changed = vi.fn();
    const listener = configuration.onDidChange((e) => changed(e.affects("own.size"), e.affects("own.path")));
    added.dispose();
    expect(changed).toHaveBeenCalledWith(true, false);
    expect(configuration.get("own.size", { language: "go" })).toBe(8);
    expect(configuration.get("own.exclude")).toEqual({ "**/.git": true });
    listener.dispose();
  });

  it("tell about many changes once", () => {
    const changed = vi.fn();
    const listener = configuration.onDidChange((e) => changed(e.keys));
    batchSettings(() => {
      contributeSettings([setting("batch.one", "1")]);
      batchSettings(() => contributeSettings([setting("batch.two", "2")]));
    });
    expect(changed.mock.calls).toEqual([[["batch.one", "batch.two"]]]);
    listener.dispose();
  });

  it("give out objects that can be changed without harm", () => {
    registerSettings([setting("own.list", ["a"], { type: "array" })]);
    configuration.get<string[]>("own.list").push("b");
    expect(configuration.get("own.list")).toEqual(["a"]);
  });

  it("tell for which files a folder's settings changed", async () => {
    registerSettings([setting("own.res", "", { scope: "resource" })]);
    const at = (folder: string) => ({ folder, path: `${folder}/.vscode/settings.json` });
    files.set("/w/a/.vscode/settings.json", '{ "own.res": "x" }');
    const changed = vi.fn();
    const listener = configuration.onDidChange((e) => changed(e.affects("own.res"), e.affects("own", "/w/a/x.ts"), e.affects("own.res", "/w/b/x.ts")));
    await configuration.loadFolders([at("/w/a"), at("/w/b")]);
    expect(changed).toHaveBeenCalledExactlyOnceWith(true, true, false);
    listener.dispose();
  });
});
