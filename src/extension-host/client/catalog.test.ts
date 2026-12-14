import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  extensionsInstalled: vi.fn(),
  extensionsVersions: vi.fn(),
  extensionsDetails: vi.fn(),
  extensionsInstall: vi.fn(async () => undefined),
  extensionsInstallVsix: vi.fn(async () => undefined),
  extensionsReadVsix: vi.fn(),
  extensionsRemove: vi.fn(async () => undefined),
  extensionsDisable: vi.fn(),
}));
vi.mock("../../platform/ipc", () => ipc);

import type { InstalledExtension } from "../../platform/ipc";
import { chooseVersion, ExtensionCatalog, offText } from "./catalog";

const engines = { vscode: "^1.90.0" };

function installed(id: string, more: { version?: string; manifest?: object | null; preRelease?: boolean; source?: InstalledExtension["source"] } = {}): InstalledExtension {
  const [publisher, name] = id.split(".");
  const version = more.version ?? "1.0.0";
  return {
    id,
    version,
    source: more.source ?? { kind: "registry", address: "https://open-vsx.org" },
    preRelease: more.preRelease ?? false,
    installedAt: 0,
    path: `/ext/${id}-${version}`,
    manifest: more.manifest === null ? null : { publisher, name, version, engines, main: "./main", ...more.manifest },
    nls: null,
    problem: more.manifest === null ? "its files are gone" : null,
  };
}

/** What is installed, as the app would say it; the mocks change it. */
let disk: InstalledExtension[];
let disabled: Set<string>;
/** The registry: versions by id, the newest first. */
let registry: Record<string, { version: string; engine?: string; preRelease?: boolean; dependencies?: string[]; pack?: string[]; checksum?: boolean }[]>;

beforeEach(() => {
  vi.clearAllMocks();
  disk = [];
  disabled = new Set();
  registry = {};
  ipc.extensionsInstalled.mockImplementation(async () => ({ extensions: disk, disabled: [...disabled] }));
  ipc.extensionsDisable.mockImplementation(async (id: string, off: boolean) => void (off ? disabled.add(id.toLowerCase()) : disabled.delete(id.toLowerCase())));
  ipc.extensionsVersions.mockImplementation(async (id: string, offset: number) => {
    const all = (registry[id] ?? []).map((v) => ({ engine: "^1.90.0", preRelease: false, date: "", ...v }));
    return { versions: all.slice(offset, offset + 2), next: all.length > offset + 2 ? offset + 2 : null };
  });
  ipc.extensionsDetails.mockImplementation(async (id: string, version: string) => {
    const found = registry[id]?.find((v) => v.version === version);
    if (!found) throw new Error(`the registry has no ${id} ${version}`);
    return { id, name: id.split(".")[1], dependencies: [], pack: [], checksum: true, ...found };
  });
});

async function catalogWith(...extensions: InstalledExtension[]): Promise<ExtensionCatalog> {
  disk = extensions;
  const catalog = new ExtensionCatalog();
  await catalog.load(true);
  return catalog;
}

const offs = (catalog: ExtensionCatalog) => Object.fromEntries(catalog.entries.value.map((e) => [e.id, e.off?.kind]));

