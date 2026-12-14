// The Terminal panel, its commands and settings (SRS WB-8). Command ids,
// settings and defaults are VS Code's, so keybindings and settings carry over.

import { h } from "preact";
import { t } from "../../base/l10n";
import { isMac, isWindows, os } from "../../base/os";
import { registerReadable } from "../accessibility/readable";
import { openAsText } from "../accessibility/readAsText";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { editors, inputPath, type EditorGroup } from "../editor/editors";
import { layout } from "../layout/layout";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { registerPanelView } from "../views/views";
import { TerminalActions, terminalRows, TerminalView } from "./TerminalView";
import { createTerminalEditor, isInEditor, putIntoEditor } from "./terminalEditor";
import type { TerminalInstance } from "./terminalInstance";
import { DEFAULT_PROFILES, platformKey, resizePanes } from "./terminalModel";
import {
  activeGroup,
  activePanelTerminal,
  activeTerminal,
  allTerminals,
  availableProfiles,
  chooseTerminalFolder,
  contributedProfiles,
  createTerminal,
  defaultShellLabel,
  everyTerminal,
  focusedTerminal,
  focusWhenShown,
  groupOf,
  killTerminal,
  putIntoPanel,
  removeTerminal,
  resetWindowTerminals,
  showTerminal,
  splitAsksFolder,
  startTerminalContextKeys,
  startTerminalSettings,
  TERMINAL_VIEW_ID,
  terminalGroups,
} from "./terminalService";

const CATEGORY = t("Terminal");
const SECTION = t("Features › Terminal");

