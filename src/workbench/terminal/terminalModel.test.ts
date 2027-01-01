import { describe, expect, it } from "vitest";
import {
  ansiTheme,
  commandsToSkipShell,
  DEFAULT_PROFILES,
  evenSizes,
  findPathCandidates,
  formatTitle,
  platformKey,
  profileArgs,
  profileCandidates,
  profileList,
  programName,
  resizePanes,
  resolveOutputPath,
  startingFolder,
  webLinksIn,
} from "./terminalModel";

it("finds the pages that a line links to", () => {
  expect(webLinksIn("Local: http://localhost:5173/, docs at (https://example.com/a?b=c).")).toEqual([
    { start: 7, url: "http://localhost:5173/" },
    { start: 40, url: "https://example.com/a?b=c" },
  ]);
  expect(webLinksIn("no link, only http://")).toEqual([]);
});

describe("profiles", () => {
  it("lists a platform's profiles, hiding null entries", () => {
    const names = profileList({ ...DEFAULT_PROFILES.osx, tmux: null, custom: { path: "/opt/bin/nu" }, broken: { args: [] } }).map((p) => p.name);
    expect(names).toEqual(["bash", "zsh", "fish", "pwsh", "custom"]);
    expect(platformKey("macos")).toBe("osx");
    expect(platformKey("windows")).toBe("windows");
  });

  it("finds the programs and arguments of a profile", () => {
    expect(profileCandidates(DEFAULT_PROFILES.windows["Command Prompt"]!)).toHaveLength(2);
    expect(profileCandidates(DEFAULT_PROFILES.windows.PowerShell!)).toEqual(["pwsh.exe", "powershell.exe"]);
    expect(profileArgs({ path: "zsh", args: "-l" })).toEqual(["-l"]);
    expect(profileArgs({ path: "zsh" })).toBeUndefined();
    expect(programName("/bin/zsh")).toBe("zsh");
    expect(programName("C:\\Windows\\System32\\cmd.exe")).toBe("cmd");
  });
});

describe("starting folder", () => {
  it("uses the workspace folder, then home", () => {
    expect(startingFolder("", "/work/app", "/home/me")).toBe("/work/app");
    expect(startingFolder(undefined, undefined, "/home/me")).toBe("/home/me");
  });

  it("resolves terminal.integrated.cwd", () => {
    expect(startingFolder("src/../packages", "/work/app", "/home/me")).toBe("/work/app/packages");
    expect(startingFolder("/tmp", "/work/app", "/home/me")).toBe("/tmp");
    expect(startingFolder("${workspaceFolder}/web", "/work/app", "/home/me")).toBe("/work/app/web");
    expect(startingFolder("~/code", "/work/app", "/home/me")).toBe("/home/me/code");
  });
});

describe("titles", () => {
  it("fills the template and drops empty separators", () => {
    expect(formatTitle("${process}", { process: "zsh" })).toBe("zsh");
    expect(formatTitle("${process}${separator}${cwdFolder}", { process: "node", cwd: "/work/app" })).toBe("node - app");
    expect(formatTitle("${task}${separator}${local}${separator}${cwdFolder}", { cwd: "/work/app" })).toBe("app");
    expect(formatTitle("${workspaceFolderName}", {})).toBe("");
  });
});

describe("commands that skip the shell", () => {
  it("adds to and removes from VS Code's defaults", () => {
    const defaults = commandsToSkipShell(undefined);
    expect(defaults.has("workbench.action.quickOpen")).toBe(true);
    expect(defaults.has("workbench.action.terminal.toggleTerminal")).toBe(true);
    // ⌃R is reverse search in the shell, not Open Recent.
    expect(defaults.has("workbench.action.openRecent")).toBe(false);
    const custom = commandsToSkipShell(["workbench.action.openRecent", "-workbench.action.quickOpen", 3]);
    expect(custom.has("workbench.action.openRecent")).toBe(true);
    expect(custom.has("workbench.action.quickOpen")).toBe(false);
  });
});

describe("colours and panes", () => {
  it("has VS Code's ANSI colours", () => {
    expect(ansiTheme("dark").green).toBe("#0DBC79");
    expect(ansiTheme("light").brightWhite).toBe("#a5a5a5");
  });

  it("resizes neighbouring panes within limits", () => {
    expect(evenSizes(4)).toEqual([0.25, 0.25, 0.25, 0.25]);
    const sizes = resizePanes([0.5, 0.5], 0, 0.2, 0.1);
    expect(sizes[0]).toBeCloseTo(0.7);
    expect(sizes[1]).toBeCloseTo(0.3);
    const clamped = resizePanes([0.5, 0.5], 0, 0.9, 0.1);
    expect(clamped[1]).toBeCloseTo(0.1);
    expect(resizePanes([1], 0, 0.2, 0.1)).toEqual([1]);
  });
});

describe("file links in output", () => {
  const paths = (text: string) => findPathCandidates(text).map(({ path, line, column }) => ({ path, line, column }));

  it("finds paths with a line and column", () => {
    expect(paths("error in src/main.ts:12:5 here")).toEqual([{ path: "src/main.ts", line: 12, column: 5 }]);
    expect(paths("src/app.tsx(10,3): error TS2304")).toEqual([{ path: "src/app.tsx", line: 10, column: 3 }]);
    expect(paths("./foo/bar.rs:3")).toEqual([{ path: "./foo/bar.rs", line: 3, column: undefined }]);
    expect(paths("open /Users/me/notes.txt now")).toEqual([{ path: "/Users/me/notes.txt", line: undefined, column: undefined }]);
    const [match] = findPathCandidates("at src/a.ts:1");
    expect([match!.start, match!.end]).toEqual([3, 13]);
  });

  it("leaves URLs and version numbers alone", () => {
    expect(paths("see https://example.com/a.html now")).toEqual([]);
    expect(paths("version 1.2.3")).toEqual([]);
  });

  // Each of these once had the page stand still when the mouse was over it.
  it("is done at once with a long word that is no path", () => {
    for (const word of ["1074d7f0c4b2a9e8d7c6b5a4f3e2d1c0b9a8f7e6", "-".repeat(200), "a".repeat(200), "a-b/".repeat(50)]) expect(paths(word)).toEqual([]);
    expect(paths(`${"-".repeat(200)} src/main.ts:12`)).toEqual([{ path: "src/main.ts", line: 12, column: undefined }]);
  });

  it("resolves against the terminal's folder", () => {
    expect(resolveOutputPath("./foo/bar.rs", "/work")).toBe("/work/foo/bar.rs");
    expect(resolveOutputPath("../x.ts", "/work/app")).toBe("/work/x.ts");
    expect(resolveOutputPath("/abs/y.ts", undefined)).toBe("/abs/y.ts");
    expect(resolveOutputPath("rel.ts", undefined)).toBeUndefined();
  });
});
