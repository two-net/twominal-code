// Settings for files, the editor area and the text editor. Defaults are
// VS Code's, except for the font and its ligatures (SRS FNT-3, FNT-5). Any
// other `editor.*` key in a settings file still reaches the editor, since
// Monaco's options have the same names.

import { CODE_FONT } from "../../editor-core/fontFeatures";
import { registerSettings, type SettingSchema } from "../config/schema";

const isMac = navigator.userAgent.includes("Mac");

const FILES: SettingSchema[] = [
  {
    key: "files.autoSave",
    type: "string",
    default: "off",
    enum: ["off", "afterDelay", "onFocusChange", "onWindowChange"],
    enumDescriptions: [
      "An editor with changes is never saved automatically.",
      "An editor with changes is saved after `files.autoSaveDelay`.",
      "An editor with changes is saved when the editor loses focus.",
      "An editor with changes is saved when the window loses focus.",
    ],
    description: "Controls auto save of editors that have unsaved changes.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.autoSaveDelay",
    type: "number",
    default: 1000,
    minimum: 0,
    description: "Controls the delay in milliseconds after which an editor with unsaved changes is saved automatically. Only applies when `files.autoSave` is `afterDelay`.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.encoding",
    type: "string",
    default: "utf8",
    description: "The default character set encoding to use when reading and writing files.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.autoGuessEncoding",
    type: "boolean",
    default: false,
    description: "When enabled, the editor will attempt to guess the character set encoding when opening files.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.eol",
    type: "string",
    default: "auto",
    enum: ["\n", "\r\n", "auto"],
    enumDescriptions: ["LF", "CRLF", "Uses operating system specific end of line character."],
    description: "The default end of line character.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.trimTrailingWhitespace",
    type: "boolean",
    default: false,
    description: "When enabled, will trim trailing whitespace when saving a file.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.insertFinalNewline",
    type: "boolean",
    default: false,
    description: "When enabled, insert a final new line at the end of the file when saving it.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.trimFinalNewlines",
    type: "boolean",
    default: false,
    description: "When enabled, will trim all new lines after the final new line at the end of the file when saving it.",
    scope: "language-overridable",
    category: "Text Editor › Files",
  },
  {
    key: "files.associations",
    type: "object",
    default: {},
    description: 'Configure glob patterns of file associations to languages (for example `"*.extension": "html"`).',
    scope: "resource",
    category: "Text Editor › Files",
  },
  {
    key: "files.exclude",
    type: "object",
    default: { "**/.git": true, "**/.svn": true, "**/.hg": true, "**/.DS_Store": true, "**/Thumbs.db": true },
    description: "Configure glob patterns for excluding files and folders. For example, the file explorer decides which files and folders to show or hide based on this setting.",
    scope: "resource",
    category: "Text Editor › Files",
  },
  {
    key: "files.watcherExclude",
    type: "object",
    default: { "**/.git/objects/**": true, "**/.git/subtree-cache/**": true, "**/.hg/store/**": true },
    description: "Configure paths or glob patterns to exclude from file watching.",
    scope: "resource",
    category: "Text Editor › Files",
  },
  {
    key: "files.enableTrash",
    type: "boolean",
    default: true,
    description: "Moves files and folders to the OS trash when deleting. Disabling this will delete files and folders permanently.",
    category: "Text Editor › Files",
  },
  {
    key: "files.defaultLanguage",
    type: "string",
    default: "",
    description: "The default language identifier that is assigned to new files.",
    category: "Text Editor › Files",
  },
];

const EXPLORER: SettingSchema[] = [
  {
    key: "explorer.autoReveal",
    type: "boolean",
    default: true,
    description: "Controls whether the Explorer should automatically reveal and select files when opening them.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.confirmDelete",
    type: "boolean",
    default: true,
    description: "Controls whether the Explorer should ask for confirmation when deleting a file via the trash.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.confirmDragAndDrop",
    type: "boolean",
    default: true,
    description: "Controls whether the Explorer should ask for confirmation to move files and folders via drag and drop.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.enableDragAndDrop",
    type: "boolean",
    default: true,
    description: "Controls whether the Explorer should allow to move files and folders via drag and drop.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.sortOrder",
    type: "string",
    default: "default",
    enum: ["default", "mixed", "filesFirst", "type", "modified", "foldersNestsFiles"],
    description: "Controls the property-based sorting of files and folders in the Explorer.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.compactFolders",
    type: "boolean",
    default: true,
    description: "Controls whether the Explorer should render folders in a compact form. In such a form, single child folders will be compressed in a combined tree element.",
    category: "Features › Explorer",
  },
  {
    key: "explorer.incrementalNaming",
    type: "string",
    default: "simple",
    enum: ["simple", "smart", "disabled"],
    description: "Controls which naming strategy to use when giving a new name to a duplicated Explorer item on paste.",
    category: "Features › Explorer",
  },
];

