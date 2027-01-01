# Workbench interface

Part of the [architecture](architecture.md). `src/workbench/` is everything you see and the services behind it. It covers the layout, commands and context keys, key bindings, quick input, editor groups and tabs, the explorer, search, settings and the Keyboard Shortcuts editor. It also has the panels (terminal, Problems, Output, Debug Console), tasks, debugging and source control.

Extensions plug into registries that the workbench has for itself, too:

- commands, key bindings and context keys;
- the settings schema;
- Output channels, and Problems markers by owner;
- language features: completions, hovers, diagnostics and the others, in Monaco's registries (`editor-core/languageFeatures.ts`);
- symbol providers;
- debug adapters.

**The Rust app shell** is its native half, in `src-tauri/src/`:

- `lib.rs`: plugins, commands and window events.
- `workspace_windows.rs`: one window per folder or workspace.
- `splash.rs`: what a page knows before it runs; see [Starting](#starting).
- `appearance.rs`: whether the app is light or dark, for what the system draws.
- `pages.rs`: loads the page of a window again if it ended by itself.
- `quit.rs`: has every window save before the app ends, or starts over in safe mode.
- `links.rs`: links to the app, which wait there for a window.
- `menu.rs`, `launch.rs`, and the `twc` command (`bin/twc.rs`, `shell_command/`).

## Starting

1. **Rust** reads the settings it needs (appearance, motion, splash screen, which windows to reopen) and builds the windows. A script that runs ahead of each page hands over what the page cannot wait for, as `window.__TWOMINAL_START__`. One window of a launch is told to show the splash screen: the one in front.
2. **`src/start.ts`** is the page's entry. It shows the splash screen (`src/splash.ts`), waits until that is drawn, and loads the workbench. **Keep it and what it imports small: no Monaco, no Preact, nothing of the workbench.** That is what puts something on screen while several megabytes of script load, and what can still explain itself if they do not.
3. **`src/main.tsx`** starts the workbench and names each stage with `splash.stage()`. `splash.ready()` is called as soon as the window takes input. What the window can be used without comes after it, in `afterStart`.

Nothing waits for the splash screen but one frame, and the workbench's script is fetched meanwhile (`preloadWorkbench` in `vite.config.ts`). It is drawn inside the window that starts, because a window of its own would need a second web view.

If a stage throws, or 15 seconds pass, the same screen names the stage and offers the logs and safe mode. This works in every window. It is part of the page, so it cannot appear while a script blocks the page, or when Rust hangs before there is a window.

**What the system opens.** On Windows and Linux, the files come as arguments. On macOS they come in an event, together with the app's links: before `setup` at a launch, and later through the deep-link plugin. `launch::files_and_links` parts them. While that plugin tells of the event, all plugins are locked, and a new window asks them. So whatever can open a window has to wait until the event is over, as `lib.rs` does, or the app hangs. macOS may also write an "ü" in a path as a "u" and its dots; `paths::as_on_disk` gives the name that the folder lists.
**The types of files** that the app offers to open are in three places, because Tauri's `fileAssociations` would make it the app that opens them on Windows, and for folders on Linux:

- `tauri.macos.conf.json`. An entry with content types is matched by these alone, so its extensions would not count.
- `installer/windows.nsh`, with the same list, which `src/platforms.node.test.ts` compares.
- `tauri.linux.conf.json`, with `text/plain`, which the system knows as the parent of all source code, and `installer/linux-mime.xml` for workspaces.

**Safe mode** is the app started with `--disable-extensions`. `product.safeMode` is then set, and `ExtensionCatalog` says of every extension that it is off. Loading extensions is a stage of its own, which safe mode skips: the list is read once the window is up.

## Keys and the focus

Whatever the mouse can do, the keyboard can (ACC-1). These parts see to it:

- **Lists handle the usual keys themselves**, and carry `data-vim-keys`. The `list.*` commands press those keys in the list that has the focus (`ui/listCommands.ts`, `sendKey`), and so does Vim mode with its letters. The dispatcher does not look at keys that a command sends, or a key would run its own command for ever.
- **A list that draws only some of its rows** keeps the focus itself and names its row with `aria-activedescendant`. `drawnRows` always draws that one: `focusedRow()` finds it, and menus and hovers open at it.
- **Context menus** come from the event `contextmenu`. The command for it sends that event to the focused row, so a view needs nothing else for it. `showContextMenu` opens at the row if a key was pressed last, and at the pointer after a click. The system counts places from the top of the window, so the height of what is above the page is added.
- **The focus stays in a list** when its row goes, such as a file that is staged: the next row gets it (`startRowFocus` in `ui/rowKeys.ts`). This works for rows that take the focus themselves, in a list with `data-vim-keys`.
- **Every action is a command.** An item of a context menu names its command, so it shows its key, and the palette has it as well. `choice` is only for items that stand for data, such as one branch of many, and then a command asks for the same. `commandReach.test.tsx` starts the workbench and fails if the palette lacks a command without a reason.
- **Commands take what they are about** as an argument if a menu gives it, and otherwise look at the focus. `rowKind` says what the rows of a view are, gives a context key for them and finds the focused one. `focusedPaths()` has the files of the focused row in any view, and `editorOf(args)` the editor that a tab's menu means.
- **Going to a view** is `focusIn` (`views/views.ts`). It takes what has `data-autofocus`, else the first thing in the content that can have the focus. Give that attribute to the box or list that people go to the view for.
- **Monaco has commands too**, and of two with one name the last one counts. Its hover service adds `workbench.action.showHover` when it is first used, so `startHovers` uses it before it adds ours.
- **The focus is never lost.** When what has it goes away, `ui/keepFocus.ts` gives it to what is nearby, or to the editor. A view that knows a better place moves it there itself, at once.
- **Tab stops once in a list and once in a row of tabs.** `moveBetweenRows` (`ui/rowKeys.ts`) and `moveBetweenTabs` (`ui/tabStrip.ts`) do the rest. Spread `tabProps` and `tabContentProps` over tabs and what they show: they have the roles and tie the two together.
- **Where the focus is has to show.** Do not write `outline: none` without another sign beside it.
- **Dividers** are always a `Sash`. The commands for sizes move the one that is nearest to the focus.
- **The palette takes the focus**, so it remembers the context keys about the focus from before, and asks with them which commands to list. It gives the focus back before it runs one. Some commands of Monaco, such as Paste, Undo and "Go to Definition", are no actions of an editor. `monacoCommands` in `menus.ts` finds them in Monaco's own palette menu, for the palette and for the Keyboard Shortcuts editor.

## Screen readers and colours

- **A row says itself what one sees of it**: its name, then its state, in `aria-label`. `stateText` in the test views and `spokenCell` in notebooks are examples. In a list that draws only some of its rows, each needs `placeOf` (which one of how many) and `rowId`, which is an id without spaces.
- **What happens where the focus is not** goes through `announce` (`accessibility/announce.ts`), or `useAnnounced` for a text that a view shows. `about` names the thing, so that only its newest text is said. `urgent` is for what waits for the user. **What streams is not announced**; its end is.
- **What is only drawn**, on a canvas or between lines, gets a `registerReadable`, so "Open Accessible View" can show it as text.
- `screenReaderActive` says whether a screen reader runs, or is to be expected. Monaco and xterm follow it, so do not ask the system elsewhere.
- **No state by colour alone** (ACC-2): a shape, a letter or a word goes with it. An icon that says something has an `aria-label`.

`npm run access` looks at all of this in the real app (`src/perf/access.ts`). A new view belongs into its list.

## Texts and languages

- **Every text that people read is looked up**, with the English text as the key (`base/l10n.ts`): `t("Cannot open {0}: {1}", name, why)`, `plural(count, "1 file", "{0} files")`, `tParts` for elements inside a sentence, `list` for "a, b and c", and `tIn` with a context for a word that has two meanings. The text has to stand there as it is, for `npm run l10n` to find it.
- **Write whole sentences.** Other languages have another order, so a sentence cannot be put together from a verb and an ending.
- **Never compare a shown text with its English wording.** Tell things apart by an id. The buttons of a dialog are the exception, as the system answers with their label: compare with `t("Replace")`.
- **English stays** what agents, protocols and logs have, what extension authors see, and names. `src/translated.node.test.ts` reads the source, fails for what is forgotten, and has the exceptions with their reasons.
- **The texts are there before any module runs.** Rust picks the language (`src-tauri/src/platform/l10n.rs`), builds the files of `src/locales/` in, and hands the texts over in `__TWOMINAL_START__`. So `t()` may be used for constants, and another language needs a new start. Rust's own texts are in `t!("...")` and in the same file.

## The clipboard and dropped files

- **The keys of the menu bar** (⌘C, ⌘V) are the web view's. Commands from the palette or from other keys come too late for what a page may do, so `workbench/clipboard.ts` does it with the app's own access. Monaco gets its `clipboardService` from there. Do not use `navigator.clipboard`: on macOS it asks the user each time.
- **Files** go through `platform/pasteboard.rs`. The Explorer remembers what it cut. It moves those files only while the clipboard still has the same ones, and copies all others.
- **Reading the clipboard may be shown to the user** by macOS. Read it when the user pastes, and not to find out whether a menu item makes sense.
- **A drop from another program** names files without their folders. `pathsOfDrop` (`ui/systemDrop.ts`) asks `platform/pasteboard.rs` where they are, and takes only the files that this drop names. macOS keeps a pasteboard for drags, on Linux the web view's widget gets a list, and on Windows the page hands over the files and WebView2 knows their paths. `main.tsx` refuses files where no view takes them, or the web view would open them in place of the workbench.

## Telling the user who is elsewhere

`notifyOutside` (`notifications/systemNotifications.ts`) shows a notification of the system, unless the window has the focus, and runs something when the user clicks it. The plugin tells every window of every click, so each notification has a number, and a window acts only on its own.

## State in the web view

The workbench keeps state in `@preact/signals`. Services own signals, and views read them. **An effect never writes a signal it reads**: it reads with `peek()` instead.

Settings work as in VS Code:

- **Layers:** default < user < workspace < folder, plus `[language]` sections.
- **Change events:** a change event names the keys whose values changed, and `e.affects(key)` checks one. `onDidChangeLayers` also tells of a change that another layer hides.
- **Trying a value:** `configuration.preview(key, value)` has the window show what a value would do while the user chooses one, such as a font. It is saved nowhere, and is over without a value.

## The title bar

`layout/TitleBar.tsx` has Go Back and Go Forward, the command center, the buttons for agents, and those for the layout. Four settings of VS Code turn its parts off: `window.commandCenter`, `workbench.navigationControl.enabled`, `chat.commandCenter.enabled` and `workbench.layoutControl.enabled`. Its own context menu does so, too.

- **On macOS it is the window's title bar.** The web view reaches up to the edge of the window, and the system's three buttons lie on it. `WINDOW_BUTTONS` in `workspace_windows.rs` puts them in the middle of `TITLE_BAR_HEIGHT` in `layout.ts`, so change the two together. They have one size at every zoom, so the bar takes the zoom of the window back. In full screen they are gone, and so is the room for them (`window/windowState.ts`).
- **On Windows and Linux the system's title bar and the menu bar stay**, and this one is beneath them. It goes when it has nothing to show.
- **What moves the window** is `data-tauri-drag-region`. The splash screen has it as well, as it lies over the bar.
- **A click there leaves the focus where it is**, since the commands are about that. F6 and "Focus Title Bar" go there with the keyboard.

## Comparisons

A comparison (`DiffInput` in `editor/editors.ts`) is Monaco's diff editor. Its settings are VS Code's `diffEditor.*`, and `diffEditorOptions` in `editor-core/monaco.ts` hands them to Monaco. **It is side by side at any width.** VS Code shows it inline in an editor of 900 px or less, which is what most have beside a side bar; `diffEditor.useInlineViewWhenSpaceIsLimited` brings that back.

The buttons in its title bar are in `scm/goToChange.ts`. Those that switch something change the setting, so all comparisons follow.

**Pictures are compared side by side as pictures** (`ImageDiffInput`, drawn by `editor/ImageView.tsx`), as they cannot be read as texts. `openChange` in `scm/scmService.ts` and `openDiff` in `editor/openCommands.ts` choose this by the names of the files. The input has only two addresses, and the view reads what is there. It reads again when the file on the disk changes, or when `resources.onDidChange` names the address, which Source Control has it do after each status. Use `isComparison` to ask whether a tab stands for a file or compares versions of it.

## PDF files

`src/workbench/pdf/` shows them with [PDF.js](https://github.com/mozilla/pdf.js). Its tab is a `CustomInput` (`pdfInput.tsx`) and its file an `OtherDocument` (`pdfFile.ts`), as with notebooks, so saving, backups and restoring are the same as for texts. `registerOwnEditor` in `editor/editors.ts` says that `.pdf` files open in it. An editor from an extension comes first.

- **PDF.js is loaded with the first PDF.** Only `pdfEngine.ts` and `pdfPages.ts` import it, and only through `import()`. It is the `legacy` build, as the other one needs newer web views than the app does. One worker reads all PDFs and ends with the last of them. Each PDF has another one that draws its pages, so that scrolling does not wait for that.
- **Nothing in a PDF runs or loads anything.** There is no place for its scripts, `quickjs-eval` is not in the app, web links ask first, and links that start a program do nothing. The files that PDF.js needs are part of the app, and `pdfData.ts` gives them to it. Fonts that a PDF names but does not have come from the system, so of PDF.js's own only the two for symbols are in the app. (Its Liberation fonts are under the GPL.)
- **Its style sheet is not used**, as it has rules for names such as `.dialog` in the whole window. `pdf.css` has what pages need, under `.pdf-view`. Compare it with `web/pdf_viewer.css` when PDF.js is updated.
- **What is filled in** is in PDF.js's `annotationStorage`, and `formHistory.ts` has the steps for undo. PDF.js looks for the fields that belong together by their ids in the whole window, and two PDFs can have the same ids. So `pdfPages.ts` sets the fields of every PDF in view again after each change, each from its own storage.
- **Saving starts from the bytes that were read**, so that saving often does not make the file longer each time. A backup has only the values, and which file they are for.
- **When the file changes on the disk**, the new pages are drawn behind the old ones and then take their place, at the same page and zoom. A file that is only half written keeps the old pages until the next change.

`scripts/perf/pdf.mjs` makes PDFs for the tests and for `npm run features -- pdf`.

## Videos

`src/workbench/video/` plays them with the web view's own `<video>`. The tab is a `CustomInput` (`videoInput.tsx`) without a document, as nothing can be edited. `videoPlayer.ts` has all that the web view does not do by itself, and `VideoView.tsx` the controls, each of which is a command.

- **The file comes from the server for web views** (`webview_server.rs`), through `webviews/servedFile.ts`: a page whose only root is that file. It is sent in parts, so a large one is never in memory as a whole. The address ends with the file's version, so nothing old comes from a cache. The CSP lets the window load media from there. What agents and extensions write still cannot, as their Markdown is shown without media.
- **`crossorigin` is set**, or the window could not read a picture back, and an agent could not have it. For a `.webm` the web view of macOS 26 ignores it. So the server also has a page that may look at the video, as it comes from the same place, and `frameApart.ts` asks that one.
- **No web view says how long a picture lasts**, and in a recording of a screen they do not last equally long. `requestVideoFrameCallback` only tells which picture is shown, a moment after the player went to a time. So `step` goes a longer and longer way until there is another picture, and then looks whether there are others in between.
- **WebKitGTK tells the time that it went to instead**, so on Linux `step` compares how the pictures look, and goes over one that looks the same. It also draws nothing where there is no picture, as at the very end. So the player finds out where the last one is, and goes there first.
- **When the file changes on the disk**, the player waits until it has been the same for half a second. Then it loads the new one behind the old one and puts it in its place, at the same time. One that cannot be played keeps the old one until the next change.
- **Full screen is the window's**, with the tab over all of it (`fullVideo.ts`). An element's own would fill only the window on Windows.
- **What can be played is up to the system.** The app has no decoders. On Linux WebKitGTK uses GStreamer, and H.264 and AAC need `gstreamer1.0-libav`, which the packages recommend.

`scripts/perf/video/` has the clips for `npm run features -- video`, and the script that made them.

## Appearance and themes

The mode (`twominal.appearance.mode`: System, Dark or Light) is applied natively, to the whole app, by `appearance.rs`. Title bars, dialogs and `prefers-color-scheme` in every web view then follow it. On macOS the menu bar and its menus do not: the system draws them in its own appearance. **A page never reads the mode to pick its colours.** Rust reads the setting before it builds the first window, so a dark setup does not flash light.

A theme is data, keyed by VS Code's colour ids (`src/workbench/themes/`). The dark and the light appearance each use one, named by `workbench.preferredDarkColorTheme` and `workbench.preferredLightColorTheme`. A theme reaches the screen in three ways:

- **CSS** uses the `--wb-*` variables. `workbenchColors.ts` maps each one to a colour id and writes both themes to one stylesheet, so switching needs no script.
- **Monaco** gets the theme from `setEditorTheme`. Decorations name a colour id instead of a colour.
- **Everything else**, such as the terminal, reads the `activeTheme` signal.

To add a colour, give it an id in both shipped themes. `themes.test.ts` checks that every `--wb-*` variable is defined, and that text has a contrast of at least 4.5:1.

An extension's theme is read when it is first used (`ThemeEntry.load`). `loadChosenThemes()` reads the chosen ones before the first frame.

Draw the icon of a file or folder with `<FileIcon path=… />`, never with a codicon of your choice: the file icon theme decides (`themes/fileIcons.ts`). The app's own icons are codicons. `themes/productIcons.ts` writes a rule of CSS for each one that an extension adds or changes, so `<Codicon name=… />` and Monaco show those without knowing of it.

## Motion

`twominal.motion.level` (System, Full, Reduced or Off) becomes the `motionLevel` signal in `src/base/motion.ts`, and `data-motion` on `<html>` for the style sheet. System follows `prefers-reduced-motion`.

| Level | Movement | Fades | Smooth caret and scrolling | Spinners, progress bars | Caret blinks |
| --- | --- | --- | --- | --- | --- |
| Full | 160 ms | 120 ms | as set | move | as set |
| Reduced | none | 120 ms | off | still | as set |
| Off | none | none | off | still | no |

**An animation only decorates a change that has already happened.** State, layout and focus are final before its first frame, and nothing waits for its end:

- **Lay out once.** Never animate a width or a height: Monaco would lay out, and the shell would be told a new size, on every frame. Animate `translate`, `scale` and `opacity`.
- **Never move an editor that stays open.** A transform around Monaco displaces its suggestions and hovers. Parts that come and go slide over it instead.
- **What leaves is out of reach at once.** `usePresence` keeps it drawn for a moment, but `inert` and out of the layout. If it comes back on its way out, it turns around.
- **Use `animate()` in `base/motion.ts`**, never `Element.animate`. It applies the level. The hooks in `src/workbench/ui/motion.ts` cover coming and going, changing places, the active tab's line and splits.
- **At most 200 ms**, in CSS too. Anything that runs for as long as something is busy needs a still form under `:root:not([data-motion="full"])`. `motionContribution.test.ts` checks both for `workbench.css`, but not for Monaco's and xterm's styles: `workbench.css` shortens what they have over 200 ms, so look for new ones when you upgrade them.
- **Nothing moves while nobody uses the window.** Carets stop blinking 10 seconds after the last input (`caretBlinks`).
- **Nothing flashes more than three times a second.**

Agent views ([#9](https://github.com/two-net/twominal-code/issues/9), [#10](https://github.com/two-net/twominal-code/issues/10)) follow the same rules, and these:

- Text appears as it arrives, at every level. Full may fade it in, but never holds it back.
- Busy, waiting and needs-permission differ in shape and label, not only in colour or movement, so they can be told apart when still.
