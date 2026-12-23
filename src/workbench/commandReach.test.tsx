// @vitest-environment happy-dom
// No feature needs a mouse (SRS §4.1): what can be done is a command, which is
// in the Command Palette and can be given a key. This starts the workbench as
// the app does and looks at the commands that are then there.

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { beforeAll, expect, it, vi } from "vitest";
import { commandLabel, followCommandLink, titledCommands } from "./commands";
import { monacoCommands } from "./menus";
import { notificationList } from "./notifications/notifications";
import type { ContextMenuItem } from "./ui/contextMenu";
import defaultKeybindings from "./keybindings/defaultKeybindings.json";

/** The commands that the palette leaves out, and why. */
const HIDDEN: Record<string, readonly (string | RegExp)[]> = {
  "Another name of a command that is there": [
    "workbench.action.showErrorsWarnings",
    "workbench.panel.markers.view.focus",
    "saveAll",
    "workbench.debug.action.focusRepl",
    "notebook.interruptExecution",
    "reopenActiveEditorWith",
    "revealInExplorer",
    /^editor\.action\.(quickCommand|quickOutline|gotoLine)$/,
    /^testing\.(run|debug|coverage)Action$/,
    /^workbench\.action\.chat\.(open|newChat)$/,
    /^workbench\.action\.compareEditor\.(next|previous)Change$/,
    "workbench.panel.chat.view.copilot.focus",
    "workbench.extensions.command.installFromVSIX",
    "workbench.action.createTerminalEditorSameGroup",
    // `.focus` and `.toggleVisibility` of the same view.
    /\.(open|removeView)$/,
  ],
  "For a key while a list is open, which the palette would close": [
    /^workbench\.action\.(closeQuickOpen|acceptSelectedQuickOpenItem|quickOpenSelectNext|quickOpenSelectPrevious|quickPickManyToggle|quickOpenView)$/,
  ],
  "Does nothing without an argument, which only a key binding, an extension or a link gives": [
    /^vscode\./,
    /^_/,
    /^workbench\.action\.openEditorAtIndex\d?$/,
    "workbench.action.output.show",
    "workbench.action.terminal.sendSequence",
    "workbench.extensions.search",
    "workbench.extensions.action.showExtensionsWithIds",
    "workbench.action.openIssueReporter",
    "workbench.action.openLargeOutput",
    "cellOutput.enableScrolling",
    "debug.startFromConfig",
    "twominal.harness.scroll",
  ],
  "What Format Document does where nothing can format": ["editor.action.formatDocument.none"],
};

const paths = { userDir: "/user", homeDir: "/home", dataDir: "/data", logDir: "/logs" };
const context = { productName: "Twominal Code", version: "1.0.0", os: "macos", label: "main", target: null, paths, workspaceId: null, filesToOpen: [], safeMode: true };
const READY = "every command is registered";
vi.mock("./keybindings/dispatcher", async (original) => ({
  ...(await original<object>()),
  startKeyboardDispatcher: () => {
    throw new Error(READY);
  },
}));

beforeAll(async () => {
  mockWindows("main");
  mockIPC((command) => (command === "window_context" ? context : undefined), { shouldMockEvents: true });
  const { start } = await import("../main");
  await expect(start()).rejects.toThrow(READY);
}, 60_000);

it("has the command of every default key", () => {
  const missing = defaultKeybindings.map(({ command }) => command).filter((id) => !CommandsRegistry.getCommand(id));
  expect([...new Set(missing)]).toEqual([]);
});

it("has the command of every item of the Manage menu", async () => {
  const { manageMenu } = await import("./layout/ActivityBar");
  const commands = (items: readonly ContextMenuItem[]): string[] => items.flatMap((item) => (typeof item !== "object" || "group" in item ? [] : item.items ? commands(item.items) : item.command ? [item.command] : []));
  const all = commands(manageMenu());
  expect(all).toContain("workbench.action.showCommands");
  expect(all.filter((id) => !CommandsRegistry.getCommand(id))).toEqual([]);
});

it("has the command of everything in the title bar", async () => {
  const { chatMenu, layoutMenu, titleBarMenu } = await import("./layout/TitleBar");
  const all = [...chatMenu(), ...layoutMenu(), ...titleBarMenu()].flatMap((item) => (typeof item === "object" && "command" in item && item.command ? [item.command] : []));
  expect(all).toContain("workbench.action.togglePanel");
  const buttons = ["workbench.action.navigateBack", "workbench.action.navigateForward", "workbench.action.quickOpen", "workbench.action.chat.toggle"];
  expect([...all, ...buttons].filter((id) => !CommandsRegistry.getCommand(id))).toEqual([]);
});

it("has every command in the palette, or a reason why not", () => {
  const known = Object.values(HIDDEN).flat();
  const matches = (id: string) => (one: string | RegExp) => (typeof one === "string" ? one === id : one.test(id));
  const hidden = titledCommands().filter(({ f1 }) => f1 === false);
  expect(hidden.filter(({ id }) => !known.some(matches(id))).map(({ id }) => id)).toEqual([]);
  // And no reason for what is not there any more.
  expect(known.filter((one) => !hidden.some(({ id }) => matches(id)(one)))).toEqual([]);
});

it("leaves what answers for the user to the user (SEC-1)", () => {
  expect(titledCommands().flatMap(({ id, userOnly }) => (userOnly ? [id] : [])).sort()).toEqual([
    "twominal.agents.allowForTurn",
    "twominal.agents.allowOnce",
    "twominal.agents.setMode",
    "workbench.action.acceptSelectedQuickOpenItem",
  ]);
});

it("runs none of that for a task, a debug configuration or a link (SEC-1)", async () => {
  mockIPC((command) => (command === "env_login" ? {} : undefined), { shouldMockEvents: true });
  const { launchVariableContext } = await import("./tasks/taskService");
  const { command, input } = await launchVariableContext(undefined, [{ id: "sly", type: "command", command: "twominal.agents.setMode", args: "bypass" }]);
  await expect(command!("twominal.agents.allowOnce", undefined)).rejects.toThrow("Only you can run the command");
  await expect(input!("sly")).rejects.toThrow("Only you can run the command");
  followCommandLink({ id: "twominal.agents.allowForTurn", args: [] });
  await vi.waitFor(() => expect(notificationList.value.map(({ message }) => message)).toContainEqual(expect.stringContaining("Only you can run the command 'twominal.agents.allowForTurn'")));
});

it("calls no two of them the same", () => {
  const labels = new Map<string, string[]>();
  const add = (id: string, label: string) => labels.set(label, [...(labels.get(label) ?? []), id]);
  for (const command of titledCommands()) if (command.f1 !== false) add(command.id, commandLabel(command));
  for (const { id, label } of monacoCommands()) add(id, label);
  expect([...labels].filter(([, ids]) => ids.length > 1)).toEqual([]);
});
