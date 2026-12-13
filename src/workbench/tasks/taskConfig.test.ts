import { describe, expect, it } from "vitest";
import { defaultTask, parseTaskFile, refersTo, shellArgs, shellCommandLine, type ParseContext } from "./taskConfig";

const folder = { path: "/w/app", name: "app" };
const ctx = (os: ParseContext["os"] = "osx"): ParseContext => ({ os, folder, inWorkspaceFile: false });

describe("tasks.json", () => {
  it("reads shell and process tasks with their defaults", () => {
    const file = parseTaskFile(
      {
        version: "2.0.0",
        tasks: [
          { label: "build", type: "shell", command: "make", args: ["-j", "4"], group: { kind: "build", isDefault: true }, problemMatcher: "$tsc" },
          { label: "serve", type: "process", command: "node", args: ["server.js"], options: { cwd: "${workspaceFolder}/web", env: { PORT: "3000" } }, isBackground: true },
        ],
      },
      ctx(),
    );
    expect(file.issues).toEqual([]);
    const [build, serve] = file.tasks;
    expect(build).toMatchObject({ label: "build", runtime: "shell", command: "make", args: ["-j", "4"], group: { kind: "build", isDefault: true }, options: { cwd: "${workspaceFolder}" }, folder });
    expect(build!.problemMatchers[0]!.owner).toBe("typescript");
    expect(build!.presentation).toMatchObject({ reveal: "always", panel: "shared", echo: true });
    expect(serve).toMatchObject({ runtime: "process", isBackground: true, options: { cwd: "${workspaceFolder}/web", env: { PORT: "3000" } } });
  });

  it("applies the OS section and the top-level defaults as VS Code does", () => {
    const json = {
      version: "2.0.0",
      options: { env: { A: "global" }, cwd: "/top" },
      presentation: { reveal: "silent", clear: true },
      osx: { options: { env: { B: "mac" } } },
      tasks: [
        { label: "t", type: "shell", command: "ls", args: ["-l"], osx: { command: "gls", args: ["--color"] }, windows: { command: "dir" }, presentation: { panel: "dedicated" } },
        { label: "u", type: "shell", command: "pwd", options: { env: { C: "own" } } },
      ],
    };
    const mac = parseTaskFile(json, ctx("osx"));
    // The OS's args replace the general ones.
    expect(mac.tasks[0]).toMatchObject({ command: "gls", args: ["--color"], options: { cwd: "/top", env: { A: "global", B: "mac" } } });
    expect(mac.tasks[0]!.presentation).toMatchObject({ reveal: "silent", clear: true, panel: "dedicated" });
    // A task's own env is not merged with the top-level one (VS Code fills, not merges).
    expect(mac.tasks[1]!.options.env).toEqual({ C: "own" });
    const win = parseTaskFile(json, ctx("windows"));
    expect(win.tasks[0]).toMatchObject({ command: "dir", args: ["-l"], options: { env: { A: "global" } } });
  });

  it("npm and typescript tasks, dependsOn, inputs and unsupported types", () => {
    const file = parseTaskFile(
      {
        version: "2.0.0",
        tasks: [
          { type: "npm", script: "compile", path: "packages/core/", group: "build" },
          { type: "typescript", tsconfig: "tsconfig.json", option: "watch", problemMatcher: ["$tsc-watch"] },
          { label: "all", dependsOn: ["npm: compile - packages/core", { type: "typescript", tsconfig: "tsconfig.json", option: "watch" }], dependsOrder: "sequence" },
          { label: "go", type: "go", command: "build" },
          { label: "nothing", type: "shell" },
        ],
        inputs: [
          { id: "name", type: "promptString", description: "Name?", default: "x" },
          { id: "env", type: "pickString", options: ["dev", { label: "Production", value: "prod" }] },
          { id: "bad", type: "other" },
        ],
      },
      ctx(),
    );
    const [npm, tsc, all, go] = file.tasks;
    expect(npm!.label).toBe("npm: compile - packages/core");
    expect(tsc).toMatchObject({ label: "tsc: watch - tsconfig.json", isBackground: true });
    expect(tsc!.problemMatchers[0]!.watching).toBeDefined();
    expect(all!.dependsOrder).toBe("sequence");
    expect(all!.dependsOn.map((d) => [npm, tsc].findIndex((t) => refersTo(d, t!)))).toEqual([0, 1]);
    expect(go).toMatchObject({ needsProvider: true, identity: { type: "go" } });
    expect(file.tasks.map((t) => t.label)).not.toContain("nothing");
    expect(file.issues.some((i) => i.includes("'nothing' neither specifies a command nor a dependsOn"))).toBe(true);
    expect(file.inputs.map((i) => i.id)).toEqual(["name", "env"]);
  });

  it("finds the default build task, glob defaults first", () => {
    const { tasks } = parseTaskFile(
      {
        tasks: [
          { label: "a", type: "shell", command: "a", group: { kind: "build", isDefault: true } },
          { label: "ts", type: "shell", command: "b", group: { kind: "build", isDefault: "**/*.ts" } },
          { label: "t", type: "shell", command: "t", group: "test" },
        ],
      },
      ctx(),
    );
    expect(defaultTask(tasks, "build", (g) => g === "**/*.ts")?.label).toBe("ts");
    expect(defaultTask(tasks, "build", () => false)?.label).toBe("a");
    expect(defaultTask(tasks, "test", () => false)).toBeUndefined();
  });
});

describe("shell command lines", () => {
  it("quotes as VS Code does for each shell", () => {
    expect(shellCommandLine("npm run build && echo done", [], "/bin/zsh")).toBe("npm run build && echo done");
    expect(shellCommandLine("echo", ["hello world", "'kept'", "plain"], "/bin/zsh")).toBe("echo 'hello world' 'kept' plain");
    expect(shellCommandLine("echo", [{ value: "a b", quoting: "escape" }, { value: "$HOME", quoting: "weak" }], "/bin/bash")).toBe('echo a\\ b "$HOME"');
    expect(shellCommandLine("/Applications/My App/run", ["x"], "/bin/zsh")).toBe("'/Applications/My App/run' x");
    expect(shellCommandLine("Write-Host", ["a b"], "pwsh")).toBe("Write-Host 'a b'");
  });

  it("adds the run-a-command argument for the shell", () => {
    expect(shellArgs("/bin/zsh", ["-l"])).toEqual(["-l", "-c"]);
    expect(shellArgs("/bin/bash", ["-c"])).toEqual(["-c"]);
    expect(shellArgs("C:\\Windows\\System32\\cmd.exe", [])).toEqual(["/d", "/c"]);
    expect(shellArgs("pwsh.exe", ["-NoLogo"])).toEqual(["-NoLogo", "-Command"]);
  });
});
