// Updates of the installed agents by themselves (SRS UPD-2). How a version is
// downloaded, checked and put in place is tested in platform/agents.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentSource } from "../../platform/ipc";

const world = vi.hoisted(() => ({
  auto: true as unknown,
  state: {} as Record<string, unknown>,
  /** What is installed, by id. */
  versions: {} as Record<string, string>,
  registry: { agents: [] as object[], fetchedAt: 1, error: null as string | null },
  log: [] as string[],
  printed: [] as string[],
}));
const ipc = vi.hoisted(() => ({
  errorMessage: (error: unknown) => (error as Error).message,
  // A new object each time, as over the real bridge.
  agentsRegistry: vi.fn(async (_refresh: boolean) => ({ ...world.registry })),
  agentsInstalled: vi.fn(async () => Object.entries(world.versions).map(([id, version]) => ({ id, name: id, version, source: { kind: "npm", package: id }, launch: { command: `/${id}/${version}`, args: [], env: {} }, missing: null }))),
  agentsInstall: vi.fn(),
  agentsRemove: vi.fn(),
}));
vi.mock("../../platform/ipc", () => ipc);
vi.mock("../config/settingValue", () => ({ settingValue: () => world.auto }));
vi.mock("../output/output", () => ({ mainLog: { info: (line: string) => world.log.push(line), warn: (line: string) => world.log.push(line) } }));
vi.mock("../session/appState", () => ({ appState: { get: (key: string) => world.state[key], set: (key: string, value: unknown) => void (world.state[key] = value) } }));
const host = vi.hoisted(() => ({ catalog: undefined as unknown }));
vi.mock("./agentsService", () => ({ agentHost: () => host, output: (name: string) => ({ appendLine: (line: string) => world.printed.push(`${name}: ${line}`) }) }));

import { Catalog } from "../../agent-host/catalog";
import { afterStartAgentUpdates, updateAgents } from "./agentUpdates";

const HOUR = 60 * 60 * 1000;
const NPM: AgentSource = { kind: "npm", package: "a@2.0.0" };
const offers = (id: string, version: string, source: AgentSource | null = NPM) => ({ id, name: id, version, description: "", website: null, repository: null, authors: [], license: null, source, args: [], env: {} });
const installs = () => ipc.agentsInstall.mock.calls.map(([id, unverified]) => [id, unverified]);

/** Another window has a catalog of its own, and the same state. */
async function openWindow(): Promise<Catalog> {
  const catalog = new Catalog();
  await catalog.loadInstalled();
  host.catalog = catalog;
  return catalog;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.assign(world, { auto: true, state: {}, versions: { one: "1", two: "2" }, registry: { agents: [offers("one", "2"), offers("two", "2"), offers("other", "1")], fetchedAt: 1, error: null }, log: [], printed: [] });
  ipc.agentsInstall.mockImplementation(async (id: string, _unverified: boolean, on: (event: object) => void) => {
    on({ kind: "log", text: "added 3 packages" });
    world.versions[id] = "2";
  });
  await openWindow();
});
afterEach(() => vi.useRealTimers());

it("installs the newer versions of what is installed, and nothing else (UPD-2)", async () => {
  const catalog = await openWindow();
  await updateAgents();
  expect(installs()).toEqual([["one", false]]);
  // Not more often than once a day: that is what the kept copy is for.
  expect(ipc.agentsRegistry.mock.calls).toEqual([[false]]);
  expect(catalog.entry("one")).toMatchObject({ installed: { version: "2" } });
  expect(catalog.entry("one")?.update).toBeUndefined();
  expect(world.log).toEqual(["Updated agent one from 1 to 2"]);
  expect(world.printed).toEqual(["one: added 3 packages"]);
});

it("asks nobody while it is off, or while there is nothing to update (UPD-2, SEC-3)", async () => {
  for (const auto of [false, "no", 0]) {
    world.auto = auto;
    await updateAgents();
  }
  world.auto = true;
  world.versions = {};
  const catalog = await openWindow();
  // One of the user's own is not from the registry.
  catalog.setSettings({ mine: { command: "/bin/mine" } });
  await updateAgents();
  expect(ipc.agentsRegistry).not.toHaveBeenCalled();
  expect(ipc.agentsInstall).not.toHaveBeenCalled();
});

