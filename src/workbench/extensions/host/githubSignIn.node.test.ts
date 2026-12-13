// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Signing in to GitHub with VS Code's extension for it (SRS EXT-6), which has
// no app registered at GitHub here: it asks for a personal access token. A
// server on this computer is the GitHub of an enterprise; nothing is sent out.

import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { startAccounts } from "../../accounts/accountsContribution";
import { currentQuickInput } from "../../quickinput/quickinput";

const ROOT = join(process.cwd(), "src-tauri/resources/extensions/github-authentication");
const settled = { timeout: 20_000, interval: 20 };
let home: string;
let opened: TestWindow;
let server: Server;
let address: string;
const requests: string[] = [];
const run = <T>(body: string, args?: unknown) => opened.run("run", body, args) as Promise<T>;
const asked = () => world.dialogs.splice(0).map((dialog) => String((dialog as { message: string }).message));

describe.skipIf(!existsSync(ROOT))("signing in to GitHub", () => {
  beforeAll(async () => {
    server = createServer(({ url, headers }, answer) => {
      requests.push(`${url} ${headers.authorization}`);
      answer.setHeader("content-type", "application/json");
      if (headers.authorization !== "token made-up") answer.statusCode = 401;
      else answer.setHeader("x-oauth-scopes", "repo, read:user");
      answer.end(JSON.stringify({ id: 7, login: "somebody" }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    home = await realpath(await mkdtemp(join(tmpdir(), "twominal-github-")));
    const own = await makeExtension(join(home, "extensions"), "asker", { manifest: { displayName: "Asker", activationEvents: ["*"] }, files: { "extension.js": RUNNER } });
    opened = await startTestWindow({ home, folder: home, extensions: [await installedIn(ROOT, { kind: "builtin" }), await installedIn(own.path)], settings: { "github-enterprise.uris": [address] }, launch: launchHost });
    startAccounts();
    await vi.waitFor(() => run("return 1"), settled);
  }, 60_000);
  afterAll(async () => {
    await opened?.dispose();
    server?.close();
    await rm(home, { recursive: true, force: true });
  });
  beforeEach(() => {
    world.answers = [];
    world.dialogs = [];
    world.opened.length = 0;
    requests.length = 0;
  });

  it("goes by a token that the user makes, and not by the app of VS Code", async () => {
    world.answers = ["Allow", "Continue to GitHub"];
    const session = run(`return vscode.authentication.getSession("github", ["repo"], { createIfNone: true }).then((s) => s.account.label, (e) => e.message)`);
    const input = await vi.waitFor(() => {
      if (!currentQuickInput.value) throw new Error("It does not ask yet.");
      return currentQuickInput.value;
    }, settled);
    expect(world.opened).toEqual([expect.stringMatching(/^https:\/\/github\.com\/settings\/tokens\/new\?description=/)]);
    expect(asked().join("\n")).toContain("Personal Access Token");
    input.onHide?.();
    currentQuickInput.value = undefined;
    expect(await session).toMatch(/Cancel/i);
  });

  it("keeps the session, and tells nobody else", async () => {
    world.answers = ["Allow", "Continue to GitHub"];
    const session = run(`const s = await vscode.authentication.getSession("github-enterprise", ["repo"], { createIfNone: true }); return [s.account.label, s.accessToken, vscode.env.isTelemetryEnabled]`);
    await vi.waitFor(() => expect(currentQuickInput.value).toBeTruthy(), settled);
    currentQuickInput.value!.onValueChange("made-up");
    currentQuickInput.value!.onAccept!(undefined as never, { sideways: false } as never);
    expect(await session).toEqual([expect.stringContaining("somebody"), "made-up", false]);
    expect(new Set(requests)).toEqual(new Set(["/api/v3 token made-up", "/api/v3/user token made-up"]));
    expect(await run(`return (await vscode.authentication.getSession("github-enterprise", ["repo"], { silent: true })).accessToken`)).toBe("made-up");
  });
});
