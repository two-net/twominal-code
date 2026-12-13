import { describe, expect, it } from "vitest";
import { resolveString, resolveVariables, VariableCancelled, VariableError, type VariableContext } from "./variables";

const context = (more: Partial<VariableContext> = {}): VariableContext => ({
  folder: { path: "/w/app", name: "app" },
  folders: [
    { path: "/w/app", name: "app" },
    { path: "/w/lib", name: "library" },
  ],
  file: "/w/app/src/main.test.ts",
  lineNumber: 12,
  columnNumber: 4,
  selectedText: "hello",
  env: { HOME: "/Users/me", EMPTY: "" },
  userHome: "/Users/me",
  config: (key) => ({ "editor.tabSize": 2, "files.exclude": {}, "my.flag": false })[key],
  ...more,
});

describe("variables", () => {
  it("resolves folders and the active file", () => {
    const c = context();
    const r = (s: string) => resolveString(s, c);
    expect(r("${workspaceFolder}/out")).toBe("/w/app/out");
    expect(r("${workspaceFolder:library}")).toBe("/w/lib");
    expect(r("${workspaceFolderBasename}")).toBe("app");
    expect(r("${file}")).toBe("/w/app/src/main.test.ts");
    expect(r("${relativeFile}")).toBe("src/main.test.ts");
    expect(r("${relativeFileDirname}")).toBe("src");
    expect(r("${fileBasename} ${fileBasenameNoExtension} ${fileExtname}")).toBe("main.test.ts main.test .ts");
    expect(r("${fileDirname} ${fileDirnameBasename}")).toBe("/w/app/src src");
    expect(r("${fileWorkspaceFolder} ${fileWorkspaceFolderBasename}")).toBe("/w/app app");
    expect(r("${lineNumber}:${columnNumber} ${selectedText}")).toBe("12:4 hello");
    expect(r("${cwd}")).toBe("/w/app");
    expect(r("${userHome}${/}x${pathSeparator}y")).toBe("/Users/me/x/y");
    expect(r("${env:HOME} [${env:NOPE}] [${env:EMPTY}]")).toBe("/Users/me [] []");
    expect(r("${config:editor.tabSize} ${config:my.flag}")).toBe("2 false");
    expect(r("${unknownThing} $HOME")).toBe("${unknownThing} $HOME");
  });

  it("reports what it cannot resolve, as VS Code does", () => {
    const noEditor = context({ file: undefined });
    expect(() => resolveString("${file}", noEditor)).toThrow(new VariableError("Variable file can not be resolved. Please open an editor."));
    expect(() => resolveString("${config:files.exclude}", context())).toThrow("is a structured value");
    expect(() => resolveString("${config:no.such}", context())).toThrow("setting 'no.such' not found");
    expect(() => resolveString("${workspaceFolder:nope}", context())).toThrow("No such folder 'nope'");
    // A task in the workspace file (no folder of its own) in a multi-root window.
    expect(() => resolveString("${workspaceFolder}", context({ folder: undefined }))).toThrow("Scope this variable using ':'");
    expect(() => resolveString("${workspaceFolder}", context({ folder: undefined, folders: [] }))).toThrow("Please open a folder.");
    expect(() => resolveString("${selectedText}", context({ selectedText: "" }))).toThrow("Make sure to have some text selected");
  });

  it("asks each input once, in order, and stops when one is cancelled", async () => {
    const asked: string[] = [];
    const c = context({
      input: async (id) => {
        asked.push(id);
        return id === "stop" ? undefined : `<${id}>`;
      },
    });
    const value = await resolveVariables({ command: "echo ${input:a}", args: ["${input:b}", "${input:a}"], env: { X: "${workspaceFolder}" }, n: 3 }, c);
    expect(value).toEqual({ command: "echo <a>", args: ["<b>", "<a>"], env: { X: "/w/app" }, n: 3 });
    expect(asked).toEqual(["a", "b"]);
    await expect(resolveVariables("${input:stop} ${input:a}", c)).rejects.toBeInstanceOf(VariableCancelled);
  });

  it("runs commands for ${command:id}, and says when one needs an extension", async () => {
    const c = context({
      command: async (id) => {
        if (id === "pick.port") return 8080;
        throw new Error("no such command");
      },
    });
    expect(await resolveVariables("--port=${command:pick.port}", c)).toBe("--port=8080");
    await expect(resolveVariables("${command:cpptools.activeConfigName}", c)).rejects.toThrow("Variable command:cpptools.activeConfigName can not be resolved");
  });
});
