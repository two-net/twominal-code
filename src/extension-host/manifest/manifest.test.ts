import { describe, expect, it } from "vitest";
import { API_VERSION, compareVersions, engineProblem, inRange } from "./engine";
import page from "../../../docs/compatibility.md?raw";
import { INCOMPATIBLE, knownProblem, newestThatFits, problemWith } from "./fits";
import { isExtensionId, readManifest, translate } from "./manifest";

describe("the engine check (EXT-4)", () => {
  it.each([
    ["^1.75.0", true],
    ["^1.150.0", true],
    ["^1.150.1", false],
    ["^1.151.0", false],
    ["^2.0.0", false],
    [">=1.60.0", true],
    [">= 1.60.0", true],
    ["1.x.x", true],
    ["1.*", true],
    ["*", true],
    ["", undefined],
    ["1.150.0", true],
    ["1.149.0", false],
    ["1.149", false],
    ["1.150", true],
    ["~1.150.0", true],
    ["~1.149.0", false],
    ["^1.101.0-insider", true],
    ["^1.8.0 || ^2.0.0", true],
    [">=1.200 || <1.10", false],
    [">=1.50.0 <1.100.0", false],
    ["1.50.0 - 1.200.0", true],
    [">1.149", true],
    [">1.150", false],
    ["<=1.150", true],
    ["^0.10.0", false],
    ["latest", undefined],
  ])("%s", (range, fits) => {
    if (range) expect(inRange("1.150.0", range)).toBe(fits);
    expect(engineProblem(range, "1.150.0") === undefined).toBe(fits === true);
  });

  it("explains itself", () => {
    expect(engineProblem("^1.200.0", "1.150.0")).toBe("It is made for VS Code ^1.200.0. This app has the extension API of VS Code 1.150.0.");
    expect(engineProblem(undefined)).toContain("does not say");
    expect(engineProblem("soon")).toContain("cannot be read: soon");
  });

  it("orders versions by number", () => {
    expect(["1.10.0", "1.9.0", "1.60.2026121108", "1.59.0", "2.0.0-beta", "2.0.0"].sort(compareVersions)).toEqual(["1.9.0", "1.10.0", "1.59.0", "1.60.2026121108", "2.0.0-beta", "2.0.0"]);
  });
});

describe("choosing a version", () => {
  const v = (version: string, preRelease = false, engine = "^1.90.0") => ({ version, preRelease, engine });

  it("takes the newest that fits and is final", () => {
    const versions = [v("3.0.0", false, "^1.999.0"), v("2.1.0", true), v("2.0.0"), v("1.0.0")];
    expect(newestThatFits(versions, false)?.version).toBe("2.0.0");
    expect(newestThatFits(versions, true)?.version).toBe("2.1.0");
  });

  it("takes one that is not final if there is no other, and none if none fits", () => {
    expect(newestThatFits([v("0.2.0", true), v("0.1.0", true)], false)?.version).toBe("0.2.0");
    expect(newestThatFits([v("1.0.0", false, "^9.0.0")], true)).toBeUndefined();
  });
});

describe("manifests", () => {
  const base = { publisher: "Pub", name: "ext", version: "1.0.0", engines: { vscode: "^1.90.0" } };

  it("puts in the texts", () => {
    const read = readManifest(
      { ...base, displayName: "%name%", description: "%gone%", contributes: { commands: [{ command: "a", title: "%title%" }] } },
      { name: "Name", title: { message: "Title", comment: ["for translators"] } },
    )!;
    expect(read.displayName).toBe("Name");
    expect(read.description).toBe("%gone%");
    expect(read.contributes).toEqual({ commands: [{ command: "a", title: "Title" }] });
    expect(translate("100%", {})).toBe("100%");
    expect(translate("%%", {})).toBe("%%");
  });

  it("reads what authors write", () => {
    const read = readManifest({
      ...base,
      type: "module",
      extensionKind: "ui",
      repository: { type: "git", url: "https://example.com" },
      bugs: "https://example.com/bugs",
      extensionDependencies: ["A.b", "a.B", "Pub.ext", 3, "nonsense"],
      activationEvents: "onStartupFinished",
      capabilities: { untrustedWorkspaces: { supported: "limited", restrictedConfigurations: ["x.y"] } },
    })!;
    expect(read).toMatchObject({
      esm: true,
      extensionKind: ["ui"],
      repository: "https://example.com",
      bugs: "https://example.com/bugs",
      extensionDependencies: ["a.b"],
      activationEvents: [],
      untrustedWorkspaces: { supported: "limited", restrictedConfigurations: ["x.y"] },
      contributes: {},
    });
  });

  it("needs to know which extension it is", () => {
    for (const bad of [undefined, 3, [], {}, { ...base, publisher: undefined }, { ...base, name: "../x" }, { ...base, version: 1 }]) expect(readManifest(bad)).toBeUndefined();
    expect(isExtensionId("ms-python.python")).toBe(true);
    expect(isExtensionId("python")).toBe(false);
  });
});

describe("extensions that cannot run here", () => {
  const manifest = (more: object) => readManifest({ publisher: "p", name: "e", version: "1.0.0", engines: { vscode: `^${API_VERSION}` }, ...more })!;

  it("says why", () => {
    expect(problemWith("p.e", manifest({ main: "a" }))).toBeUndefined();
    expect(problemWith("p.e", manifest({}))).toBeUndefined();
    expect(problemWith("p.e", manifest({ main: "a", browser: "b" }))).toBeUndefined();
    expect(problemWith("p.e", manifest({ browser: "b" }))).toContain("browser only");
    expect(problemWith("MS-Python.vscode-pylance", manifest({ main: "a" }))).toContain("basedpyright");
    expect(knownProblem("golang.go")).toBeUndefined();
  });

  it("lists each once, with a reason", () => {
    expect(new Set(INCOMPATIBLE.map((e) => e.id)).size).toBe(INCOMPATIBLE.length);
    for (const { id } of INCOMPATIBLE) {
      expect(isExtensionId(id)).toBe(true);
      expect(knownProblem(id)).not.toContain("undefined");
    }
  });

  it("are all in the documentation (EXT-12)", () => {
    // `npm run compat -- --docs` writes them there.
    expect(INCOMPATIBLE.filter(({ id }) => !page.includes(`\`${id}\``))).toEqual([]);
  });
});
