// Tasks (SRS WB-12): VS Code's task commands, settings and the status bar
// item for running tasks.

import { effect } from "@preact/signals";
import { registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { createContextKey } from "../context";
import { editors } from "../editor/editors";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { workspaceFile } from "../workspace";
import { NOTIFY_SETTING } from "./taskNotice";
import {
  busyTasks,
  configureDefault,
  configureTasks,
  rerunLastTask,
  restartCommand,
  runAutomaticTasks,
  runGroup,
  runningTasks,
  runTaskCommand,
  showRunningTasks,
  showTaskLog,
  terminateCommand,
} from "./taskService";

const CATEGORY = "Tasks";
const SECTION = "Features › Tasks";

function registerTaskSettings(): void {
  registerSettings([
    {
      key: "task.saveBeforeRun",
      type: "string",
      default: "always",
      enum: ["always", "never", "prompt"],
      enumDescriptions: ["Always saves all editors before running.", "Never saves editors before running.", "Prompts whether to save editors before running."],
      description: "Save all dirty editors before running a task.",
      category: SECTION,
    },
    {
      key: NOTIFY_SETTING,
      type: "integer",
      default: 60000,
      minimum: -1,
      description: "Controls the minimum task runtime in milliseconds before showing an OS notification when the task finishes while the window is not in focus. Set to -1 to disable notifications. Set to 0 to always show notifications.",
      category: SECTION,
    },
    {
      key: "task.quickOpen.history",
      type: "number",
      default: 30,
      minimum: 0,
      description: "Controls the number of recent items tracked in task quick open dialog.",
      category: SECTION,
    },
    {
      key: "task.allowAutomaticTasks",
      type: "string",
      default: "on",
      enum: ["on", "off"],
      enumDescriptions: ["Ask once per workspace, then run tasks marked to run when the folder opens as answered.", "Never run automatic tasks."],
      description: "Enable automatic tasks (`runOptions.runOn: folderOpen`). Twominal Code asks once per workspace before running them.",
      scope: "application",
      category: SECTION,
    },
    {
      key: "npm.packageManager",
      type: "string",
      default: "auto",
      enum: ["auto", "npm", "yarn", "pnpm", "bun"],
      description: "The package manager used to run npm tasks; `auto` follows the lock file.",
      scope: "resource",
      category: SECTION,
    },
  ]);
}

export function startTasks(): void {
  registerTaskSettings();
  const cmd = (id: string, title: string, run: (...args: unknown[]) => unknown, precondition?: string) => registerCommand({ id, title, category: CATEGORY, run, precondition });
  cmd("workbench.action.tasks.runTask", "Run Task", (arg) => runTaskCommand(arg));
  cmd("workbench.action.tasks.build", "Run Build Task", () => runGroup("build"));
  cmd("workbench.action.tasks.test", "Run Test Task", () => runGroup("test"));
  cmd("workbench.action.tasks.terminate", "Terminate Task", (arg) => terminateCommand(arg));
  cmd("workbench.action.tasks.restartTask", "Restart Running Task", () => restartCommand());
  cmd("workbench.action.tasks.reRunTask", "Rerun Last Task", () => rerunLastTask());
  cmd("workbench.action.tasks.showTasks", "Show Running Tasks", () => showRunningTasks());
  cmd("workbench.action.tasks.showLog", "Show Task Log", () => showTaskLog());
  cmd("workbench.action.tasks.configureTaskRunner", "Configure Task", () => configureTasks());
  cmd("workbench.action.tasks.configureDefaultBuildTask", "Configure Default Build Task", () => configureDefault("build"));
  cmd("workbench.action.tasks.configureDefaultTestTask", "Configure Default Test Task", () => configureDefault("test"));
  cmd(
    "workbench.action.tasks.openWorkspaceFileTasks",
    "Open Workspace Tasks",
    async () => {
      const file = workspaceFile();
      if (file) await editors.openFile(file, { preview: false });
    },
    "workbenchState == 'workspace'",
  );
  // VS Code's ⌘⇧B binding tests this key.
  createContextKey("taskCommandsRegistered", true);

  effect(() => {
    const running = runningTasks.value;
    const busy = busyTasks.value;
    if (running.length === 0) {
      removeStatusbarItem("status.tasks");
      return;
    }
    const icon = busy.length ? "$(sync~spin)" : "$(tools)";
    const text = running.length === 1 ? `${icon} ${running[0]!.task.label}` : `${icon} ${running.length} tasks`;
    setStatusbarItem({
      id: "status.tasks",
      text,
      tooltip: running.map((r) => `${r.task.label}${r.task.isBackground && !r.busy.value ? " (watching)" : ""}`).join("\n"),
      command: "workbench.action.tasks.showTasks",
      alignment: "left",
      priority: 40,
    });
  });
}

/** After the session is back: tasks that run when the folder opens. */
export function startAutomaticTasks(): void {
  void runAutomaticTasks();
}