function registerTerminalSettings(): void {
  const profileSchema = (key: "osx" | "linux" | "windows", name: string) => ({
    key: `terminal.integrated.profiles.${key}`,
    type: "object" as const,
    default: DEFAULT_PROFILES[key],
    description: t("The {0} profiles to present when creating a new terminal. Set a profile to null to hide it. Each has a `path` (or a `source` on Windows), optional `args`, `env` and `icon`.", name),
    category: SECTION,
    restricted: true,
  });
  const defaultProfile = (key: string, name: string) => ({
    key: `terminal.integrated.defaultProfile.${key}`,
    type: "string" as const,
    default: null,
    description: t("The default terminal profile on {0}. When unset, the user's login shell is used.", name),
    category: SECTION,
    restricted: true,
  });
  const env = (key: string, name: string) => ({
    key: `terminal.integrated.env.${key}`,
    type: "object" as const,
    default: {},
    description: t("Object with environment variables that will be added to the terminal process on {0}. Set to `null` to delete the environment variable. `${env:NAME}` is replaced with the variable's value.", name),
    category: SECTION,
    restricted: true,
  });
  const automationProfile = (key: string, name: string) => ({
    key: `terminal.integrated.automationProfile.${key}`,
    type: "object" as const,
    default: null,
    description: t("The terminal profile tasks and debugging use on {0}: an object with a `path` and optional `args`. When unset, the default profile is used.", name),
    category: SECTION,
    restricted: true,
  });
  registerSettings([
    automationProfile("osx", "macOS"),
    automationProfile("linux", "Linux"),
    automationProfile("windows", "Windows"),
    profileSchema("osx", "macOS"),
    profileSchema("linux", "Linux"),
    profileSchema("windows", "Windows"),
    defaultProfile("osx", "macOS"),
    defaultProfile("linux", "Linux"),
    defaultProfile("windows", "Windows"),
    env("osx", "macOS"),
    env("linux", "Linux"),
    env("windows", "Windows"),
    {
      key: "terminal.integrated.shellIntegration.enabled",
      type: "boolean",
      default: true,
      description: t("Whether shells tell the terminal, and through it extensions, which commands run and how they end. Works in bash, zsh, fish and PowerShell."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.cwd",
      type: "string",
      default: "",
      description: t("An explicit start path where the terminal will be launched. A relative path is resolved against the workspace folder; `${workspaceFolder}` is replaced."),
      scope: "resource",
      category: SECTION,
    },
    {
      key: "terminal.integrated.splitCwd",
      type: "string",
      enum: ["workspaceRoot", "initial", "inherited"],
      enumDescriptions: [
        t("A new split terminal will use the workspace root as the working directory."),
        t("A new split terminal will use the working directory that the parent terminal started with."),
        t("A new split terminal will use the current working directory of the parent terminal."),
      ],
      default: "inherited",
      description: t("Controls the working directory a split terminal starts with."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.commandsToSkipShell",
      type: "array",
      default: [],
      description: t("A set of command IDs whose keybindings will not be sent to the shell but always be handled by the workbench. Many commands are skipped by default; add an ID to skip it too, or prefix one with `-` to send its keys to the shell."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.sendKeybindingsToShell",
      type: "boolean",
      default: false,
      description: t("Dispatches most keybindings to the terminal instead of the workbench, overriding `terminal.integrated.commandsToSkipShell`."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.allowChords",
      type: "boolean",
      default: true,
      description: t("Whether or not to allow chord keybindings in the terminal. When this is true and a keystroke starts a chord, it bypasses `terminal.integrated.commandsToSkipShell`."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.fontFamily",
      type: "string",
      default: "",
      description: t("Controls the font family of the terminal. Defaults to `editor.fontFamily`'s value."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.fontLigatures.enabled",
      type: "boolean",
      default: true,
      description: t("Controls whether font ligatures are enabled in the terminal. Ligatures will only work if the configured `terminal.integrated.fontFamily` supports them."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.fontLigatures.featureSettings",
      type: "string",
      default: '"calt" on',
      description: t("Controls what font feature settings are used when ligatures are enabled, in the format of the `font-feature-settings` CSS property. To change the features of one font everywhere, use `twominal.font.features`."),
      category: SECTION,
    },
    { key: "terminal.integrated.fontSize", type: "number", default: isMac() ? 12 : 14, minimum: 6, maximum: 100, description: t("Controls the font size in pixels of the terminal."), category: SECTION },
    { key: "terminal.integrated.lineHeight", type: "number", default: 1, minimum: 1, description: t("Controls the line height of the terminal. This number is multiplied by the terminal font size to get the actual line-height in pixels."), category: SECTION },
    { key: "terminal.integrated.letterSpacing", type: "number", default: 0, description: t("Controls the letter spacing of the terminal. This is an integer value which represents the number of additional pixels to add between characters."), category: SECTION },
    {
      key: "terminal.integrated.fontWeight",
      type: "string",
      enum: ["normal", "bold"],
      default: "normal",
      description: t("The font weight to use within the terminal for non-bold text."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.fontWeightBold",
      type: "string",
      enum: ["normal", "bold"],
      default: "bold",
      description: t("The font weight to use within the terminal for bold text."),
      category: SECTION,
    },
    { key: "terminal.integrated.cursorStyle", type: "string", enum: ["block", "line", "underline"], default: "block", description: t("Controls the style of terminal cursor when the terminal is focused."), category: SECTION },
    { key: "terminal.integrated.cursorBlinking", type: "boolean", default: false, description: t("Controls whether the terminal cursor blinks."), category: SECTION },
    { key: "terminal.integrated.cursorWidth", type: "number", default: 1, minimum: 1, description: t("Controls the width of the cursor when `terminal.integrated.cursorStyle` is set to `line`."), category: SECTION },
    { key: "terminal.integrated.scrollback", type: "number", default: 1000, minimum: 0, description: t("Controls the maximum number of lines the terminal keeps in its buffer."), category: SECTION },
    {
      key: "terminal.integrated.minimumContrastRatio",
      type: "number",
      default: 4.5,
      minimum: 1,
      maximum: 21,
      description: t("When set, the foreground color of each cell will change to try meet the contrast ratio specified. 1 does nothing; 4.5 meets WCAG AA; 7 meets WCAG AAA; 21 is white on black or black on white."),
      category: SECTION,
    },
    { key: "terminal.integrated.drawBoldTextInBrightColors", type: "boolean", default: true, description: t('Controls whether bold text in the terminal will always use the "bright" ANSI color variant.'), category: SECTION },
    { key: "terminal.integrated.mouseWheelScrollSensitivity", type: "number", default: 1, description: t("A multiplier to be used on the `deltaY` of mouse wheel scroll events."), category: SECTION },
    { key: "terminal.integrated.fastScrollSensitivity", type: "number", default: 5, description: t("Scrolling speed multiplier when pressing `Alt`."), category: SECTION },
    { key: "terminal.integrated.smoothScrolling", type: "boolean", default: false, description: t("Controls whether the terminal will scroll using an animation. It needs full motion (`twominal.motion.level`)."), category: SECTION },
    { key: "terminal.integrated.macOptionIsMeta", type: "boolean", default: false, description: t("Controls whether to treat the option key as the meta key in the terminal on macOS."), category: SECTION },
    { key: "terminal.integrated.macOptionClickForcesSelection", type: "boolean", default: false, description: t("Controls whether to force selection when using Option+click on macOS."), category: SECTION },
    {
      key: "terminal.integrated.rightClickBehavior",
      type: "string",
      enum: ["default", "copyPaste", "paste", "selectWord", "nothing"],
      enumDescriptions: [
        t("Show the context menu."),
        t("Copy when there is a selection, otherwise paste."),
        t("Paste on right click."),
        t("Select the word under the cursor and show the context menu."),
        t("Do nothing and pass event to terminal."),
      ],
      default: isMac() ? "selectWord" : isWindows() ? "copyPaste" : "default",
      description: t("Controls how terminal reacts to right click."),
      category: SECTION,
    },
    { key: "terminal.integrated.copyOnSelection", type: "boolean", default: false, description: t("Controls whether text selected in the terminal will be copied to the clipboard."), category: SECTION },
    {
      key: "terminal.integrated.wordSeparators",
      type: "string",
      default: " ()[]{}',\"`─‘’“”|",
      description: t("A string containing all characters to be considered word separators when double-clicking to select word."),
      category: SECTION,
    },
    {
      key: "terminal.integrated.gpuAcceleration",
      type: "string",
      enum: ["auto", "on", "off"],
      enumDescriptions: [
        t("Try the WebGL renderer, and fall back to the DOM renderer if it fails."),
        t("Use the WebGL renderer."),
        t("Use the DOM renderer."),
      ],
      default: "auto",
      description: t("Controls whether the terminal will leverage the GPU to do its rendering."),
      category: SECTION,
    },
    { key: "terminal.integrated.customGlyphs", type: "boolean", default: true, description: t("Whether to draw custom glyphs for block element and box drawing characters instead of using the font."), category: SECTION },
    { key: "terminal.integrated.rescaleOverlappingGlyphs", type: "boolean", default: true, description: t("Whether to rescale glyphs horizontally that are a single cell wide but have glyphs that would overlap following cell(s)."), category: SECTION },
    {
      key: "terminal.integrated.confirmOnKill",
      type: "string",
      enum: ["never", "editor", "panel", "always"],
      enumDescriptions: [t("Never confirm."), t("Confirm if the terminal is in the editor."), t("Confirm if the terminal is in the panel."), t("Confirm if the terminal is either in the editor or panel.")],
      default: "editor",
      description: t("Controls whether to confirm killing terminals when they have child processes."),
      category: SECTION,
    },
    { key: "terminal.integrated.showExitAlert", type: "boolean", default: true, description: t('Controls whether to show the alert "The terminal process terminated with exit code" when exit code is non-zero.'), category: SECTION },
    { key: "terminal.integrated.hideOnLastClosed", type: "boolean", default: true, description: t("Whether to hide the terminal view when the last terminal is closed."), category: SECTION },
    { key: "terminal.integrated.tabs.enabled", type: "boolean", default: true, description: t("Controls whether terminal tabs display as a list to the side of the terminal."), category: SECTION },
    {
      key: "terminal.integrated.tabs.hideCondition",
      type: "string",
      enum: ["never", "singleTerminal", "singleGroup"],
      enumDescriptions: [t("Never hide the terminal tabs view."), t("Hide the terminal tabs view when there is only a single terminal opened."), t("Hide the terminal tabs view when there is only a single terminal group opened.")],
      default: "singleTerminal",
      description: t("Controls whether the terminal tabs view will hide under certain conditions."),
      category: SECTION,
    },
    { key: "terminal.integrated.tabs.location", type: "string", enum: ["left", "right"], default: "right", description: t("Controls the location of the terminal tabs, either to the left or right of the actual terminal(s)."), category: SECTION },
    {
      key: "terminal.integrated.tabs.title",
      type: "string",
      default: "${process}",
      description: t("Controls the terminal title. Variables: `${cwd}`, `${cwdFolder}`, `${workspaceFolder}`, `${workspaceFolderName}`, `${process}`, `${sequence}`, `${task}`, `${separator}`."),
      category: SECTION,
    },
  ]);
}

/** The terminal a command acts on: the focused one, also in the list, else the active one. */
function target(): TerminalInstance | undefined {
  return focusedTerminal.peek() ?? terminalRows.focused() ?? activeTerminal.peek();
}

/** The active terminal, starting one if there is none. */
async function activeOrNew(): Promise<TerminalInstance> {
  return activeTerminal.peek() ?? (await createTerminal({ focus: false }));
}

function focusInstance(instance: TerminalInstance | undefined): void {
  if (instance) showTerminal(instance);
}

function focusGroup(step: number): void {
  const groups = terminalGroups.peek();
  if (groups.length === 0) return;
  const current = activeGroup.peek();
  const index = current ? groups.indexOf(current) : 0;
  const next = groups[(index + step + groups.length) % groups.length]!;
  focusInstance(next.active.peek() ?? next.instances.peek()[0]);
}

function focusPane(step: number): void {
  const instance = target();
  const group = instance && groupOf(instance);
  if (!group) return;
  const instances = group.instances.peek();
  focusInstance(instances[(instances.indexOf(instance) + step + instances.length) % instances.length]);
}

function resizePane(direction: "left" | "right" | "up" | "down"): void {
  if (direction === "up" || direction === "down") {
    // Panes sit side by side in the bottom panel; up and down size the panel.
    layout.panelHeight.value = Math.max(100, layout.panelHeight.peek() + (direction === "up" ? 60 : -60));
    return;
  }
  const instance = target();
  const group = instance && groupOf(instance);
  if (!group || group.instances.peek().length < 2) return;
  const index = group.instances.peek().indexOf(instance);
  const border = index < group.instances.peek().length - 1 ? index : index - 1;
  group.sizes.value = resizePanes(group.sizes.peek(), border, direction === "left" ? -0.05 : 0.05, 0.1);
}

async function pickProfile(placeholder: string): Promise<{ profile?: string } | undefined> {
  const [profiles, shell] = await Promise.all([availableProfiles(), defaultShellLabel()]);
  type Item = QuickPickItem & { profile?: string };
  const items: Item[] = [
    { label: shell, icon: "terminal", description: t("Default shell") },
    ...profiles.map((p) => ({ label: p.name, icon: p.profile.icon ?? "terminal", description: p.path, profile: p.name })),
    ...contributedProfiles.value.map(({ title, icon }) => ({ label: title, icon: icon ?? "terminal", description: t("Contributed"), profile: title })),
  ];
  const picked = await quickInput.pick(items, { placeholder, matchOnDescription: true, keepOrder: true });
  return picked ? { profile: picked.profile } : undefined;
}

function registerTerminalCommands(): void {
  const command = (id: string, title: string | undefined, run: (...args: unknown[]) => unknown) =>
    registerCommand({ id, title: title ?? id, category: title ? CATEGORY : undefined, f1: title !== undefined, run });

  // With several workspace folders, a new terminal asks which to start in.
  command("workbench.action.terminal.new", t("Create New Terminal"), async () => {
    const folder = await chooseTerminalFolder();
    if (folder !== null) await createTerminal({ folder });
  });
  command("workbench.action.terminal.newInActiveWorkspace", t("Create New Terminal (In Active Workspace)"), () => createTerminal());
  command("workbench.action.terminal.newWithProfile", t("Create New Terminal (With Profile)"), async (args) => {
    const name = (args as { profileName?: string } | undefined)?.profileName;
    const choice = name ? { profile: name } : await pickProfile(t("Select the terminal profile to create"));
    if (!choice) return;
    const folder = await chooseTerminalFolder();
    if (folder !== null) await createTerminal({ profile: choice.profile, folder });
  });
  command("workbench.action.terminal.selectDefaultShell", t("Select Default Profile"), async () => {
    const choice = await pickProfile(t("Select your default terminal profile"));
    if (!choice) return;
    await configuration.update(`terminal.integrated.defaultProfile.${platformKey(os())}`, choice.profile ?? null, "user");
  });
  command(
    "workbench.action.terminal.split",
    t("Split Terminal"),
    async () => {
      const parent = target();
      if (!parent) return createTerminal();
      // "splitCwd": "workspaceRoot" with several folders asks which.
      const folder = splitAsksFolder() ? await chooseTerminalFolder() : undefined;
      if (folder !== null) await createTerminal({ splitFrom: parent, folder });
    },
  );
  command("workbench.action.terminal.splitInActiveWorkspace", t("Split Terminal (In Active Workspace)"), () => {
    const parent = target();
    return parent ? createTerminal({ splitFrom: parent }) : createTerminal();
  });
  command("workbench.action.terminal.kill", t("Kill the Active Terminal Instance"), () => {
    const instance = target();
    if (instance) return killTerminal(instance);
  });
  command("workbench.action.terminal.killAll", t("Kill All Terminals"), () => {
    for (const instance of everyTerminal.peek()) removeTerminal(instance);
  });
  // In the editor area.
  const inEditor = (group?: () => EditorGroup) => async () => {
    const folder = await chooseTerminalFolder();
    if (folder !== null) await createTerminalEditor({ folder, group: group?.() });
  };
  command("workbench.action.createTerminalEditor", t("Create New Terminal in Editor Area"), inEditor());
  command("workbench.action.createTerminalEditorSameGroup", undefined, inEditor());
  command("workbench.action.createTerminalEditorSide", t("Create New Terminal in Editor Area to the Side"), inEditor(() => editors.neighbourOf(editors.activeGroup.peek(), "right") ?? editors.splitGroup(editors.activeGroup.peek(), "right", false)));
  command("workbench.action.terminal.moveToEditor", t("Move Terminal into Editor Area"), () => {
    const instance = target();
    if (instance && !isInEditor(instance)) putIntoEditor(instance);
  });
  command("workbench.action.terminal.moveToTerminalPanel", t("Move Terminal into Panel"), () => {
    const instance = target();
    if (instance && isInEditor(instance)) putIntoPanel(instance, true);
  });
  command("workbench.action.terminal.toggleTerminal", t("Toggle Terminal"), async () => {
    if (layout.panelVisible.peek() && layout.activePanel.peek() === TERMINAL_VIEW_ID) {
      layout.panelVisible.value = false;
      return;
    }
    const instance = activePanelTerminal.peek();
    if (instance) focusInstance(instance);
    else await createTerminal();
  });
  command("workbench.action.terminal.focus", t("Focus Terminal"), async () => {
    const instance = activeTerminal.peek();
    if (instance) focusInstance(instance);
    else await createTerminal();
  });
  command("workbench.action.terminal.focusNext", t("Focus Next Terminal Group"), () => focusGroup(1));
  command("workbench.action.terminal.focusPrevious", t("Focus Previous Terminal Group"), () => focusGroup(-1));
  command("workbench.action.terminal.focusNextPane", t("Focus Next Terminal in Terminal Group"), () => focusPane(1));
  command("workbench.action.terminal.focusPreviousPane", t("Focus Previous Terminal in Terminal Group"), () => focusPane(-1));
  for (let n = 1; n <= 9; n++) {
    command(`workbench.action.terminal.focusAtIndex${n}`, t("Focus Terminal {0}", n), () => focusInstance(allTerminals.peek()[n - 1]));
  }
  command("workbench.action.terminal.rename", t("Rename…"), async (args) => {
    const instance = target();
    if (!instance) return;
    const given = (args as { name?: string } | undefined)?.name;
    const name = given ?? (await quickInput.input({ prompt: t("Enter terminal name"), value: instance.title.peek() }));
    if (name === undefined) return;
    instance.userTitle.value = name.trim() || undefined;
    focusWhenShown(instance);
  });
  command("workbench.action.terminal.clear", t("Clear"), () => target()?.clear());
  const outputOf = (instance: TerminalInstance | undefined) => instance && { name: t("Output of {0}", instance.title.peek()), text: instance.outputText(), fromEnd: true };
  registerReadable(() => outputOf(focusedTerminal.peek()));
  command("twominal.terminal.openOutput", t("Open Output as Text in an Editor"), () => {
    const output = outputOf(target());
    return output && openAsText(output);
  });
  command("workbench.action.terminal.copySelection", t("Copy Selection"), () => target()?.copySelection());
  command("workbench.action.terminal.copyAndClearSelection", t("Copy and Clear Selection"), async () => {
    const instance = target();
    await instance?.copySelection();
    instance?.xterm.clearSelection();
  });
  command("workbench.action.terminal.paste", t("Paste into Active Terminal"), async () => (await activeOrNew()).paste());
  command("workbench.action.terminal.selectAll", t("Select All"), () => target()?.xterm.selectAll());
  command("workbench.action.terminal.clearSelection", t("Clear Selection"), () => target()?.xterm.clearSelection());
  // As VS Code: for every terminal, in the settings.
  const FONT_SIZE = "terminal.integrated.fontSize";
  const grow = (by: number) => configuration.update(FONT_SIZE, Math.max(6, Math.min(100, settingValue(FONT_SIZE, 12) + by)));
  command("workbench.action.terminal.fontZoomIn", t("Increase Font Size"), () => grow(1));
  command("workbench.action.terminal.fontZoomOut", t("Decrease Font Size"), () => grow(-1));
  command("workbench.action.terminal.fontZoomReset", t("Reset Font Size"), () => configuration.update(FONT_SIZE, undefined));
  command("workbench.action.terminal.scrollUp", t("Scroll Up (Line)"), () => target()?.scrollLines(-1));
  command("workbench.action.terminal.scrollDown", t("Scroll Down (Line)"), () => target()?.scrollLines(1));
  command("workbench.action.terminal.scrollUpPage", t("Scroll Up (Page)"), () => target()?.scrollPages(-1));
  command("workbench.action.terminal.scrollDownPage", t("Scroll Down (Page)"), () => target()?.scrollPages(1));
  command("workbench.action.terminal.scrollToTop", t("Scroll to Top"), () => target()?.xterm.scrollToTop());
  command("workbench.action.terminal.scrollToBottom", t("Scroll to Bottom"), () => target()?.xterm.scrollToBottom());
  command("workbench.action.terminal.focusFind", t("Focus Find"), () => {
    const instance = target();
    if (!instance) return;
    instance.showFind();
    // Already showing: focus its input again.
    requestAnimationFrame(() => instance.element.parentElement?.parentElement?.querySelector<HTMLInputElement>(".terminal-find input")?.focus());
  });
  command("workbench.action.terminal.findNext", t("Find Next"), () => target()?.find(false));
  command("workbench.action.terminal.findPrevious", t("Find Previous"), () => target()?.find(true));
  command("workbench.action.terminal.hideFind", t("Hide Find"), () => target()?.hideFind());
  const toggleFind = (name: "regex" | "wholeWord" | "caseSensitive") => () => target()?.toggleFindOption(name);
  command("workbench.action.terminal.toggleFindRegex", t("Toggle Find Using Regex"), toggleFind("regex"));
  command("workbench.action.terminal.toggleFindWholeWord", t("Toggle Find Using Whole Word"), toggleFind("wholeWord"));
  command("workbench.action.terminal.toggleFindCaseSensitive", t("Toggle Find Using Case Sensitive"), toggleFind("caseSensitive"));
  command("workbench.action.terminal.openDetectedLink", t("Open Detected Link..."), async () => {
    const links = await target()?.detectedLinks();
    if (!links?.length) return void notifications.info(t("There are no links in the terminal"));
    const icons = { web: "globe", file: "file", other: "link" };
    const picked = await quickInput.pick(links.map((link) => ({ label: link.text, icon: icons[link.kind], link })), { placeholder: t("Select the link to open, type to filter all links"), keepOrder: true });
    picked?.link.open();
  });
  const openLast = (kind: "web" | "file") => async () => (await target()?.detectedLinks())?.find((link) => link.kind === kind)?.open();
  command("workbench.action.terminal.openUrlLink", t("Open Last URL Link"), openLast("web"));
  command("workbench.action.terminal.openFileLink", t("Open Last Local File Link"), openLast("file"));
  command("workbench.action.terminal.resizePaneLeft", t("Resize Terminal Left"), () => resizePane("left"));
  command("workbench.action.terminal.resizePaneRight", t("Resize Terminal Right"), () => resizePane("right"));
  command("workbench.action.terminal.resizePaneUp", t("Resize Terminal Up"), () => resizePane("up"));
  command("workbench.action.terminal.resizePaneDown", t("Resize Terminal Down"), () => resizePane("down"));
  command("workbench.action.terminal.runSelectedText", t("Run Selected Text In Active Terminal"), async () => {
    const editor = editors.activeCodeEditor();
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    if (!editor || !model || !selection) return;
    const text = selection.isEmpty() ? model.getLineContent(selection.positionLineNumber) : model.getValueInRange(selection);
    const instance = await activeOrNew();
    showTerminal(instance, true);
    instance.sendText(text, true);
  });
  command("workbench.action.terminal.runActiveFile", t("Run Active File In Active Terminal"), async () => {
    const entry = editors.activeEntry.peek();
    const path = entry && inputPath(entry.input);
    if (!path || entry.input.kind !== "text" || entry.input.file.isUntitled) {
      notifications.warn(t("Only files on disk can be run in the terminal"));
      return;
    }
    const instance = await activeOrNew();
    showTerminal(instance, true);
    instance.sendText(quotePath(path), true);
  });
  command("workbench.action.terminal.sendSequence", undefined, async (args) => {
    const text = (args as { text?: unknown } | undefined)?.text;
    if (typeof text !== "string") return;
    (await activeOrNew()).sendData(text);
  });
}

/** A path as a shell argument. */
function quotePath(path: string): string {
  if (/^[\w@%+=:,./-]+$/.test(path)) return path;
  return isWindows() ? `"${path}"` : `'${path.replace(/'/g, "'\\''")}'`;
}

export function startTerminal(): void {
  registerTerminalSettings();
  resetWindowTerminals();
  registerPanelView({
    id: TERMINAL_VIEW_ID,
    title: t("Terminal"),
    order: 40,
    render: () => h(TerminalView, {}),
    actions: () => h(TerminalActions, {}),
  });
  registerTerminalCommands();
  startTerminalContextKeys();
  startTerminalSettings();
}
