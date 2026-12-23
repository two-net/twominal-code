// Settings for files, the editor area and the text editor. Defaults are
// VS Code's, except for the font and its ligatures (SRS FNT-3, FNT-5), and
// for comparisons, which stay side by side in a narrow editor. Any other
// `editor.*` or `diffEditor.*` key in a settings file still reaches the
// editor, since Monaco's options have the same names.

import { isMac } from "../../base/os";
import { t } from "../../base/l10n";
import { CODE_FONT } from "../../editor-core/fontFeatures";
import { FONT_SIZE } from "../../editor-core/fonts";
import { registerSettings, type SettingSchema } from "../config/schema";

const FILES: SettingSchema[] = [
  {
    key: "files.autoSave",
    type: "string",
    default: "off",
    enum: ["off", "afterDelay", "onFocusChange", "onWindowChange"],
    enumDescriptions: [
      t("An editor with changes is never saved automatically."),
      t("An editor with changes is saved after `files.autoSaveDelay`."),
      t("An editor with changes is saved when the editor loses focus."),
      t("An editor with changes is saved when the window loses focus."),
    ],
    description: t("Controls auto save of editors that have unsaved changes."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.autoSaveDelay",
    type: "number",
    default: 1000,
    minimum: 0,
    description: t("Controls the delay in milliseconds after which an editor with unsaved changes is saved automatically. Only applies when `files.autoSave` is `afterDelay`."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.encoding",
    type: "string",
    default: "utf8",
    description: t("The default character set encoding to use when reading and writing files."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.autoGuessEncoding",
    type: "boolean",
    default: false,
    description: t("When enabled, the editor will attempt to guess the character set encoding when opening files."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.eol",
    type: "string",
    default: "auto",
    enum: ["\n", "\r\n", "auto"],
    enumDescriptions: ["LF", "CRLF", t("Uses operating system specific end of line character.")],
    description: t("The default end of line character."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.trimTrailingWhitespace",
    type: "boolean",
    default: false,
    description: t("When enabled, will trim trailing whitespace when saving a file."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.insertFinalNewline",
    type: "boolean",
    default: false,
    description: t("When enabled, insert a final new line at the end of the file when saving it."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.trimFinalNewlines",
    type: "boolean",
    default: false,
    description: t("When enabled, will trim all new lines after the final new line at the end of the file when saving it."),
    scope: "language-overridable",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.associations",
    type: "object",
    default: {},
    description: t('Configure glob patterns of file associations to languages (for example `"*.extension": "html"`).'),
    scope: "resource",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.exclude",
    type: "object",
    default: { "**/.git": true, "**/.svn": true, "**/.hg": true, "**/.DS_Store": true, "**/Thumbs.db": true },
    description: t("Configure glob patterns for excluding files and folders. For example, the file explorer decides which files and folders to show or hide based on this setting."),
    scope: "resource",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.watcherExclude",
    type: "object",
    default: { "**/.git/objects/**": true, "**/.git/subtree-cache/**": true, "**/.hg/store/**": true },
    description: t("Configure paths or glob patterns to exclude from file watching."),
    scope: "resource",
    category: t("Text Editor › Files"),
  },
  {
    key: "files.enableTrash",
    type: "boolean",
    default: true,
    description: t("Moves files and folders to the OS trash when deleting. Disabling this will delete files and folders permanently."),
    category: t("Text Editor › Files"),
  },
  {
    key: "files.defaultLanguage",
    type: "string",
    default: "",
    description: t("The default language identifier that is assigned to new files."),
    category: t("Text Editor › Files"),
  },
];

const EXPLORER: SettingSchema[] = [
  {
    key: "explorer.autoReveal",
    type: "boolean",
    default: true,
    description: t("Controls whether the Explorer should automatically reveal and select files when opening them."),
    category: t("Features › Explorer"),
  },
  {
    key: "explorer.confirmDelete",
    type: "boolean",
    default: true,
    description: t("Controls whether the Explorer should ask for confirmation when deleting a file via the trash."),
    category: t("Features › Explorer"),
  },
  {
    key: "explorer.confirmDragAndDrop",
    type: "boolean",
    default: true,
    description: t("Controls whether the Explorer should ask for confirmation to move files and folders via drag and drop."),
    category: t("Features › Explorer"),
  },
  {
    key: "explorer.enableDragAndDrop",
    type: "boolean",
    default: true,
    description: t("Controls whether the Explorer should allow to move files and folders via drag and drop."),
    category: t("Features › Explorer"),
  },
  {
    key: "explorer.sortOrder",
    type: "string",
    default: "default",
    enum: ["default", "mixed", "filesFirst", "type", "modified", "foldersNestsFiles"],
    description: t("Controls the property-based sorting of files and folders in the Explorer."),
    category: t("Features › Explorer"),
  },
  {
    key: "explorer.compactFolders",
    type: "boolean",
    default: true,
    description: t("Controls whether the Explorer should render folders in a compact form. In such a form, single child folders will be compressed in a combined tree element."),
    category: t("Features › Explorer"),
  },
  {
    key: "explorer.incrementalNaming",
    type: "string",
    default: "simple",
    enum: ["simple", "smart", "disabled"],
    description: t("Controls which naming strategy to use when giving a new name to a duplicated Explorer item on paste."),
    category: t("Features › Explorer"),
  },
];

const WORKBENCH_EDITOR: SettingSchema[] = [
  {
    key: "workbench.editor.enablePreview",
    type: "boolean",
    default: true,
    description: t("Controls whether opened editors show as preview editors. Preview editors do not stay open, are reused until explicitly set to be kept open (via double-click or editing), and show file names in italics."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.enablePreviewFromQuickOpen",
    type: "boolean",
    default: false,
    description: t("Controls whether editors opened from Quick Open show as preview editors."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.enablePreviewFromCodeNavigation",
    type: "boolean",
    default: false,
    description: t("Whether a preview editor can still be replaced after you went somewhere else from it, for example with Go to Definition. When disabled, it stays open."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.closeEmptyGroups",
    type: "boolean",
    default: true,
    description: t("Controls the behavior of empty editor groups when the last tab in the group is closed. When enabled, empty groups will automatically close."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.autoLockGroups",
    type: "object",
    default: { "mainThreadWebview-markdown.preview": true, "mainThreadWebview-simpleBrowser.view": true },
    json: { additionalProperties: { type: "boolean" } },
    description: t("Kinds of editors that lock a group when they are the first in it and it is not the only one. In a locked group, files open only when you open them there on purpose, so a preview beside its text stays in sight. The kinds are those of `workbench.editorAssociations`, and `mainThreadWebview-` with the kind of page for pages of extensions."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.focusRecentEditorAfterClose",
    type: "boolean",
    default: true,
    description: t("Controls whether editors are closed in most recently used order or from left to right."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.openSideBySideDirection",
    type: "string",
    default: "right",
    enum: ["right", "down"],
    description: t("Controls the default direction of editors that are opened side by side (for example, from the Explorer)."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "workbench.editor.revealIfOpen",
    type: "boolean",
    default: false,
    description: t("Controls whether an editor is revealed in any of the visible groups if opened. If disabled, an editor will prefer to open in the currently active editor group."),
    category: t("Workbench › Editor Management"),
  },
  {
    key: "breadcrumbs.enabled",
    type: "boolean",
    default: true,
    description: t("Enable/disable navigation breadcrumbs."),
    category: t("Workbench › Breadcrumbs"),
  },
];

const EDITOR: SettingSchema[] = [
  { key: "editor.fontFamily", type: "string", default: `'${CODE_FONT}', ${isMac() ? "Menlo, Monaco" : "Consolas"}, 'Courier New', monospace`, description: t("Controls the font family."), category: t("Text Editor › Font") },
  { key: "editor.fontSize", type: "number", default: FONT_SIZE, minimum: 6, maximum: 100, description: t("Controls the font size in pixels."), category: t("Text Editor › Font") },
  { key: "editor.fontLigatures", type: "boolean", default: true, description: t("Configures font ligatures. Besides on and off, `settings.json` takes a string here: the value of the CSS `font-feature-settings` property. To change the features of one font everywhere, use `twominal.font.features`."), category: t("Text Editor › Font") },
  { key: "editor.lineHeight", type: "number", default: 0, description: t("Controls the line height. Use 0 to automatically compute the line height from the font size."), category: t("Text Editor › Font") },
  { key: "editor.tabSize", type: "number", default: 4, minimum: 1, description: t("The number of spaces a tab is equal to. This setting is overridden based on the file contents when `editor.detectIndentation` is on."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.insertSpaces", type: "boolean", default: true, description: t("Insert spaces when pressing `Tab`. This setting is overridden based on the file contents when `editor.detectIndentation` is on."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.detectIndentation", type: "boolean", default: true, description: t("Controls whether `editor.tabSize` and `editor.insertSpaces` will be automatically detected when a file is opened based on the file contents."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.trimAutoWhitespace", type: "boolean", default: true, description: t("Remove trailing auto inserted whitespace."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.wordWrap", type: "string", default: "off", enum: ["off", "on", "wordWrapColumn", "bounded"], description: t("Controls how lines should wrap."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.lineNumbers", type: "string", default: "on", enum: ["off", "on", "relative", "interval"], description: t("Controls the display of line numbers."), category: t("Text Editor") },
  // Monaco's standalone build turns these three off or down (its editor.api.js); VS Code's defaults apply here.
  { key: "editor.glyphMargin", type: "boolean", default: true, description: t("Controls whether the editor should render the vertical glyph margin. Glyph margin is mostly used for debugging."), category: t("Text Editor") },
  { key: "editor.wrappingIndent", type: "string", default: "same", enum: ["none", "same", "indent", "deepIndent"], description: t("Controls the indentation of wrapped lines."), category: t("Text Editor") },
  { key: "editor.autoIndent", type: "string", default: "full", enum: ["none", "keep", "brackets", "advanced", "full"], description: t("Controls whether the editor should automatically adjust the indentation when users type, paste, move or indent lines."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.renderWhitespace", type: "string", default: "selection", enum: ["none", "boundary", "selection", "trailing", "all"], description: t("Controls how the editor should render whitespace characters."), category: t("Text Editor") },
  { key: "editor.rulers", type: "array", default: [], description: t("Render vertical rulers after a certain number of monospace characters."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.formatOnSave", type: "boolean", default: false, description: t("Format a file on save. A formatter must be available, the file must not be saved after a delay, and the editor must not be shutting down."), scope: "language-overridable", category: t("Text Editor › Formatting") },
  { key: "editor.defaultFormatter", type: ["string", "null"], default: null, description: t("The formatter to use where there are several: the id of the extension that brings it, such as `esbenp.prettier-vscode`."), scope: "language-overridable", category: t("Text Editor › Formatting") },
  { key: "editor.semanticHighlighting.enabled", type: ["boolean", "string"], default: "configuredByTheme", enum: [true, false, "configuredByTheme"], description: t("Whether colours also follow what a name means, such as a parameter or a class, where the language support knows it. `configuredByTheme` leaves it to the colour theme."), category: t("Text Editor") },
  {
    key: "editor.codeActionsOnSave",
    type: ["object", "array"],
    default: {},
    description: t('Code actions that run when a file is saved, for example `"source.organizeImports": "explicit"`. With "explicit" one runs when you save, with "always" also when the file is saved because the window or the editor lost focus, and with "never" not at all.'),
    scope: "language-overridable",
    category: t("Text Editor"),
    json: { additionalProperties: { type: ["string", "boolean"], enum: ["always", "explicit", "never", true, false] }, items: { type: "string" } },
  },
  { key: "editor.formatOnPaste", type: "boolean", default: false, description: t("Controls whether the editor should automatically format the pasted content."), scope: "language-overridable", category: t("Text Editor › Formatting") },
  { key: "editor.formatOnType", type: "boolean", default: false, description: t("Controls whether the editor should automatically format the line after typing."), scope: "language-overridable", category: t("Text Editor › Formatting") },
  { key: "editor.minimap.enabled", type: "boolean", default: true, description: t("Controls whether the minimap is shown."), category: t("Text Editor › Minimap") },
  { key: "editor.cursorBlinking", type: "string", default: "blink", enum: ["blink", "smooth", "phase", "expand", "solid"], description: t("Control the cursor animation style."), category: t("Text Editor › Cursor") },
  { key: "editor.cursorSmoothCaretAnimation", type: "string", default: "off", enum: ["off", "explicit", "on"], enumDescriptions: [t("Smooth caret animation is disabled."), t("Smooth caret animation is enabled only when the user moves the cursor with an explicit gesture."), t("Smooth caret animation is always enabled.")], description: t("Controls whether the smooth caret animation should be enabled. It needs full motion (`twominal.motion.level`)."), category: t("Text Editor › Cursor") },
  { key: "editor.cursorStyle", type: "string", default: "line", enum: ["line", "block", "underline", "line-thin", "block-outline", "underline-thin"], description: t("Controls the cursor style."), category: t("Text Editor › Cursor") },
  { key: "editor.bracketPairColorization.enabled", type: "boolean", default: true, description: t("Controls whether bracket pair colorization is enabled or not."), category: t("Text Editor") },
  { key: "editor.guides.bracketPairs", type: "boolean", default: false, description: t("Controls whether bracket pair guides are enabled or not."), category: t("Text Editor") },
  { key: "editor.stickyScroll.enabled", type: "boolean", default: true, description: t("Shows the nested current scopes during the scroll at the top of the editor."), category: t("Text Editor") },
  { key: "editor.folding", type: "boolean", default: true, description: t("Controls whether the editor has code folding enabled."), scope: "language-overridable", category: t("Text Editor") },
  { key: "editor.columnSelection", type: "boolean", default: false, description: t("Enable that the selection with the mouse and keys is doing column selection."), category: t("Text Editor") },
  { key: "editor.multiCursorModifier", type: "string", default: "alt", enum: ["ctrlCmd", "alt"], description: t("The modifier to be used to add multiple cursors with the mouse."), category: t("Text Editor") },
  { key: "editor.smoothScrolling", type: "boolean", default: false, description: t("Controls whether the editor will scroll using an animation. It needs full motion (`twominal.motion.level`)."), category: t("Text Editor") },
  { key: "editor.mouseWheelZoom", type: "boolean", default: false, description: isMac() ? t("Zoom the font of the editor when using mouse wheel and holding `Cmd`.") : t("Zoom the font of the editor when using mouse wheel and holding `Ctrl`."), category: t("Text Editor") },
];

const DIFF_EDITOR: SettingSchema[] = [
  { key: "diffEditor.renderSideBySide", type: "boolean", default: true, description: t("Controls whether the diff editor shows the diff side by side or inline."), category: t("Text Editor › Diff Editor") },
  { key: "diffEditor.useInlineViewWhenSpaceIsLimited", type: "boolean", default: false, description: t("If enabled and the editor width is too small, the inline view is used."), category: t("Text Editor › Diff Editor") },
  { key: "diffEditor.renderSideBySideInlineBreakpoint", type: "number", default: 900, description: t("If the diff editor width is smaller than this value, the inline view is used. Only applies when `diffEditor.useInlineViewWhenSpaceIsLimited` is enabled."), category: t("Text Editor › Diff Editor") },
  { key: "diffEditor.ignoreTrimWhitespace", type: "boolean", default: true, description: t("When enabled, the diff editor ignores changes in leading or trailing whitespace."), category: t("Text Editor › Diff Editor") },
  { key: "diffEditor.hideUnchangedRegions.enabled", type: "boolean", default: false, description: t("Controls whether the diff editor hides unchanged regions."), category: t("Text Editor › Diff Editor") },
];

export function registerEditorSettings(): void {
  registerSettings([...FILES, ...EXPLORER, ...WORKBENCH_EDITOR, ...EDITOR, ...DIFF_EDITOR]);
}