describe("which extensions may run", () => {
  it("turns them off and on, everywhere or here", async () => {
    const catalog = await catalogWith(installed("A.b"));
    const saved = vi.fn();
    catalog.saveWorkspace = saved;
    await catalog.enable("a.B", false, "everywhere");
    expect(offs(catalog)).toEqual({ "A.b": "everywhere" });
    await catalog.enable("A.b", true, "workspace");
    expect(offs(catalog)).toEqual({ "A.b": undefined });
    expect(saved).toHaveBeenLastCalledWith({ "a.b": true });
    // As it is everywhere: this workspace has nothing to say any more.
    await catalog.enable("A.b", false, "workspace");
    expect(saved).toHaveBeenLastCalledWith({});
    await catalog.enable("A.b", true, "everywhere");
    await catalog.enable("A.b", false, "workspace");
    expect(offs(catalog)).toEqual({ "A.b": "workspace" });
    // What is said for everywhere holds here too.
    await catalog.enable("A.b", true, "everywhere");
    expect(offs(catalog)).toEqual({ "A.b": undefined });
  });

  it("keeps what a workspace said", async () => {
    const catalog = await catalogWith(installed("a.b"));
    catalog.restoreWorkspace({ "a.b": false, "c.d": "nonsense" });
    expect(offs(catalog)).toEqual({ "a.b": "workspace" });
    catalog.restoreWorkspace("nonsense");
    expect(offs(catalog)).toEqual({ "a.b": "workspace" });
  });

  it("needs what an extension depends on (EXT-7)", async () => {
    const needs = (...extensionDependencies: string[]) => ({ manifest: { extensionDependencies } });
    const catalog = await catalogWith(installed("a.a", needs("B.b", "vscode.git")), installed("b.b", needs("c.c")), installed("c.c"), installed("d.d", needs("x.gone")), installed("e.e", needs("f.f")), installed("f.f", needs("e.e")));
    expect(offs(catalog)).toEqual({ "a.a": undefined, "b.b": undefined, "c.c": undefined, "d.d": "dependency", "e.e": undefined, "f.f": undefined });
    expect(offText(catalog.entry("d.d")!.off)).toBe("Off: it needs x.gone, which is not installed.");
    await catalog.enable("c.c", false, "everywhere");
    expect(offs(catalog)).toMatchObject({ "a.a": "dependency", "b.b": "dependency", "c.c": "everywhere" });
    expect(offText(catalog.entry("a.a")!.off)).toBe("Off: it needs b.b, which is off.");
    expect(catalog.dependents("C.c").map((e) => e.id)).toEqual(["b.b"]);
    expect(catalog.enabled.value.map((e) => e.id)).toEqual(["e.e", "f.f"]);
  });

  it("runs none in safe mode (EXT-14), and never what does not fit (EXT-4)", async () => {
    const catalog = await catalogWith(installed("a.a"), installed("b.b", { manifest: { engines: { vscode: "^9.0.0" } } }), installed("c.c", { manifest: null }));
    expect(offs(catalog)).toEqual({ "a.a": undefined, "b.b": "problem", "c.c": "problem" });
    expect(offText(catalog.entry("c.c")!.off)).toBe("It cannot be loaded: its files are gone.");
    catalog.safeMode.value = true;
    expect(offs(catalog)).toEqual({ "a.a": "safeMode", "b.b": "problem", "c.c": "problem" });
    expect(catalog.enabled.value).toEqual([]);
  });
});

describe("workspaces that are not trusted (EXT-10)", () => {
  it("turns off what does not say that it is safe there", async () => {
    const says = (supported?: unknown, more: object = {}) => ({ manifest: { ...(supported === undefined ? {} : { capabilities: { untrustedWorkspaces: { supported, ...more } } }), ...more } });
    const catalog = await catalogWith(
      installed("a.silent", says()),
      installed("a.theme", says(undefined, { main: undefined })),
      installed("a.yes", says(true)),
      installed("a.no", says(false, { description: "It runs your linter." })),
      installed("a.some", says("limited", { restrictedConfigurations: ["some.path"] })),
    );
    expect(catalog.enabled.value).toHaveLength(5);
    catalog.trusted.value = false;
    expect(offs(catalog)).toEqual({ "a.silent": "untrusted", "a.theme": undefined, "a.yes": undefined, "a.no": "untrusted", "a.some": undefined });
    expect(offText(catalog.entry("a.no")!.off)).toBe("Off in Restricted Mode. It runs your linter.");
    expect([...catalog.restrictedSettings.value]).toEqual(["some.path"]);
    // The user knows better.
    catalog.untrustedSupport.value = new Map<string, boolean | "limited">([["a.silent", true], ["a.yes", false]]);
    expect(offs(catalog)).toMatchObject({ "a.silent": undefined, "a.yes": "untrusted" });
    // Disabled stays disabled.
    await catalog.enable("a.no", false, "everywhere");
    expect(offs(catalog)).toMatchObject({ "a.no": "everywhere" });
  });
});

describe("choosing a version", () => {
  it("looks further back for one that is final and fits", async () => {
    registry["a.b"] = [{ version: "4.0.0", engine: "^9.0.0" }, { version: "3.0.0", preRelease: true }, { version: "2.0.0", engine: "^9.0.0" }, { version: "1.0.0" }];
    expect((await chooseVersion("a.b", false)).version).toBe("1.0.0");
    expect((await chooseVersion("a.b", true)).version).toBe("3.0.0");
  });

  it("says why there is none", async () => {
    registry["a.b"] = [{ version: "4.0.0", engine: "^9.0.0" }];
    await expect(chooseVersion("a.b", false)).rejects.toThrow("No version of a.b fits this app, which has the extension API of VS Code 1.150.0. The newest needs VS Code ^9.0.0.");
    await expect(chooseVersion("a.gone", false)).rejects.toThrow("The registry has no a.gone");
    ipc.extensionsVersions.mockClear();
    await expect(chooseVersion("ms-vscode.cpptools", false)).rejects.toThrow("Microsoft's license");
    expect(ipc.extensionsVersions).not.toHaveBeenCalled();
  });
});

