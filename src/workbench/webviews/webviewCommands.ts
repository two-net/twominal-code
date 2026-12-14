// What keys and menus do in the pages of extensions: searching, undo, the
// clipboard (SRS EXT-9).

import { effect, untracked } from "@preact/signals";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { RedoCommand, SelectAllCommand, UndoCommand, type MultiCommand } from "monaco-editor/editor/browser/editorExtensions";
import { CopyAction, CutAction, PasteAction } from "monaco-editor/editor/contrib/clipboard/browser/clipboard";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { createContextKey } from "../context";
import { autoSaveOn } from "../editor/documents";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { contextMenu } from "../menus";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { allWebviews, focusedWebview, Webview, type PageMenu } from "./webview";

/** Above all that Monaco does with its own editors and with text fields. */
const FIRST = 100_000;

const paste = (webview: Webview) => void readText().then((text) => text && webview.do("insertText", text), () => undefined);

/** The menu of a page. `id` is the page's kind, or the view that it is in. */
export function showPageMenu(webview: Webview, id: string, { context, editable, selected }: PageMenu): void {
  const own: ContextMenuItem[] = context.preventDefaultContextMenuItems
    ? []
    : [
        { group: "5_cutcopypaste" },
        ...(editable ? [{ label: t("Cut"), command: "editor.action.clipboardCutAction", args: [webview], enabled: selected }] : []),
        ...(editable || selected ? [{ label: t("Copy"), command: "editor.action.clipboardCopyAction", args: [webview], enabled: selected }] : []),
        ...(editable ? [{ label: t("Paste"), command: "editor.action.clipboardPasteAction", args: [webview] }] : []),
      ];
  const items = contextMenu("webview/context", own, { context: { ...context, webviewId: id }, args: [{ ...context, webview: id }] });
  if (items.length) void showContextMenu(items);
}

export function startWebviews(): void {
  const focused = createContextKey("webviewFocus", false);
  const canFind = createContextKey("webviewCanFind", false);
  let before: Webview | undefined;
  effect(() => {
    const webview = focusedWebview.value;
    focused.set(!!webview);
    canFind.set(!!webview?.canFind);
    if (before && before !== webview) untracked(() => autoSaveOn("focusChange"));
    before = webview;
  });

  const does = (command: MultiCommand | undefined, what: (webview: Webview) => void) =>
    command?.addImplementation(FIRST, "webview", (_accessor, given) => {
      // Its menu says which one it is for.
      const webview = given instanceof Webview ? given : focusedWebview.peek();
      if (webview) what(webview);
      return !!webview;
    });
  does(UndoCommand, (webview) => (webview.history ? webview.history.undo() : webview.do("undo")));
  does(RedoCommand, (webview) => (webview.history ? webview.history.redo() : webview.do("redo")));
  does(SelectAllCommand, (webview) => webview.do("selectAll"));
  does(CopyAction, (webview) => webview.do("copy"));
  does(CutAction, (webview) => webview.do("cut"));
  does(PasteAction, paste);

  const onFocused = (run: (webview: Webview) => void) => () => {
    const webview = focusedWebview.peek();
    if (webview) run(webview);
  };
  registerCommand({ id: "editor.action.webvieweditor.showFind", title: t("Find in the Page"), category: t("View"), precondition: "webviewCanFind", run: onFocused((webview) => webview.canFind && (webview.searching.value = true)) });
  registerCommand({ id: "editor.action.webvieweditor.hideFind", title: t("Close Find in the Page"), category: t("View"), precondition: "webviewCanFind", run: onFocused((webview) => (webview.searching.value = false)) });
  registerDefaultKeybindings([{ command: "editor.action.webvieweditor.showFind", key: { mac: "cmd+f", win: "ctrl+f", linux: "ctrl+f" }, when: "webviewCanFind" }]);
  registerCommand({ id: "workbench.action.webview.reloadWebviewAction", title: t("Reload Webviews"), category: t("Developer"), run: () => allWebviews.forEach((webview) => webview.reload()) });
}
