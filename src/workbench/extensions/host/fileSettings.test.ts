// Launches and tasks as settings, in a workspace file and its folders. How
// that works with one folder is in documents.node.test.ts.

import { beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ files: new Map<string, string>(), reloaded: 0, changed: undefined as ((changes: { path: string }[]) => void) | undefined }));
vi.mock("../../../platform/ipc", () => ({ readTextFile: async (path: string) => world.files.get(path) ?? Promise.reject(new Error("not there")) }));
vi.mock("../../../editor-core/workspaceEdit", () => ({ writeFileThroughEditor: async (path: string, text: string) => void world.files.set(path, text) }));
vi.mock("../../config/configuration", () => ({ configuration: { reload: async () => void world.reloaded++ } }));
vi.mock("../../tasks/taskService", () => ({ formattingOf: () => ({ insertSpaces: true, tabSize: 2 }) }));
vi.mock("../../workspace", async () => {
  const { signal } = await import("@preact/signals");
  return { onDidFilesChange: (listener: never) => (world.changed = listener), workbenchState: () => "workspace", workspaceData: signal({}), workspaceFile: () => "/w/my.code-workspace", workspaceFolders: signal([{ path: "/w/a" }, { path: "/w/b" }]) };
});

import { emptySettings } from "../../../base/settingsModel";
import { workspaceData } from "../../workspace";
import { isInFile, loadFileSettings, updateInFile, withFiles } from "./fileSettings";

const layers = { defaults: emptySettings(), user: emptySettings(), workspace: emptySettings(), folders: ["/w/a", "/w/b"].map((folder) => ({ folder, contents: emptySettings() })) };
const launches = (names: string[]) => ({ configurations: names.map((name) => ({ name })) });

beforeEach(async () => {
  world.files = new Map([["/w/my.code-workspace", `{\n  // The folders\n  "folders": [],\n  "launch": { "configurations": [{ "name": "all" }] }\n}`], ["/w/a/.vscode/launch.json", JSON.stringify(launches(["a"]))]]);
  workspaceData.value = { folders: [], launch: launches(["all"]) };
  await loadFileSettings();
});

it("are layers as all settings are, and only those that changed are others", async () => {
  const before = withFiles(layers);
  expect(before.defaults.values).toEqual({ launch: { configurations: [], compounds: [] } });
  expect(before.workspace.values).toEqual({ launch: launches(["all"]) });
  expect(before.folders.map(({ contents }) => contents.values)).toEqual([{ launch: launches(["a"]) }, {}]);
  expect(withFiles(layers)).toEqual(before);
  expect([withFiles(layers).workspace === before.workspace, withFiles(layers).folders === before.folders, before.folders[1]!.contents === layers.folders[1]!.contents]).toEqual([true, true, true]);

  world.files.set("/w/b/.vscode/tasks.json", `{ "tasks": [{ "label": "t" }], }`);
  world.changed!([{ path: "/w/b/.vscode" }]);
  await vi.waitFor(() => expect(withFiles(layers).folders[1]!.contents.values).toEqual({ tasks: { tasks: [{ label: "t" }] } }));
  expect(withFiles(layers).folders[0]!.contents).toBe(before.folders[0]!.contents);
  // What is no JSON says nothing.
  world.files.set("/w/b/.vscode/tasks.json", "[");
  world.changed!([{ path: "/w/b/.vscode/tasks.json" }]);
  await vi.waitFor(() => expect(withFiles(layers).folders[1]!.contents.values).toEqual({}));
});

it("are written where they are, one after the other", async () => {
  expect([isInFile("launch", "workspace"), isInFile("tasks.tasks", "folder"), isInFile("launch", "user"), isInFile("launches", "workspace")]).toEqual([true, true, false, false]);
  await Promise.all([updateInFile("launch.configurations", [{ name: "new" }], "workspace", undefined), updateInFile("launch.version", "0.2.0", "workspace", undefined), updateInFile("tasks", { tasks: [] }, "folder", "/w/b")]);
  expect(world.files.get("/w/my.code-workspace")).toContain("// The folders");
  expect(withFiles(layers).workspace.values).toEqual({ launch: { configurations: [{ name: "new" }], version: "0.2.0" } });
  expect(world.reloaded).toBe(2);
  expect(JSON.parse(world.files.get("/w/b/.vscode/tasks.json")!)).toEqual({ tasks: [] });
  expect(withFiles(layers).folders[1]!.contents.values).toEqual({ tasks: { tasks: [] } });
});