const WORKBENCH_EDITOR: SettingSchema[] = [
  {
    key: "workbench.editor.enablePreview",
    type: "boolean",
    default: true,
    description: "Controls whether opened editors show as preview editors. Preview editors do not stay open, are reused until explicitly set to be kept open (via double-click or editing), and show file names in italics.",
    category: "Workbench › Editor Management",
  },
  {
    key: "workbench.editor.enablePreviewFromQuickOpen",
    type: "boolean",
    default: false,
    description: "Controls whether editors opened from Quick Open show as preview editors.",
    category: "Workbench › Editor Management",
  },
  {
    key: "workbench.editor.closeEmptyGroups",
    type: "boolean",
    default: true,
    description: "Controls the behavior of empty editor groups when the last tab in the group is closed. When enabled, empty groups will automatically close.",
    category: "Workbench › Editor Management",
  },
  {
    key: "workbench.editor.focusRecentEditorAfterClose",
    type: "boolean",
    default: true,
    description: "Controls whether editors are closed in most recently used order or from left to right.",
    category: "Workbench › Editor Management",
  },
  {
    key: "workbench.editor.openSideBySideDirection",
    type: "string",
    default: "right",
    enum: ["right", "down"],
    description: "Controls the default direction of editors that are opened side by side (for example, from the Explorer).",
    category: "Workbench › Editor Management",
  },
  {
    key: "workbench.editor.revealIfOpen",
    type: "boolean",
    default: false,
    description: "Controls whether an editor is revealed in any of the visible groups if opened. If disabled, an editor will prefer to open in the currently active editor group.",
    category: "Workbench › Editor Management",
  },
  {
    key: "breadcrumbs.enabled",
    type: "boolean",
    default: true,
    description: "Enable/disable navigation breadcrumbs.",
    category: "Workbench › Breadcrumbs",
  },
];

