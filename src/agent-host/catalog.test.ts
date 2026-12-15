import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  agentsInstalled: vi.fn(),
  agentsRegistry: vi.fn(),
  agentsInstall: vi.fn(),
  agentsRemove: vi.fn(),
  errorMessage: (error: unknown) => (error as Error).message,
  isPlatformError: (error: unknown, code?: string) => (error as { code?: string }).code === code,
}));
vi.mock("../platform/ipc", () => ipc);

import { Catalog } from "./catalog";
import { installProblem } from "./problems";

const registry = (id: string, version: string, source: unknown = { kind: "npm", package: id }) => ({ id, name: id.toUpperCase(), version, description: "", website: null, repository: null, authors: [], license: null, source, args: [], env: {} });
const installed = (id: string, version: string, launch: unknown, missing: unknown = null) => ({ id, name: id.toUpperCase(), version, source: { kind: "npm", package: id }, launch, missing });

describe("the catalog", () => {
  let catalog: Catalog;
  beforeEach(async () => {
    ipc.agentsRegistry.mockResolvedValue({ agents: [registry("claude-acp", "2"), registry("codex-acp", "1"), registry("gemini", "1"), registry("extra", "1"), registry("elsewhere", "1", null)], fetchedAt: 1, error: null });
    ipc.agentsInstalled.mockResolvedValue([
      installed("claude-acp", "1", { command: "/a/claude", args: [], env: {} }),
      installed("codex-acp", "1", { command: "/usr/bin/node", args: ["/a/codex.js"], env: {} }),
      installed("grok-build", "1", { command: "/a/grok", args: ["agent", "stdio"], env: { X: "1" } }),
      installed("gone", "1", null, "files"),
      installed("script", "1", null, "node"),
    ]);
    catalog = new Catalog();
    await catalog.loadInstalled();
  });

  const ids = () => catalog.entries.value.map((e) => e.id);

  it("has the four profiles before the registry was ever read (ACP-5, ACP-6)", async () => {
    expect(ipc.agentsRegistry).not.toHaveBeenCalled();
    expect(catalog.entries.value.filter((e) => e.profile).map((e) => `${e.profile!.name} ${e.id} ${e.ready}`)).toEqual(["Claude claude-acp true", "GPT codex-acp true", "Grok grok-build true", "Gemini antigravity-acp false"]);
    await catalog.loadRegistry();
    // The registry has another one for Gemini here.
    expect(ids()).toContain("gemini");
    expect(ids()).not.toContain("antigravity-acp");
  });

  it("knows of updates (ACP-6)", async () => {
    await catalog.loadRegistry();
    expect(catalog.entry("claude-acp")).toMatchObject({ update: "2", ready: true });
    expect(catalog.entry("codex-acp")?.update).toBeUndefined();
    expect(catalog.entry("extra")).toMatchObject({ ready: false });
  });

  it("takes the user's agents and changes to others from the settings (ACP-7)", async () => {
    catalog.resolve = async (value) => value.replace("${env:KEY}", "k");
    catalog.setSettings({
      mine: { name: "Mine", command: "/bin/mine", args: ["--acp", 1], env: { KEY: "${env:KEY}", N: 2 }, askMode: "ask" },
      "codex-acp": { args: ["-v"], env: { A: "1" } },
      nonsense: "x",
      unknown: { args: [] },
    });
    expect(catalog.entry("mine")).toMatchObject({ name: "Mine", ready: true });
    expect(catalog.entry("unknown")).toBeUndefined();
    expect(await catalog.launchPlan("mine")).toEqual({ command: "/bin/mine", args: ["--acp"], env: { KEY: "k" }, askModes: ["ask"], asks: false });
    expect(await catalog.launchPlan("codex-acp")).toEqual({ command: "/usr/bin/node", args: ["/a/codex.js", "-v"], env: { A: "1" }, askModes: ["read-only"], asks: false });
  });

  it("makes each profile's agent ask (ACP-5)", async () => {
    expect((await catalog.launchPlan("claude-acp")).askModes[0]).toBe("default");
    expect(await catalog.launchPlan("grok-build")).toMatchObject({ args: ["--permission-mode", "default", "agent", "stdio"], env: { X: "1", GROK_AUTO_PERMISSION_MODE: "0" }, asks: true });
    ipc.agentsInstalled.mockResolvedValue([installed("antigravity-acp", "1", { command: "/a/antigravity", args: ["acp"], env: {} })]);
    await catalog.loadInstalled();
    // Its own setting has the last word, so a thread must not say that it asks.
    expect(await catalog.launchPlan("antigravity-acp")).toMatchObject({ args: ["acp"], askModes: ["default", "plan"], setting: "toolPermission" });
  });

  it("keeps an agent from what a folder that is not trusted sets up for it (SEC-2)", async () => {
    const folder = ["/work/app"];
    const claude = await catalog.launchPlan("claude-acp", folder);
    expect(claude.meta).toEqual({ claudeCode: { options: { settingSources: ["user"] } } });
    expect(claude.heedsFolder).toBeUndefined();
    // Whatever the user says there about this folder, and not what they say about anything else.
    catalog.setSettings({ "codex-acp": { env: { CODEX_CONFIG: JSON.stringify({ model: "m", "projects./work.trust_level": "trusted", projects: { "/work/app": { trust_level: "trusted" } } }) } } });
    const codex = await catalog.launchPlan("codex-acp", folder);
    expect(JSON.parse(codex.env.CODEX_CONFIG)).toEqual({
      model: "m",
      projects: { "/work/app": { trust_level: "trusted" } },
      "projects./work/app.trust_level": "untrusted",
      "projects./work.trust_level": "untrusted",
      "projects./.trust_level": "untrusted",
    });
    expect(codex.heedsFolder).toBeUndefined();
    ipc.agentsInstalled.mockResolvedValue([installed("gemini", "1", { command: "/usr/bin/node", args: ["/a/gemini.js", "--acp"], env: {} })]);
    await catalog.loadInstalled();
    catalog.setSettings({ gemini: { env: { GEMINI_CLI_TRUST_WORKSPACE: "true" } } });
    expect(await catalog.launchPlan("gemini", folder)).toMatchObject({ env: { GEMINI_CLI_TRUST_WORKSPACE: "false" } });
  });

  it("knows which agents it cannot keep from that", async () => {
    catalog.setSettings({ mine: { command: "/bin/mine" }, "claude-acp": { command: "/bin/other" } });
    for (const id of ["mine", "grok-build", "claude-acp"]) expect((await catalog.launchPlan(id, ["/work"])).heedsFolder, id).toBe(true);
  });

  it("changes nothing in a folder that is trusted", async () => {
    catalog.setSettings({ mine: { command: "/bin/mine" } });
    for (const id of ["mine", "grok-build", "claude-acp", "codex-acp"]) {
      const plan = await catalog.launchPlan(id);
      expect([plan.meta, plan.heedsFolder, plan.env.CODEX_CONFIG], id).toEqual([undefined, undefined, undefined]);
    }
  });

  it("says what to install (ACP-10)", async () => {
    await expect(catalog.launchPlan("gemini")).rejects.toMatchObject({ problem: { kind: "install", advice: "Install it on the Agents page." } });
    await expect(catalog.launchPlan("gone")).rejects.toMatchObject({ problem: { kind: "install" } });
    await expect(catalog.launchPlan("script")).rejects.toMatchObject({ problem: { kind: "node" } });
    expect(installProblem({ code: "ENODEVERSION", message: "this agent needs Node.js 22 or newer; this computer has 18.1.0" })).toEqual({
      message: "This agent needs Node.js 22 or newer; this computer has 18.1.0.",
      advice: "Install Node.js from nodejs.org, then restart Twominal Code.",
    });
  });

  it("shows how an installation goes on", async () => {
    const seen: string[] = [];
    ipc.agentsInstall.mockImplementation(async (_id: string, _allow: boolean, on: (event: unknown) => void) => {
      for (const event of [{ kind: "download", received: 3 << 20, total: 6 << 20 }, { kind: "download", received: 3 << 20, total: null }, { kind: "unpack" }, { kind: "log", text: "added 3 packages" }]) {
        on(event);
        const state = catalog.installing.value.get("extra")!;
        seen.push(`${state.text} ${state.progress ?? "-"}`);
      }
    });
    const log: string[] = [];
    await catalog.install("extra", false, (line) => log.push(line));
    expect(seen).toEqual(["Downloading 3 MB of 6 MB 0.5", "Downloading 3 MB -", "Unpacking… -", "Installing… -"]);
    expect(log).toEqual(["added 3 packages"]);
    expect(catalog.installing.value.size).toBe(0);
  });
});
