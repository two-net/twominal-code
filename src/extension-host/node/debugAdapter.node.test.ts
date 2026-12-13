// Debug adapters that the host runs (SRS EXT-6), as real programs.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdapterData } from "../protocol/debug";
import { declaredAdapter } from "./api/debug";
import { DapReader, dapFrame } from "./dapStream";
import { startAdapter } from "./debugAdapter";
import { TOY_ADAPTER } from "./toyAdapter.node";

let folder: string;
let program: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "twominal-adapter-"));
  program = join(folder, "toy.cjs");
  await writeFile(program, TOY_ADAPTER);
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe("messages in a stream", () => {
  it("come out whole, wherever the bytes are cut", () => {
    const messages = [{ seq: 1, text: "héllo 😀" }, { seq: 2 }];
    const bytes = Buffer.concat(messages.map(dapFrame));
    for (let cut = 1; cut < bytes.length; cut++) {
      const reader = new DapReader();
      expect([...reader.push(bytes.subarray(0, cut)), ...reader.push(bytes.subarray(cut))]).toEqual(messages);
    }
  });

  it("may have other headers, and something else between them", () => {
    const reader = new DapReader();
    expect(reader.push(Buffer.from('noise\r\n\r\nContent-Type: x\r\ncontent-length: 7\r\n\r\n{"a":1}Content-Length: 2\r\n\r\n{]'))).toEqual([{ a: 1 }]);
    expect(reader.push(dapFrame({ b: 2 }))).toEqual([{ b: 2 }]);
  });
});

/** Starts one, has it say hello, and gives what happened. */
async function talk(adapter: AdapterData) {
  const messages: { command?: string; body?: { cwd?: string; env?: string } }[] = [];
  const logged: string[] = [];
  const closed = vi.fn();
  const running = await startAdapter(adapter, { message: (message) => messages.push(message), log: (text) => logged.push(text), closed });
  running.send({ seq: 1, type: "request", command: "ask", arguments: { a: 1 } });
  await vi.waitFor(() => expect(messages[0]).toMatchObject({ command: "ask", success: true, body: { got: { a: 1 } } }), 10_000);
  return { running, messages, logged, closed };
}

describe("an adapter", () => {
  it("is a program that talks on its stdout", async () => {
    const { running, messages, logged, closed } = await talk({ kind: "executable", command: "node", args: [program], cwd: folder, env: { TOY: "yes" } });
    expect(messages[0]!.body).toMatchObject({ env: "yes" });
    expect(messages[0]!.body!.cwd).toContain("twominal-adapter-");
    expect(logged).toEqual(["the toy is here"]);
    running.send({ seq: 2, type: "request", command: "die" });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledWith(3, null, undefined), 10_000);
    // Nobody is there any more.
    running.send({ seq: 3, type: "request", command: "ask" });
    running.stop();
    expect(closed).toHaveBeenCalledOnce();
  });

  it("ends when it is told to", async () => {
    const { running, closed } = await talk({ kind: "executable", command: "node", args: [program] });
    running.stop();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce(), 10_000);
  });

  it("is a program that listens on a port", async () => {
    const { running, closed } = await talk({ kind: "executableServer", command: "node", args: [program, "--listen={port}"] });
    running.stop();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce(), 10_000);
  });

  it.skipIf(process.platform === "win32")("is there already, on a port or a pipe", async () => {
    const module = { exports: {} as { serve(where: number | string): Promise<number | string> } };
    const { createRequire } = await import("node:module");
    new Function("exports", "require", "module", TOY_ADAPTER)(module.exports, createRequire(import.meta.url), module);
    const port = (await module.exports.serve(0)) as number;
    const one = await talk({ kind: "server", port });
    one.running.stop();
    expect(one.closed).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(one.closed).toHaveBeenCalledWith(null, null, undefined), 10_000);
    const path = join(folder, "pipe");
    await module.exports.serve(path);
    const two = await talk({ kind: "pipe", path });
    two.running.stop();
  });

  it("that cannot be started says why", async () => {
    const listeners = { message: vi.fn(), log: vi.fn(), closed: vi.fn() };
    await expect(startAdapter({ kind: "executable", command: "/not/there" }, listeners)).rejects.toThrow("Debug adapter executable '/not/there' does not exist.");
    await expect(startAdapter({ kind: "executableServer", command: "node", args: ["-e", "0"] }, listeners)).rejects.toThrow("The debug adapter ended before it could be reached");
  });
});

describe("an adapter in a manifest", () => {
  const manifest = (debugger_: object) => ({ contributes: { debuggers: [{ type: "other" }, { type: "toy", ...debugger_ }] } });
  it("is a program of the extension, maybe for a runtime", () => {
    expect(declaredAdapter(manifest({ program: "./out/adapter.js", runtime: "node", runtimeArgs: ["--x"], args: ["a"] }), "/ext", "toy")).toEqual({ kind: "executable", command: "node", args: ["--x", "/ext/out/adapter.js", "a"] });
    expect(declaredAdapter(manifest({ program: "bin/adapter", windows: { program: "bin/adapter.exe" }, osx: { args: ["mac"] } }), "/ext", "toy", "win32")).toEqual({ kind: "executable", command: "/ext/bin/adapter.exe", args: [] });
    expect(declaredAdapter(manifest({ program: "bin/adapter", osx: { args: ["mac"] } }), "/ext", "toy", "darwin")).toEqual({ kind: "executable", command: "/ext/bin/adapter", args: ["mac"] });
    expect(declaredAdapter(manifest({}), "/ext", "toy")).toBeUndefined();
    expect(declaredAdapter({}, "/ext", "toy")).toBeUndefined();
  });
});
