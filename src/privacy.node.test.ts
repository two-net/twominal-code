// The product sends nothing anywhere by itself: no telemetry (SRS SEC-3), no
// code and no prompts (SEC-4). These tests hold the few ways out that there
// are. Whoever needs another one has to come by here and say what it is for.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { native, program, ROOT, textOf, using } from "./sources.node";

describe("nothing is sent by the product itself (SEC-3, SEC-4)", () => {
  it("looks at all of the program", () => {
    expect(program.length).toBeGreaterThan(300);
    expect(native.length).toBeGreaterThan(30);
  });

  it("the window asks the network for nothing", () => {
    // Grammars and their engine, which are files of the app and of extensions, and what PDFs need, which are files of the app.
    expect(using(program, /(?<![.\w])(?:(?:window|globalThis|self)\.)?fetch\s*\(/)).toEqual(["editor-core/textmate.ts", "workbench/pdf/pdfData.ts"]);
    expect(using(program, /\bnew (?:WebSocket|EventSource|XMLHttpRequest|WebTransport|RTCPeerConnection)\b|\bsendBeacon\b/)).toEqual([]);
  });

  it("the window could not reach another host if it tried", () => {
    const { csp, devCsp } = (JSON.parse(textOf("src-tauri/tauri.conf.json")) as { app: { security: Record<"csp" | "devCsp", string> } }).app.security;
    for (const policy of [csp, devCsp]) {
      const sources = policy.split(";").flatMap((directive) => directive.trim().split(/\s+/).slice(1));
      expect(sources.filter((source) => !/^'[\w-]+'$|^(data|blob|asset|ipc):$|^(http|ws):\/\/(asset\.localhost|ipc\.localhost|localhost|127\.0\.0\.1)(:(\d+|\*))?$/.test(source))).toEqual([]);
      expect(policy).toMatch(/default-src 'self'/);
    }
    const { permissions } = JSON.parse(textOf("src-tauri/capabilities/default.json")) as { permissions: string[] };
    expect(readdirSync(join(ROOT, "src-tauri/capabilities"))).toEqual(["default.json"]);
    expect(permissions.filter((one) => !/^(core|dialog|opener|clipboard-manager|log|notification):/.test(one))).toEqual([]);
  });

  it("the extension host only talks to this computer, as far as the app's own part goes", () => {
    // `connection` and `watchdog` to the app, `debugAdapter` to adapters that the user starts.
    expect(using(program, /from "(?:node:)?(?:https?|http2|net|tls|dgram|undici)"/)).toEqual(["extension-host/node/connection.ts", "extension-host/node/debugAdapter.ts", "extension-host/node/watchdog.ts"]);
  });

  it("the native side has one way to ask the web, and only the two registries, what they offer, and the app's own releases use it", () => {
    expect(using(native, /\b(?:ureq|reqwest|hyper|curl|isahc|attohttpc)::/)).toEqual(["platform/download.rs"]);
    // The update gets the app's own releases only (UPD-1), as update.rs holds.
    expect(using(native, /\bdownload::(?:bytes|text|file)\(/)).toEqual(["platform/agents/install.rs", "platform/agents/registry.rs", "platform/extensions/mod.rs", "platform/extensions/registry.rs", "platform/update.rs"]);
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
      // The releases of the app, for its updates (UPD-1).
      "github.com in platform/update.rs",
      "open-vsx.org in platform/extensions/registry.rs",
    ]);
  });
});
