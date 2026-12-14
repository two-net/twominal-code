// The extension host as a program, with extensions of both module kinds,
// broken ones among them (SRS EXT-1, EXT-7, EXT-8).
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../temporary.node";
import { Uri } from "./api/basics";
import { makeExtension, writeFiles, type TestExtension } from "./testFiles.node";
import { startTestHost, type TestHost } from "./testHost.node";

let host: TestHost;
const start = async (extensions: Record<string, TestExtension>, options?: Parameters<typeof startTestHost>[1]) => (host = await startTestHost(extensions, options));
afterEach(() => host?.dispose());
const run = (id: string, ...args: unknown[]) => host.rpc.remote.commands.run(id, args);

const command = (id: string) => ({ contributes: { commands: [{ command: id, title: id }] } });

describe("the extension host", () => {
  it("gives scripts and ES modules an API of their own (EXT-1)", async () => {
    await start({
      script: {
        manifest: command("script.go"),
        files: {
          "extension.js": `
            const vscode = require("vscode");
            const part = require("./lib/part");
            exports.activate = (context) => {
              context.subscriptions.push(vscode.commands.registerCommand("script.go", (n) => ({ n: n + part.one, same: part.api === vscode, version: vscode.version, range: new vscode.Range(1, 2, 3, 4) })));
              return { hello: (name) => "hello " + name };
            };`,
          "lib/part.js": `module.exports = { one: 1, api: require("vscode") };`,
        },
      },
      module: {
        manifest: { ...command("module.go"), type: "module", main: "./out/main.js", extensionDependencies: ["test.script"] },
        files: {
          "out/main.js": `
            import * as vscode from "vscode";
            import { commands, extensions } from "vscode";
            import { createRequire } from "node:module";
            const other = createRequire(import.meta.url)("vscode");
            // Both have the same parts, and no "default".
            const same = Object.keys(vscode).length === Object.keys(other).length && Object.keys(other).every((name) => vscode[name] === other[name]);
            export function activate() {
              commands.registerCommand("module.go", () => [extensions.getExtension("TEST.Script").exports.hello("you"), same, vscode.Uri.file("/a b").toString(), vscode.commands === commands]);
            }`,
        },
      },
    });
    // Nothing runs before it is needed (EXT-7).
    expect(host.stats.size).toBe(0);
    expect(await run("module.go")).toEqual(["hello you", true, "file:///a%20b", true]);
    expect([...host.stats.values()].map((s) => [s.id, s.state, s.reason])).toEqual([
      ["test.script", "active", "test.module"],
      ["test.module", "active", "onCommand:module.go"],
    ]);
    const result = (await run("script.go", 1)) as { range: { start: { line: number } } };
    expect(result).toMatchObject({ n: 2, same: true, version: "1.150.0" });
    expect(result.range.start.line).toBe(1);
    expect(host.lines).toEqual([]);
  });

  it("starts extensions with the window, and by what the folder has (EXT-7)", async () => {
    const folder = await temporaryFolder("folder");
    await writeFiles(folder, { "go.mod": "", "a/b/c.csproj": "", "node_modules/x.lua": "" });
    const one = (event: string): TestExtension => ({ manifest: { activationEvents: [event] }, files: { "extension.js": `exports.activate = () => {};` } });
    try {
      await start(
        { last: one("onStartupFinished"), first: one("*"), name: one("workspaceContains:go.mod"), glob: one("workspaceContains:**/*.csproj"), none: one("workspaceContains:package.json"), others: one("workspaceContains:**/*.lua") },
        { init: { workspace: { folders: [{ uri: Uri.file(folder), name: "folder" }], trusted: true } } },
      );
      await vi.waitFor(() => expect(host.stats.get("test.last")?.state).toBe("active"));
      const stats = [...host.stats.values()].map((s) => [s.id, s.reason]);
      expect([stats[0], stats.slice(1, 3).sort(), stats.slice(3)]).toEqual([
        ["test.first", "*"],
        [
          ["test.glob", "workspaceContains:**/*.csproj"],
          ["test.name", "workspaceContains:go.mod"],
        ],
        [["test.last", "onStartupFinished"]],
      ]);
    } finally {
      await removeFolder(folder);
    }
  });

  it("runs commands of the app, of others and its own", async () => {
    await start({
      one: {
        manifest: { activationEvents: ["*"] },
        files: {
          "extension.js": `
            const { commands, Uri } = require("vscode");
            exports.activate = () => {
              const loop = {}; loop.self = loop;
              commands.registerCommand("one.same", (value) => value === loop);
              commands.registerCommand("one.go", async () => [await commands.executeCommand("one.same", loop), await commands.executeCommand("app.one", Uri.file("/x"), undefined), await commands.getCommands(true), (await commands.getCommands()).includes("_app.internal")]);
              commands.registerCommand("one.twice", () => { try { commands.registerCommand("one.go", () => {}); } catch (e) { return e.message; } });
              const gone = commands.registerCommand("one.gone", () => {}); gone.dispose();
            };`,
        },
      },
    });
    await host.rpc.remote.extensions.activateByEvent("*");
    const [same, app, all, internal] = (await run("one.go")) as [boolean, { id: string; args: { path?: string }[] }, string[], boolean];
    expect([same, app.id, app.args[0]!.path, app.args[1], internal]).toEqual([true, "app.one", "/x", undefined, true]);
    expect((all as string[]).filter((id) => !/^(vscode|workbench)\./.test(id))).toEqual(["one.same", "one.go", "one.twice", "app.one"]);
    expect(await run("one.twice")).toBe("command 'one.go' already exists");
    expect([...host.registered]).toEqual(["one.same", "one.go", "one.twice"]);
    await expect(run("one.none")).rejects.toThrow("command 'one.none' not found");
  });

  it("goes on when an extension fails, and says whose fault it was (EXT-8)", async () => {
    await start({
      broken: { manifest: { activationEvents: ["onX"] }, files: { "extension.js": `throw new Error("no good");` } },
      needy: { manifest: { activationEvents: ["onX"], extensionDependencies: ["test.broken"] }, files: { "extension.js": `exports.activate = () => {};` } },
      lost: { manifest: { activationEvents: ["onX"], extensionDependencies: ["some.other"] }, files: { "extension.js": `` } },
      fine: {
        manifest: { activationEvents: ["onX"], extensionDependencies: ["vscode.git"] },
        files: { "extension.js": `exports.activate = () => { setTimeout(() => { throw new Error("late"); }, 1); Promise.reject(new Error("unseen")); process.exit(3); require("vscode").commands.registerCommand("fine.go", () => "fine"); };` },
      },
    });
    await host.rpc.remote.extensions.activateByEvent("onX");
    const stats = Object.fromEntries((await host.rpc.remote.extensions.stats()).map((s) => [s.id, s.error ?? s.state]));
    expect(stats).toEqual({
      "test.broken": "no good",
      "test.needy": "It needs the extension 'test.broken', which could not be started.",
      "test.lost": "It needs the extension 'some.other', which is not installed or is disabled.",
      "test.fine": "active",
    });
    expect(await run("fine.go")).toBe("fine");
    await vi.waitFor(() => expect(host.lines.filter((l) => l.extension === "test.fine")).toHaveLength(3));
    expect(host.lines.filter((l) => l.extension === "test.fine").map((l) => /late|unseen|process\.exit\(3\)/.exec(l.text)?.[0]).sort()).toEqual(["late", "process.exit(3)", "unseen"]);
    expect(host.lines.find((l) => l.extension === "test.broken")!.text).toContain("Activating extension 'test.broken' failed: no good");
  });

  it("takes two extensions that need each other, and modules without activate()", async () => {
    await start({
      a: { manifest: { activationEvents: ["onX"], extensionDependencies: ["test.b"] }, files: { "extension.js": `exports.activate = () => "a";` } },
      b: { manifest: { extensionDependencies: ["test.a"] }, files: { "extension.js": `exports.value = 7;` } },
      data: { manifest: command("data.x") },
    });
    await host.rpc.remote.extensions.activateByEvent("onX");
    expect((await host.rpc.remote.extensions.stats()).map((s) => [s.id, s.state]).sort()).toEqual([
      ["test.a", "active"],
      ["test.b", "active"],
    ]);
  });

  it("keeps what extensions store, also next to another window (EXT-6)", async () => {
    await start({
      store: {
        manifest: { activationEvents: ["*"] },
        files: {
          "extension.js": `
            const { commands } = require("vscode");
            exports.activate = (c) => {
              commands.registerCommand("store.set", async (k, v) => { await c.globalState.update(k, v); await c.workspaceState.update("w", 1); });
              commands.registerCommand("store.get", (k) => [c.globalState.get(k), c.globalState.get("none", "default"), c.globalState.keys(), c.globalStorageUri.fsPath, c.storagePath, c.asAbsolutePath("x"), c.extension.id, c.extensionMode]);
              commands.registerCommand("store.late", () => { c.globalState.update("late", true); });
            };`,
        },
      },
    });
    await host.rpc.remote.extensions.activateByEvent("*");
    const file = join(host.folder, "data/extension-state/test.store.json");
    await run("store.set", "a", { b: [1] });
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), other: "window" }));
    await run("store.set", "c", 2);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ a: { b: [1] }, other: "window", c: 2 });
    expect(await run("store.get", "a")).toEqual([{ b: [1] }, "default", ["a", "c"], join(host.folder, "data/extension-storage/test.store"), join(host.folder, "workspace/extension-storage/test.store"), join(host.folder, "extensions/store/x"), "test.store", 1]);
    // What is written last is still written when the window closes (and the host with it).
    await run("store.late");
    host.leave();
    expect(await host.exited).toBe(0);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ late: true });
  });

  it("adds extensions while it runs, and says which need a restart", async () => {
    await start({ one: { manifest: { activationEvents: ["onX"] }, files: { "extension.js": `` } }, two: { manifest: command("two.x"), files: { "extension.js": `` } } });
    await host.rpc.remote.extensions.activateByEvent("onX");
    const three = await makeExtension(join(host.folder, "extensions"), "three", { manifest: { activationEvents: ["onX"] }, files: { "extension.js": `exports.activate = () => void require("vscode").commands.registerCommand("three.ids", () => require("vscode").extensions.all.map((e) => e.id));` } });
    expect(await host.rpc.remote.extensions.change([three], ["test.one", "test.two"])).toEqual(["test.one"]);
    await vi.waitFor(() => expect(host.registered.has("three.ids")).toBe(true));
    expect(await run("three.ids")).toEqual(["test.one", "test.three"]);
  });

  it("starts what only helps others once there are others", async () => {
    const helper: TestExtension = { manifest: { activationEvents: ["onOtherPrograms"] }, files: { "extension.js": "exports.activate = () => {};" } };
    await start({});
    const make = (name: string, extension: TestExtension) => makeExtension(join(host.folder, "extensions"), name, extension);
    await host.rpc.remote.extensions.change([{ ...(await make("helper", helper)), builtin: true }, { ...(await make("own", { ...helper, manifest: { activationEvents: ["*"] } })), builtin: true }], []);
    await vi.waitFor(() => expect(host.stats.get("test.own")?.state).toBe("active"));
    expect(host.stats.has("test.helper")).toBe(false);
    await host.rpc.remote.extensions.change([await make("other", { manifest: command("other.x"), files: { "extension.js": "" } })], []);
    await vi.waitFor(() => expect(host.stats.get("test.helper")).toMatchObject({ state: "active", reason: "onOtherPrograms" }));
  });

  it("lets extensions clean up, but not for ever", async () => {
    await start({
      tidy: { manifest: { activationEvents: ["*"] }, files: { "extension.js": `const fs = require("fs"); let at; exports.activate = (c) => { at = c.asAbsolutePath("done"); c.subscriptions.push({ dispose: () => fs.appendFileSync(at, "disposed ") }); }; exports.deactivate = async () => { await new Promise((r) => setTimeout(r, 20)); fs.appendFileSync(at, "deactivated "); };` } },
      stuck: { manifest: { activationEvents: ["*"] }, files: { "extension.js": `exports.activate = () => {}; exports.deactivate = () => new Promise(() => {});` } },
    });
    await host.rpc.remote.extensions.activateByEvent("*");
    host.leave();
    expect(await host.exited).toBe(0);
    expect(await readFile(join(host.folder, "extensions/tidy/done"), "utf8")).toBe("deactivated disposed ");
  }, 15_000);

  it("finds out which extension keeps it busy (EXT-8)", async () => {
    await start({
      calm: { manifest: command("calm.go"), files: { "extension.js": `exports.activate = () => void require("vscode").commands.registerCommand("calm.go", async () => (console.log("so %s", "calm"), "calm"));` } },
      busy: { manifest: command("busy.go"), files: { "extension.js": `exports.activate = () => void require("vscode").commands.registerCommand("busy.go", async (ms) => { await null; const end = Date.now() + ms; while (Date.now() < end); return "done"; });` } },
    });
    expect(await run("calm.go")).toBe("calm");
    expect(host.lines).toEqual([{ level: "info", text: "so calm", extension: "test.calm" }]);
    const done = run("busy.go", 5000);
    await vi.waitFor(() => expect(host.watchdog).toEqual([{ kind: "blocked", seconds: 3, extension: "test.busy" }]), { timeout: 6000 });
    expect(await done).toBe("done");
    await vi.waitFor(() => expect(host.watchdog.at(-1)).toEqual({ kind: "running" }), { timeout: 3000 });
    // A host that hangs while its window goes does not stay.
    void run("busy.go", 60_000).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 100));
    host.leave();
    // Windows has no signals: it ends with a 1.
    expect(await host.exited).toBe(process.platform === "win32" ? 1 : null);
  }, 30_000);
});
