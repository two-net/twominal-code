# Editor core

Part of the [architecture](architecture.md). `src/editor-core/` has the text files and their models. It loads them (decoding), saves them (save participants, conflict checks) and reverts them. It also handles untitled files, hot-exit backups and the Monaco setup. **`workspaceEdit.ts` is the one way to change files programmatically** (ARC-4): agents, extensions, Monaco's own refactorings, search and replace, the settings writers and the VS Code import all use it. An extension's edit stays unsaved, as in VS Code; an agent's is saved and can be reviewed. `resources.ts` says where a text comes from: the disk, or an extension that provides files under a scheme of its own.

## Languages

`src/editor-core/languages.ts` says which language a file is in. Languages that extensions contribute, VS Code's own included, come first. Monaco's are what is left: for safe mode, and for files that no extension knows. Ask this module, not `monaco.languages.getLanguages()`.

`textmate.ts` colours text with the grammars of extensions. Monaco keeps a theme's colours in a table, and a token holds the number of a row. Both the grammar engine and Monaco need the same numbers, so the engine makes the table and Monaco's theme starts with it (`setEditorTheme`). Monaco keeps only `#rrggbb` apart: any other form of colour in a theme would shift every number after it. `themeFile.ts` sees to that.

Colours by meaning (semantic tokens) come from extensions as types and modifiers, such as a `variable` that is `readonly`. `themes/semanticColors.ts` finds the style for them: the theme's own rule that says the most about the token, or else the colour of the TextMate scope that stands for it.

**Formatting and saving.** `workbench/editor/formatting.ts` decides which extension formats a language. `saveFlow.ts` in the editor core calls what is to happen before a save, and `workbench/editor/saveActions.ts` is that: fixes, then formatting, each with a limit.

For JSON, CSS, HTML and TypeScript, VS Code's extensions that come with the app know more than Monaco. `monacoServices.ts` has Monaco's own services for the time without them: safe mode, an extension that the user has disabled, or a host that does not start any more. `hostService.ts` decides which are on, so that never both answer.

## Fonts

`src/editor-core/fonts.ts` says which font code is shown in, and with which features: the ligature setting, plus what `twominal.font.features` has for the font in use. The ligature setting wins over the features. `main.tsx` loads the bundled font before the first render, because Monaco and xterm measure a font once.

- **Monaco** gets the features from `editorOptions()`, as its `fontLigatures` option.
- **CSS** uses `--tc-font-code` and `--tc-code-features`, which follow the editor's settings. **Every new view that shows code uses both**, agent transcripts included.
- **The terminal** draws cell by cell, so it has to be told which characters to draw together. `terminalLigatures.ts` finds them by drawing a run joined and one character at a time, and comparing the cells. That works with any font and without reading its file.

WebKit gives installed fonts and font features only to a canvas that is in the page, and Chromium follows a change of the features only if it has a place there. `fontProbe.ts` therefore measures on an invisible one, not on one with `display: none`. xterm would use canvases outside the page, so `terminalInstance.ts` and `terminalGlyphs.ts` work around it. Terminals with the same options share one glyph atlas: **never clear it for one terminal alone**, or the others draw the wrong glyphs.

Cascadia Code is a reserved font name, so the files in `src/assets/fonts/` stay exactly as Microsoft releases them: no subsetting and no conversion.

## Vim mode

The engine is `@replit/codemirror-vim-core`: it knows Vim, and drives an editor through CodeMirror 5's methods. `src/editor-core/vim/` gives it Monaco (`VimAdapter`), and nothing there knows the workbench. `src/workbench/vim/` has the rest. `vimStatus.ts` and what it imports, the engine included, is loaded only while Vim mode is on: **anything else may import `vimMode.ts` (is it on?), but not the controller or the engine.**

- **A key** goes to the editor's `VimController`, before Monaco's own key bindings. It tries the mappings (`KeyMatcher`), then the engine. What neither takes goes on to the workbench. ⌘ shortcuts and the second key of a chord never stop here.
- **Text that comes without a key**, from an input method or a paste, arrives through Monaco's `type` commands, which the controller replaces while Vim mode is on.
- **Steps that wait** (the clipboard, a formatter, `:w`) keep back later keys with `hold()`, so that fast typing and macros stay in order.
- **Marks and jumps** belong to the file (`MarkStore`), and move with its text. Registers, macros and the last change belong to the window.
- **Undo** goes back by Vim's steps over Monaco's undo stack (`UndoSteps`).
- **Language features** have default keys in `defaultKeymap.ts`. They run the editor's own commands, so a provider from an extension needs nothing more.

The engine is version 0.1.0, and the adapter depends on some of its internals, so its version is exact. `conformance.test.ts` runs the engine's own tests on real Monaco editors. Run it when you upgrade either of them.

**A list takes Vim's keys by carrying `data-vim-keys`**, as long as it handles the arrow keys, Home, End, Page Up, Page Down and Enter. `listKeys.ts` turns `j` into ArrowDown, and so on. Use `data-vim-keys="text"` where letters are typed into the list, as in a palette. Agent transcripts ([#9](https://github.com/two-net/twominal-code/issues/9)) and the Harness views ([#10](https://github.com/two-net/twominal-code/issues/10)) carry the attribute, too.

Two Vim modes must not share an editor. **The extension host ([#11](https://github.com/two-net/twominal-code/issues/11)) calls `enabledExtensionsChanged` (`conflicts.ts`)** with the enabled extensions, at its start and on every change. The built-in mode then switches off for a Vim extension.