it("leaves what cannot be verified to the user (UPD-2, SEC-5)", async () => {
  world.versions = { bare: "1", uv: "1", npm: "1", gone: "1", one: "1" };
  world.registry.agents = [offers("bare", "2", { kind: "binary", archive: "https://example.com/a", cmd: "a", sha256: null }), offers("uv", "2", { kind: "uv", package: "a==2" }), offers("npm", "2"), offers("gone", "2", null), offers("one", "2")];
  const catalog = await openWindow();
  const install = ipc.agentsInstall.getMockImplementation()!;
  // That a package of npm has no checksum is known only once npm is asked.
  ipc.agentsInstall.mockImplementation(async (id, ...rest) => {
    if (id === "npm") throw Object.assign(new Error("the npm registry has no checksum for a"), { code: "ENOCHECKSUM" });
    return install(id, ...rest);
  });
  await updateAgents();
  // Never with a yes that nobody gave, and one that fails does not keep the next from its update.
  expect(installs()).toEqual([["npm", false], ["one", false]]);
  expect(world.log).toEqual(["Cannot update agent npm from 1 to 2: the npm registry has no checksum for a", "Updated agent one from 1 to 2"]);
  for (const id of ["bare", "uv", "npm"]) expect(catalog.entry(id), id).toMatchObject({ update: "2", installed: { version: "1" } });
});

it("tries a version once a day, in one of the windows (UPD-2)", async () => {
  ipc.agentsInstall.mockRejectedValue(new Error("no space left"));
  await updateAgents();
  await openWindow();
  await updateAgents();
  await vi.advanceTimersByTimeAsync(23 * HOUR);
  await updateAgents();
  expect(installs()).toHaveLength(1);
  // A newer one may be better.
  world.registry.agents = [offers("one", "3")];
  await updateAgents();
  expect(installs()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(24 * HOUR);
  await updateAgents();
  expect(installs()).toHaveLength(3);
  // The clock went back, or somebody wrote something else into the file.
  vi.setSystemTime(Date.now() - 48 * HOUR);
  await updateAgents();
  expect(installs()).toHaveLength(4);
  for (const broken of ["what", { one: "3" }, { one: { version: "3", at: "now" } }]) {
    world.state.agentUpdates = broken;
    await updateAgents();
  }
  expect(installs()).toHaveLength(7);
});

it("goes for it only once the registry can be reached (UPD-2, REL-3)", async () => {
  world.registry.error = "cannot reach cdn.agentclientprotocol.com";
  await updateAgents();
  expect(ipc.agentsInstall).not.toHaveBeenCalled();
  expect(world.state).toEqual({});
  world.registry = { ...world.registry, error: null };
  await updateAgents();
  expect(installs()).toEqual([["one", false]]);
});

it("stops when it is turned off, or the agent is removed, while another is installed (UPD-2)", async () => {
  world.versions = { one: "1", two: "1", three: "1", four: "1" };
  world.registry.agents = Object.keys(world.versions).map((id) => offers(id, "2"));
  await openWindow();
  const install = ipc.agentsInstall.getMockImplementation()!;
  ipc.agentsInstall.mockImplementationOnce(async (...args) => {
    delete world.versions.two;
    return install(...args);
  });
  ipc.agentsInstall.mockImplementationOnce(async (...args) => {
    world.auto = false;
    return install(...args);
  });
  await updateAgents();
  expect(installs().map(([id]) => id)).toEqual(["one", "three"]);
});

it("looks after the start, and then every hour (UPD-2)", async () => {
  const stop = afterStartAgentUpdates();
  // Not while the window starts (PERF-1).
  await vi.advanceTimersByTimeAsync(29_999);
  expect(ipc.agentsRegistry).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ipc.agentsRegistry).toHaveBeenCalledOnce();
  ipc.agentsRegistry.mockRejectedValueOnce(new Error("no answer"));
  await vi.advanceTimersByTimeAsync(2 * HOUR);
  expect(ipc.agentsRegistry).toHaveBeenCalledTimes(3);
  expect(world.log).toContain("Cannot look for updates of agents: no answer");
  stop();
  await vi.advanceTimersByTimeAsync(5 * HOUR);
  expect(ipc.agentsRegistry).toHaveBeenCalledTimes(3);
});
