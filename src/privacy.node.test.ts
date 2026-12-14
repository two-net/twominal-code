// The product sends nothing anywhere by itself: no telemetry (SRS SEC-3), no
// code and no prompts (SEC-4). These tests hold the few ways out that there
// are. Whoever needs another one has to come by here and say what it is for.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const filesIn = (folder: string, kind: RegExp) =>
  readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => kind.test(name))
    .map((name) => ({ name, text: readFileSync(join(ROOT, folder, name), "utf8") }));

/** What runs in the window and in the extension host. */
const program = filesIn("src", /\.(tsx?|mjs|html)$/).filter(({ name }) => !/\.test\.tsx?$|\.node\.ts$|^agent-host\/testing\//.test(name));
/** The Rust side, without its tests, which are at the end of each file. */
const native = filesIn("src-tauri/src", /\.rs$/).map(({ name, text }) => ({ name, text: text.split(/^#\[cfg\(test\)\]\n(?:pub )?mod /m)[0] }));
const using = (files: typeof program, what: RegExp) =>
  files
    .filter(({ text }) => what.test(text))
    .map(({ name }) => name)
    .sort();

describe("nothing is sent by the product itself (SEC-3, SEC-4)", () => {
  it("looks at all of the program", () => {
    expect(program.length).toBeGreaterThan(300);
    expect(native.length).toBeGreaterThan(30);
  });

  it("the window asks the network for nothing", () => {
    // Grammars and their engine, which are files of the app and of extensions.
    expect(using(program, /(?<![.\w])(?:(?:window|globalThis|self)\.)?fetch\s*\(/)).toEqual(["editor-core/textmate.ts"]);
    expect(using(program, /\bnew (?:WebSocket|EventSource|XMLHttpRequest|WebTransport|RTCPeerConnection)\b|\bsendBeacon\b/)).toEqual([]);
  });

  it("the window could not reach another host if it tried", () => {
    const { csp, devCsp } = (JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8")) as { app: { security: Record<"csp" | "devCsp", string> } }).app.security;
    for (const policy of [csp, devCsp]) {
      const sources = policy.split(";").flatMap((directive) => directive.trim().split(/\s+/).slice(1));
      expect(sources.filter((source) => !/^'[\w-]+'$|^(data|blob|asset|ipc):$|^(http|ws):\/\/(asset\.localhost|ipc\.localhost|localhost|127\.0\.0\.1)(:(\d+|\*))?$/.test(source))).toEqual([]);
      expect(policy).toMatch(/default-src 'self'/);
    }
    const { permissions } = JSON.parse(readFileSync(join(ROOT, "src-tauri/capabilities/default.json"), "utf8")) as { permissions: string[] };
    expect(readdirSync(join(ROOT, "src-tauri/capabilities"))).toEqual(["default.json"]);
    expect(permissions.filter((one) => !/^(core|dialog|opener|clipboard-manager|log|notification):/.test(one))).toEqual([]);
  });

  it("the extension host only talks to this computer, as far as the app's own part goes", () => {
    // `connection` and `watchdog` to the app, `debugAdapter` to adapters that the user starts.
    expect(using(program, /from "(?:node:)?(?:https?|http2|net|tls|dgram|undici)"/)).toEqual(["extension-host/node/connection.ts", "extension-host/node/debugAdapter.ts", "extension-host/node/watchdog.ts"]);
  });

  it("the native side has one way to ask the web, and only the two registries and what they offer use it", () => {
    expect(using(native, /\b(?:ureq|reqwest|hyper|curl|isahc|attohttpc)::/)).toEqual(["platform/download.rs"]);
    expect(using(native, /\bdownload::(?:bytes|text|file)\(/)).toEqual(["platform/agents/install.rs", "platform/agents/registry.rs", "platform/extensions/mod.rs", "platform/extensions/registry.rs"]);
    // It can only get: there is no way to send a body.
    const download = native.find(({ name }) => name === "platform/download.rs")!.text;
    expect(download).toMatch(/\.get\(/);
    expect(download).not.toMatch(/\.(?:post|put|patch|send_\w+)\s*\(/);
    // The rest is this computer, or the debug adapter that a launch configuration names.
    expect(using(native, /\b(?:TcpStream::connect|UdpSocket::bind)/)).toEqual(["platform/dap.rs", "platform/lane_tools.rs", "platform/network.rs"]);
  });

  it("the native side names no other place", () => {
    const hosts = native.flatMap(({ name, text }) =>
      text
        .split("\n")
        .filter((line) => !/^\s*\/\//.test(line))
        .flatMap((line) => [...line.matchAll(/https?:\/\/([\w.-]+)/g)].map(([, host]) => `${host} in ${name}`)),
    );
    expect([...new Set(hosts)].filter((one) => !/^(127\.0\.0\.1|localhost|[\w.]+\.localhost) /.test(one)).sort()).toEqual([
      "cdn.agentclientprotocol.com in platform/agents/registry.rs",
      // "Help: Open the website", and the word that begins a file of Git LFS.
      "git-lfs.github.com in platform/git_snapshot.rs",
      "github.com in menu.rs",
      "open-vsx.org in platform/extensions/registry.rs",
    ]);
  });
});
