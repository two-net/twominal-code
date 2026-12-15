import { describe, expect, it } from "vitest";
import { addFolders, folderContaining, isWorkspaceFile, newWorkspaceText, parseWorkspace, removeFolders, rewriteForNewLocation, storedPath } from "./workspaceFile";

const FILE = "/work/team/team.code-workspace";
const TEXT = `{
	// The team's projects
	"folders": [
		{ "path": "app" },
		{ "path": "../lib", "name": "Library" },
		{ "uri": "file:///opt/shared%20code" },
		{ "uri": "vscode-remote://ssh-remote+box/home/x" },
		{ "path": "./app" }
	],
	"settings": {
		// Tabs here
		"editor.tabSize": 2,
	},
	"tasks": { "version": "2.0.0", "tasks": [] }
}`;

describe("workspace files (WB-3)", () => {
  it("knows its extension", () => {
    expect(isWorkspaceFile("/a/x.code-workspace")).toBe(true);
    expect(isWorkspaceFile("/a/x.json")).toBe(false);
  });

  it("parses folders, settings and the rest", () => {
    const parsed = parseWorkspace(TEXT, FILE);
    expect(parsed.folders).toEqual([
      { path: "/work/team/app", name: "app" },
      { path: "/work/lib", name: "Library" },
      { path: "/opt/shared code", name: "shared code" },
    ]);
    expect(parsed.settingsText).toContain("// Tabs here");
    expect(parsed.settingsText.trim().startsWith("{")).toBe(true);
    expect((parsed.data.tasks as { version: string }).version).toBe("2.0.0");
    expect(parsed.errors).toBe(0);
    expect(parseWorkspace("{ not json", FILE).folders).toEqual([]);
  });

  it("stores paths relative to the file, or absolute when untitled", () => {
    expect(storedPath("/work/team/app", FILE, false)).toBe("app");
    expect(storedPath("/work/lib", FILE, false)).toBe("../lib");
    expect(storedPath("/work/team", FILE, false)).toBe(".");
    expect(storedPath("/work/lib", FILE, true)).toBe("/work/lib");
  });

  it("writes a new workspace", () => {
    const text = newWorkspaceText(["/work/a", "/work/b"], "/data/Workspaces/1/workspace.code-workspace", true);
    expect(parseWorkspace(text, "/data/Workspaces/1/workspace.code-workspace").folders.map((f) => f.path)).toEqual(["/work/a", "/work/b"]);
    expect(text).toContain('"settings": {}');
  });

  it("adds and removes folders, keeping comments", () => {
    const added = addFolders(TEXT, FILE, ["/work/new", "/work/lib"], false);
    expect(added).toContain("// The team's projects");
    expect(added).toContain('"path": "../new"');
    expect(parseWorkspace(added, FILE).folders.map((f) => f.path)).toEqual(["/work/team/app", "/work/lib", "/opt/shared code", "/work/new"]);
    const first = addFolders(TEXT, FILE, ["/x"], true, 0);
    expect(parseWorkspace(first, FILE).folders[0]?.path).toBe("/x");
    const removed = removeFolders(added, FILE, ["/work/team/app", "/opt/shared code"]);
    expect(removed).toContain("// Tabs here");
    expect(parseWorkspace(removed, FILE).folders.map((f) => f.path)).toEqual(["/work/lib", "/work/new"]);
    // Both "app" and "./app" pointed at the same folder: both go.
    expect(removed).not.toContain('"app"');
    expect(parseWorkspace(addFolders("", FILE, ["/work/team/x"], false), FILE).folders.map((f) => f.path)).toEqual(["/work/team/x"]);
  });

  it("rewrites relative paths for a new location", () => {
    const moved = rewriteForNewLocation(TEXT, FILE, "/elsewhere/ws.code-workspace");
    const folders = parseWorkspace(moved, "/elsewhere/ws.code-workspace").folders;
    expect(folders.map((f) => f.path)).toEqual(["/work/team/app", "/work/lib", "/opt/shared code"]);
    expect(moved).toContain('"path": "../work/team/app"');
    expect(moved).toContain('"name": "Library"');
  });

  it("finds the innermost folder", () => {
    const folders = [{ path: "/work" }, { path: "/work/app" }];
    expect(folderContaining(folders, "/work/app/x.ts")?.path).toBe("/work/app");
    expect(folderContaining(folders, "/work/y.ts")?.path).toBe("/work");
    expect(folderContaining(folders, "/other")).toBeUndefined();
  });
});
