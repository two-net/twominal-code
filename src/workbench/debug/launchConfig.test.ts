import { describe, expect, it } from "vitest";
import { configProblem, forPlatform, parseLaunchFile, taskName, visibleAndSorted, type LaunchConfig } from "./launchConfig";

const source = { folder: { path: "/w/app", name: "app" }, inWorkspaceFile: false };

describe("launch.json (WB-12)", () => {
  it("reads configurations, compounds and inputs", () => {
    const file = parseLaunchFile(
      {
        version: "0.2.0",
        configurations: [
          { type: "lldb-dap", request: "launch", name: "Debug", program: "${workspaceFolder}/a.out", osx: { program: "${workspaceFolder}/mac.out", presentation: { order: 1 } }, presentation: { group: "a" } },
          { type: "debugpy", request: "attach" },
        ],
        compounds: [{ name: "Both", configurations: ["Debug", { name: "Server", folder: "api" }, 3], stopAll: true }],
        inputs: [{ id: "port", type: "promptString" }],
      },
      "osx",
      source,
    );
    expect(file.configurations).toHaveLength(1);
    expect(file.configurations[0]).toEqual({
      ...source,
      config: { type: "lldb-dap", request: "launch", name: "Debug", program: "${workspaceFolder}/mac.out", presentation: { group: "a", order: 1 } },
    });
    expect(file.issues).toEqual(["A launch configuration has no 'name' and is left out."]);
    expect(file.compounds[0]!.compound).toEqual({ name: "Both", configurations: ["Debug", { name: "Server", folder: "api" }], preLaunchTask: undefined, stopAll: true, presentation: undefined });
    expect(file.inputs.map((i) => i.id)).toEqual(["port"]);
  });

  it("uses the OS section only on that OS", () => {
    const config = { name: "x", program: "a", windows: { program: "a.exe" } };
    expect(forPlatform(config, "windows")).toEqual({ name: "x", program: "a.exe" });
    expect(forPlatform(config, "linux")).toEqual({ name: "x", program: "a" });
  });

  it("says what stops a configuration", () => {
    expect(configProblem({ name: "x", request: "launch" } as unknown as LaunchConfig)).toBe("Missing property 'type' for the chosen launch configuration.");
    expect(configProblem({ name: "x", type: "go", request: "run" } as unknown as LaunchConfig)).toBe("Attribute 'request' has an unsupported value 'run' in the chosen debug configuration.");
    expect(configProblem({ name: "x", type: "go", request: "launch" })).toBeUndefined();
  });

  it("orders as presentation says and leaves hidden ones out", () => {
    const items = [
      { name: "plain" },
      { name: "hidden", presentation: { hidden: true } },
      { name: "b2", presentation: { group: "b", order: 2 } },
      { name: "b1", presentation: { group: "b", order: 1 } },
      { name: "a", presentation: { group: "a" } },
      { name: "ordered", presentation: { order: 1 } },
    ];
    expect(visibleAndSorted(items).map((i) => i.name)).toEqual(["a", "b1", "b2", "ordered", "plain"]);
  });

  it("reads task names in either form", () => {
    expect(taskName("build")).toBe("build");
    expect(taskName({ task: "build", type: "npm" })).toBe("build");
    expect(taskName(undefined)).toBeUndefined();
  });
});
