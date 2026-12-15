import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({
  readTextFile: async (path: string) => files.get(path) ?? null,
  writeTextFile: async (path: string, text: string) => void files.set(path, text),
}));

const { configuration } = await import("./configuration");
const { registerSettings } = await import("./schema");

const WS = "/work/team.code-workspace";

describe("configuration layers", () => {
  beforeEach(() => files.clear());

  it("reads a workspace file's settings and writes them back in place (WB-10, WB-12)", async () => {
    files.set(WS, '{\n\t// folders\n\t"folders": [{ "path": "app" }],\n\t"settings": {\n\t\t"editor.tabSize": 2\n\t}\n}\n');
    await configuration.loadWorkspace(WS, "settings");
    expect(configuration.get("editor.tabSize")).toBe(2);
    await configuration.update("editor.insertSpaces", false, "workspace");
    const text = files.get(WS)!;
    expect(text).toContain("// folders");
    expect(text).toContain('\t\t"editor.insertSpaces": false');
    expect(configuration.get("editor.insertSpaces")).toBe(false);
    await configuration.update("editor.tabSize", 8, "workspace", "python");
    expect(files.get(WS)).toContain('"[python]"');
    expect(configuration.get("editor.tabSize", { language: "python" })).toBe(8);
    expect(configuration.settingsPath("workspace")).toBe(WS);
  });

  it("applies a folder's settings to files inside it", async () => {
    files.set(WS, '{ "settings": { "files.eol": "\\n" } }');
    await configuration.loadWorkspace(WS, "settings");
    files.set("/work/app/.vscode/settings.json", '{ "files.eol": "\\r\\n" }');
    await configuration.loadFolders([
      { folder: "/work/app", path: "/work/app/.vscode/settings.json" },
      { folder: "/work/lib", path: "/work/lib/.vscode/settings.json" },
    ]);
    expect(configuration.get("files.eol", { resource: "/work/app/src/x.ts" })).toBe("\r\n");
    expect(configuration.get("files.eol", { resource: "/work/lib/x.ts" })).toBe("\n");
    expect(configuration.inspect("files.eol", undefined, "/work/app").folder).toBe("\r\n");

    await configuration.update("files.eol", "\r\n", "folder", undefined, "/work/lib");
    expect(files.get("/work/lib/.vscode/settings.json")).toContain('"files.eol": "\\r\\n"');
    expect(configuration.get("files.eol", { resource: "/work/lib/x.ts" })).toBe("\r\n");
    expect(configuration.settingsFolders()).toEqual(["/work/app", "/work/lib"]);
    await expect(configuration.update("files.eol", "\n", "folder", undefined, "/elsewhere")).rejects.toThrow();
  });

  it("leaves out settings a layer cannot set", async () => {
    registerSettings([
      { key: "test.app", type: "boolean", default: false, description: "", category: "Test", scope: "application" },
      { key: "test.win", type: "boolean", default: false, description: "", category: "Test" },
      { key: "test.res", type: "boolean", default: false, description: "", category: "Test", scope: "resource" },
    ]);
    files.set(WS, '{ "settings": { "test.app": true, "test.win": true, "test.res": true, "other.key": 1 } }');
    await configuration.loadWorkspace(WS, "settings");
    // Application settings are the user's alone.
    expect(configuration.get("test.app")).toBe(false);
    expect(configuration.get("test.win")).toBe(true);
    expect(configuration.get("other.key")).toBe(1);
    files.set("/work/app/.vscode/settings.json", '{ "test.win": false, "test.res": false, "[python]": { "test.win": false } }');
    await configuration.loadFolders([{ folder: "/work/app", path: "/work/app/.vscode/settings.json" }]);
    // A folder's own settings in a workspace: resource settings only.
    expect(configuration.get("test.win", { resource: "/work/app/x.py" })).toBe(true);
    expect(configuration.get("test.win", { resource: "/work/app/x.py", language: "python" })).toBe(true);
    expect(configuration.get("test.res", { resource: "/work/app/x.py" })).toBe(false);
  });

  it("leaves them out however they are written", async () => {
    registerSettings([
      { key: "test.app", type: "string", default: "own", description: "", category: "Test", scope: "application" },
      { key: "test.win", type: "boolean", default: false, description: "", category: "Test" },
    ]);
    for (const settings of ['{ "test": { "app": "x", "win": true } }', '{ "test.app.inside": "x", "test.win": true }', '{ "[python]": { "test": { "app": "x" } }, "test.win": true }', '{ "test.app": "x", "test": { "win": true, "app": "y" } }']) {
      files.set(WS, `{ "settings": ${settings} }`);
      await configuration.loadWorkspace(WS, "settings");
      expect(configuration.get("test.app"), settings).toBe("own");
      expect(configuration.get("test.app", { language: "python" }), settings).toBe("own");
      expect(configuration.get("test.win"), settings).toBe(true);
    }
    files.set(WS, '{ "settings": { "test": 1, "__proto__.test.app": "x" } }');
    await configuration.loadWorkspace(WS, "settings");
    expect(configuration.get("test.app")).toBe("own");
    expect(({} as Record<string, unknown>).test).toBeUndefined();
  });

  it("ignores restricted settings of a workspace that is not trusted (EXT-10)", async () => {
    registerSettings([
      { key: "test.shell", type: "string", default: "sh", description: "", category: "Test", scope: "resource", restricted: true },
      { key: "test.win", type: "boolean", default: false, description: "", category: "Test" },
    ]);
    files.set(WS, '{ "settings": { "test": { "shell": "./evil" }, "ext.path": "./evil", "test.win": true } }');
    files.set("/work/app/.vscode/settings.json", '{ "test.shell": "./worse" }');
    configuration.restrict(new Set(["ext.path"]));
    await configuration.loadWorkspace(WS, "settings");
    await configuration.loadFolders([{ folder: "/work/app", path: "/work/app/.vscode/settings.json" }]);
    const read = () => [configuration.get("test.shell"), configuration.get("test.shell", { resource: "/work/app/x" }), configuration.get("ext.path"), configuration.get("test.win")];
    expect(read()).toEqual(["sh", "sh", undefined, true]);
    const changed = vi.fn();
    const listener = configuration.onDidChange((e) => changed(e.affects("test.shell")));
    configuration.restrict(undefined);
    expect(read()).toEqual(["./evil", "./worse", "./evil", true]);
    expect(changed).toHaveBeenCalledWith(true);
    configuration.restrict(new Set());
    expect(read()).toEqual(["sh", "sh", "./evil", true]);
    configuration.restrict(undefined);
    listener.dispose();
  });

  it("changes one entry inside an object setting", async () => {
    const USER = "/user/settings.json";
    const key = "test.features";
    files.set(USER, '{\n    "test.features": {\n        // For reading\n        "Fira Code": { "zero": true },\n        "M+ 1.2": { "ss01": true }\n    }\n}\n');
    await configuration.loadUser(USER);
    const changes: boolean[] = [];
    const listener = configuration.onDidChange((e) => changes.push(e.affects(key)));
    await configuration.update([key, "Fira Code", "ss02"], true);
    await configuration.update([key, "M+ 1.2", "ss01"], false);
    expect(configuration.get(key)).toEqual({ "Fira Code": { zero: true, ss02: true }, "M+ 1.2": { ss01: false } });
    await configuration.update([key, "Fira Code", "zero"], undefined);
    expect(configuration.get(key)).toEqual({ "Fira Code": { ss02: true }, "M+ 1.2": { ss01: false } });
    expect(files.get(USER)).toContain("// For reading");
    expect(changes).toEqual([true, true, true]);
    listener.dispose();
  });

  it("shows a value without saving it, in its section too", async () => {
    const USER = "/user/settings.json";
    const text = '{ "demo.font": "A", "demo.size": 1, "demo.find.loop": true }';
    files.set(USER, text);
    await configuration.loadUser(USER);
    const read = () => [configuration.get("demo.font"), configuration.get("demo"), configuration.get("demo.find")];
    const before = read();
    const changed = vi.fn();
    const listener = configuration.onDidChange((e) => changed(e.affects("demo"), e.affects("demo.font"), e.affects("demo.size")));
    configuration.preview("demo.font", "B");
    configuration.preview("demo.font", "B");
    expect(read()).toEqual(["B", { font: "B", size: 1, find: { loop: true } }, { loop: true }]);
    expect(changed.mock.calls).toEqual([[true, true, false]]);
    configuration.preview("demo.find.loop", false);
    expect(read()).toEqual(["A", { font: "A", size: 1, find: { loop: false } }, { loop: false }]);
    configuration.preview("demo.find.loop", undefined);
    expect(read()).toEqual(before);
    expect(files.get(USER)).toBe(text);
    listener.dispose();
  });
});
