import { describe, expect, it } from "vitest";
import { findIcon, iconCharacter, readFileIconTheme, type IconRequest } from "./fileIconTheme";

const inside = (path: string) => (path.startsWith("/ext/") ? path : undefined);
const read = (json: object) => readFileIconTheme({ id: "t", label: "T" }, JSON.stringify(json), "/ext/icons/theme.json", inside);

const names = ["_file", "_ts", "_dts", "_pkg", "_src_index", "_py", "_folder", "_open", "_src", "_src_open", "_root", "_light_ts", "_hc_ts"];
const theme = read({
  iconDefinitions: Object.fromEntries(names.map((name) => [name, { iconPath: `./i/${name}.svg` }])),
  file: "_file",
  folder: "_folder",
  folderExpanded: "_open",
  rootFolder: "_root",
  fileNames: { "Package.json": "_pkg", "src/index.ts": "_src_index" },
  fileExtensions: { ts: "_ts", "d.ts": "_dts" },
  languageIds: { python: "_py" },
  folderNames: { src: "_src" },
  folderNamesExpanded: { src: "_src_open" },
  light: { fileExtensions: { ts: "_light_ts" } },
  highContrast: { fileExtensions: { ts: "_hc_ts" } },
});
const icon = (request: Partial<IconRequest> & { path: string }, variant: "dark" | "light" | "hcDark" | "hcLight" = "dark") => {
  const { icon: found, general } = findIcon(theme, { kind: "file", language: () => undefined, ...request }, variant);
  return `${found?.image?.replace(/.*\/|\.svg/g, "")}${general ? "*" : ""}`;
};

describe("file icon themes (EXT-11)", () => {
  it("go by the name, then the longest extension, then the language", () => {
    expect(icon({ path: "/w/package.JSON" })).toBe("_pkg");
    expect(icon({ path: "/w/lib.d.ts" })).toBe("_dts");
    expect(icon({ path: "/w/a.b.ts" })).toBe("_ts");
    expect(icon({ path: "/w/src/index.ts" })).toBe("_src_index");
    expect(icon({ path: "/w/lib/index.ts" })).toBe("_ts");
    expect(icon({ path: "/w/tool", language: () => "python" })).toBe("_py");
    expect(icon({ path: "/w/tool" })).toBe("_file*");
    expect(icon({ path: "C:\\w\\src\\index.ts" })).toBe("_src_index");
  });

  it("have icons for folders, open ones and those at the top", () => {
    expect(icon({ path: "/w/lib", kind: "folder" })).toBe("_folder*");
    expect(icon({ path: "/w/lib", kind: "folder", expanded: true })).toBe("_open*");
    expect(icon({ path: "/w/src", kind: "folder" })).toBe("_src");
    expect(icon({ path: "/w/src", kind: "folder", expanded: true })).toBe("_src_open");
    expect(icon({ path: "/w/src", kind: "rootFolder", expanded: true })).toBe("_root");
  });

  it("can differ by appearance", () => {
    expect((["dark", "light", "hcDark", "hcLight"] as const).map((variant) => icon({ path: "a.ts" }, variant))).toEqual(["_ts", "_light_ts", "_hc_ts", "_hc_ts"]);
    expect(icon({ path: "a.d.ts" }, "light")).toBe("_dts");
  });

  it("use only files of their extension", () => {
    const found = read({ iconDefinitions: { a: { iconPath: "../../../etc/x.svg" }, b: { fontCharacter: "\\E001", fontColor: "#fff" } }, fonts: [{ id: "f", src: [{ path: "./f.woff" }], size: "150%" }, { id: "g", src: [{ path: "/../../x.woff" }] }] });
    expect(found.icons.get("a")?.image).toBeUndefined();
    expect(found.icons.get("b")).toMatchObject({ character: "\ue001", color: "#fff" });
    expect(found.fonts).toEqual([{ id: "f", path: "/ext/icons/f.woff", size: "150%" }]);
    expect(() => read([] as unknown as object)).toThrow("not a file icon theme");
  });

  it("let languages' own icons in, unless all files look alike or they say no", () => {
    expect(theme.usesLanguageIcons).toBe(true);
    expect(read({ file: "a", iconDefinitions: {} }).usesLanguageIcons).toBe(false);
    expect(read({ file: "a", languageIds: { x: "b" }, showLanguageModeIcons: false }).usesLanguageIcons).toBe(false);
  });

  it("say whether they have icons for files and for folders, as VS Code tells", () => {
    expect([theme.hasFileIcons, theme.hasFolderIcons]).toEqual([true, true]);
    const seti = read({ iconDefinitions: {}, file: "_default", fileExtensions: { ts: "_ts" } });
    expect([seti.hasFileIcons, seti.hasFolderIcons]).toEqual([true, false]);
    const folders = read({ iconDefinitions: {}, light: { folderNames: { src: "_src" } } });
    expect([folders.hasFileIcons, folders.hasFolderIcons]).toEqual([false, true]);
  });

  it("read characters as they are written", () => {
    expect([iconCharacter("\\E001"), iconCharacter("\\1F600"), iconCharacter("H"), iconCharacter("\\FFFFFF")]).toEqual(["\ue001", "\u{1f600}", "H", "\\FFFFFF"]);
  });
});