describe("installing", () => {
  it("brings what an extension needs first, and its pack after it", async () => {
    registry = {
      "a.main": [{ version: "2.0.0", dependencies: ["a.needed", "vscode.git", "a.have"], pack: ["a.member", "a.gone", "a.needed"] }],
      "a.needed": [{ version: "1.0.0", dependencies: ["a.deep"] }],
      "a.deep": [{ version: "1.0.0", dependencies: ["a.main"] }],
      "a.member": [{ version: "1.0.0", checksum: false }],
    };
    const catalog = await catalogWith(installed("a.have"));
    const plan = await catalog.plan("a.main");
    expect(plan.steps.map((s) => [s.id, s.version, s.optional, s.checksum])).toEqual([
      ["a.deep", "1.0.0", false, true],
      ["a.needed", "1.0.0", false, true],
      ["a.main", "2.0.0", false, true],
      ["a.member", "1.0.0", true, false],
    ]);
    expect(plan.left).toEqual([{ id: "a.gone", reason: expect.stringContaining("no a.gone") }]);
    expect(ipc.extensionsInstall).not.toHaveBeenCalled();
    const left = await catalog.install(plan, true);
    expect(ipc.extensionsInstall.mock.calls.map((call: unknown[]) => call[0])).toEqual(["a.deep", "a.needed", "a.main", "a.member"]);
    expect(left).toEqual(plan.left);
    expect(catalog.installing.value.size).toBe(0);
  });

  it("gives up if something it needs is missing, but not for a member of a pack", async () => {
    registry = {
      "a.main": [{ version: "1.0.0", pack: ["a.bad", "a.good"] }],
      // Both need the same: it comes with the one that can be installed.
      "a.bad": [{ version: "1.0.0", dependencies: ["a.shared", "a.gone"] }],
      "a.good": [{ version: "1.0.0", dependencies: ["a.shared"] }],
      "a.shared": [{ version: "1.0.0" }],
    };
    const catalog = await catalogWith();
    await expect(catalog.plan("a.bad")).rejects.toThrow("no a.gone");
    const plan = await catalog.plan("a.main");
    expect(plan.steps.map((s) => s.id)).toEqual(["a.main", "a.shared", "a.good"]);
    expect(plan.left.map((l) => l.id)).toEqual(["a.bad"]);
  });

  it("stops at the first that fails, unless it is optional", async () => {
    registry = { "a.main": [{ version: "1.0.0", pack: ["a.x"] }], "a.x": [{ version: "1.0.0" }] };
    const catalog = await catalogWith();
    ipc.extensionsInstall.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("disk full"));
    expect(await catalog.install(await catalog.plan("a.main"), false)).toEqual([{ id: "a.x", reason: "disk full" }]);
    ipc.extensionsInstall.mockRejectedValueOnce(new Error("disk full"));
    await expect(catalog.install(await catalog.plan("a.main"), false)).rejects.toThrow("disk full");
    expect(catalog.installing.value.size).toBe(0);
  });

  it("reads a VSIX file before it takes it", async () => {
    const catalog = await catalogWith();
    const read = (manifest: unknown) => ipc.extensionsReadVsix.mockResolvedValueOnce({ manifest, nls: null });
    read({ publisher: "a", name: "b", version: "1.0.0", engines });
    expect((await catalog.checkVsix("/x.vsix")).manifest.name).toBe("b");
    read({ publisher: "a", name: "b", version: "1.0.0", engines: { vscode: "^9.0.0" } });
    await expect(catalog.checkVsix("/x.vsix")).rejects.toThrow("b cannot be installed. It is made for VS Code ^9.0.0.");
    read({ publisher: "vscode", name: "git", version: "1.0.0", engines });
    await expect(catalog.checkVsix("/x.vsix")).rejects.toThrow("part of this app");
    read({});
    await expect(catalog.checkVsix("/x.vsix")).rejects.toThrow("does not say which extension");
  });
});

describe("updates", () => {
  it("finds newer versions of what came from a registry", async () => {
    registry = {
      "a.old": [{ version: "1.10.0" }, { version: "1.9.0" }],
      "a.new": [{ version: "1.0.0" }],
      "a.file": [{ version: "9.0.0" }],
      "a.pre": [{ version: "2.0.0", preRelease: true }, { version: "1.0.0" }],
    };
    const catalog = await catalogWith(installed("a.old", { version: "1.9.0" }), installed("a.new"), installed("a.file", { source: { kind: "file" } }), installed("a.pre", { preRelease: true }), installed("a.gone"));
    const failed = await catalog.checkUpdates();
    expect(failed.map((f) => f.id)).toEqual(["a.gone"]);
    const updates = () => Object.fromEntries(catalog.entries.value.filter((e) => e.update).map((e) => [e.id, e.update]));
    expect(updates()).toEqual({ "a.old": "1.10.0", "a.pre": "2.0.0" });
    // Another window shows the same, and nothing that is older than what it has.
    const other = await catalogWith(installed("a.old", { version: "1.10.0" }), installed("a.pre"));
    other.restoreUpdates(catalog.knownUpdates());
    expect(other.entries.value.map((e) => e.update)).toEqual([undefined, "2.0.0"]);
  });
});