const EDITOR: SettingSchema[] = [
  { key: "editor.fontFamily", type: "string", default: `'${CODE_FONT}', ${isMac ? "Menlo, Monaco" : "Consolas"}, 'Courier New', monospace`, description: "Controls the font family.", category: "Text Editor › Font" },
  { key: "editor.fontSize", type: "number", default: isMac ? 12 : 14, minimum: 6, maximum: 100, description: "Controls the font size in pixels.", category: "Text Editor › Font" },
  { key: "editor.fontLigatures", type: "boolean", default: true, description: "Configures font ligatures. Besides on and off, `settings.json` takes a string here: the value of the CSS `font-feature-settings` property. To change the features of one font everywhere, use `twominal.font.features`.", category: "Text Editor › Font" },
  { key: "editor.lineHeight", type: "number", default: 0, description: "Controls the line height. Use 0 to automatically compute the line height from the font size.", category: "Text Editor › Font" },
  { key: "editor.tabSize", type: "number", default: 4, minimum: 1, description: "The number of spaces a tab is equal to. This setting is overridden based on the file contents when `editor.detectIndentation` is on.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.insertSpaces", type: "boolean", default: true, description: "Insert spaces when pressing `Tab`. This setting is overridden based on the file contents when `editor.detectIndentation` is on.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.detectIndentation", type: "boolean", default: true, description: "Controls whether `editor.tabSize` and `editor.insertSpaces` will be automatically detected when a file is opened based on the file contents.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.trimAutoWhitespace", type: "boolean", default: true, description: "Remove trailing auto inserted whitespace.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.wordWrap", type: "string", default: "off", enum: ["off", "on", "wordWrapColumn", "bounded"], description: "Controls how lines should wrap.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.lineNumbers", type: "string", default: "on", enum: ["off", "on", "relative", "interval"], description: "Controls the display of line numbers.", category: "Text Editor" },
  // Monaco's standalone build turns these three off or down (its editor.api.js); VS Code's defaults apply here.
  { key: "editor.glyphMargin", type: "boolean", default: true, description: "Controls whether the editor should render the vertical glyph margin. Glyph margin is mostly used for debugging.", category: "Text Editor" },
  { key: "editor.wrappingIndent", type: "string", default: "same", enum: ["none", "same", "indent", "deepIndent"], description: "Controls the indentation of wrapped lines.", category: "Text Editor" },
  { key: "editor.autoIndent", type: "string", default: "full", enum: ["none", "keep", "brackets", "advanced", "full"], description: "Controls whether the editor should automatically adjust the indentation when users type, paste, move or indent lines.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.renderWhitespace", type: "string", default: "selection", enum: ["none", "boundary", "selection", "trailing", "all"], description: "Controls how the editor should render whitespace characters.", category: "Text Editor" },
  { key: "editor.rulers", type: "array", default: [], description: "Render vertical rulers after a certain number of monospace characters.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.formatOnSave", type: "boolean", default: false, description: "Format a file on save. A formatter must be available and the editor must not be shutting down.", scope: "language-overridable", category: "Text Editor › Formatting" },
  { key: "editor.formatOnPaste", type: "boolean", default: false, description: "Controls whether the editor should automatically format the pasted content.", scope: "language-overridable", category: "Text Editor › Formatting" },
  { key: "editor.formatOnType", type: "boolean", default: false, description: "Controls whether the editor should automatically format the line after typing.", scope: "language-overridable", category: "Text Editor › Formatting" },
  { key: "editor.minimap.enabled", type: "boolean", default: true, description: "Controls whether the minimap is shown.", category: "Text Editor › Minimap" },
  { key: "editor.cursorBlinking", type: "string", default: "blink", enum: ["blink", "smooth", "phase", "expand", "solid"], description: "Control the cursor animation style.", category: "Text Editor › Cursor" },
  { key: "editor.cursorSmoothCaretAnimation", type: "string", default: "off", enum: ["off", "explicit", "on"], enumDescriptions: ["Smooth caret animation is disabled.", "Smooth caret animation is enabled only when the user moves the cursor with an explicit gesture.", "Smooth caret animation is always enabled."], description: "Controls whether the smooth caret animation should be enabled. It needs full motion (`twominal.motion.level`).", category: "Text Editor › Cursor" },
  { key: "editor.cursorStyle", type: "string", default: "line", enum: ["line", "block", "underline", "line-thin", "block-outline", "underline-thin"], description: "Controls the cursor style.", category: "Text Editor › Cursor" },
  { key: "editor.bracketPairColorization.enabled", type: "boolean", default: true, description: "Controls whether bracket pair colorization is enabled or not.", category: "Text Editor" },
  { key: "editor.guides.bracketPairs", type: "boolean", default: false, description: "Controls whether bracket pair guides are enabled or not.", category: "Text Editor" },
  { key: "editor.stickyScroll.enabled", type: "boolean", default: true, description: "Shows the nested current scopes during the scroll at the top of the editor.", category: "Text Editor" },
  { key: "editor.folding", type: "boolean", default: true, description: "Controls whether the editor has code folding enabled.", scope: "language-overridable", category: "Text Editor" },
  { key: "editor.columnSelection", type: "boolean", default: false, description: "Enable that the selection with the mouse and keys is doing column selection.", category: "Text Editor" },
  { key: "editor.multiCursorModifier", type: "string", default: "alt", enum: ["ctrlCmd", "alt"], description: "The modifier to be used to add multiple cursors with the mouse.", category: "Text Editor" },
  { key: "editor.smoothScrolling", type: "boolean", default: false, description: "Controls whether the editor will scroll using an animation. It needs full motion (`twominal.motion.level`).", category: "Text Editor" },
  { key: "editor.mouseWheelZoom", type: "boolean", default: false, description: "Zoom the font of the editor when using mouse wheel and holding `Cmd`.", category: "Text Editor" },
];

export function registerEditorSettings(): void {
  registerSettings([...FILES, ...EXPLORER, ...WORKBENCH_EDITOR, ...EDITOR]);
}
