// Comments (SRS EXT-6): the panel, the commands with VS Code's ids and keys,
// and the settings. Without an extension that has some, nothing of it shows.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { notifications } from "../notifications/notifications";
import { openPanel, registerPanelView } from "../views/views";
import { commenting, commentHere, commentOnFile, activeFacts, enterThread, goToThread, reactHere, startCommentEditors } from "./commentEditor";
import { controllers, threads, written, type CommentThread } from "./comments";
import { collapseFiles, CommentsActions, CommentsView, focusComments, followComments, showResolved } from "./CommentsView";
import { leaveComment, sendComment } from "./parts";

const PANEL = "workbench.panel.comments";
const SECTION = t("Features › Comments");
const CATEGORY = t("Comments");

function registerCommentSettings(): void {
  registerSettings([
    { key: "comments.visible", type: "boolean", default: true, description: t("Whether the editor shows comments, and where new ones can be made."), category: SECTION },
    { key: "comments.maxHeight", type: "boolean", default: true, description: t("Whether a long list of comments scrolls in its box. When disabled, the box is as high as the comments are."), category: SECTION },
    {
      key: "comments.openView",
      type: "string",
      enum: ["never", "file", "firstFile", "firstFileUnresolved"],
      enumDescriptions: [t("Never."), t("With each file that has comments."), t("With the first file that has comments."), t("With the first file that has comments that are not resolved.")],
      default: "firstFileUnresolved",
      description: t("When the Comments panel opens by itself."),
      category: SECTION,
    },
  ]);
}

const openAll = (open: boolean, which: (thread: CommentThread) => boolean = () => true) => {
  for (const thread of written()) if (which(thread)) thread.setOpen(open);
};

function registerCommentCommands(): void {
  const add = (id: string, title: string, run: () => unknown, rest: { precondition?: string; f1?: boolean } = {}) =>
    registerCommand({
      id,
      title,
      category: CATEGORY,
      ...rest,
      run: async () => {
        try {
          await run();
        } catch (error) {
          notifications.error(errorMessage(error));
        }
      },
    });
  const some = "workspaceHasCommenting";
  add("workbench.action.addComment", t("Add Comment on Current Selection"), commentHere, { precondition: "activeEditorHasCommentingRange" });
  add("twominal.comments.addOnFile", t("Add Comment on the File"), commentOnFile, { precondition: "activeEditorCanCommentOnFile" });
  add("editor.action.submitComment", t("Submit Comment"), sendComment, { precondition: "commentEditorFocused" });
  add("workbench.action.hideComment", t("Leave Comment"), leaveComment, { precondition: "commentEditorFocused" });
  add("editor.action.nextCommentThreadAction", t("Go to Next Comment Thread"), () => goToThread(1), { precondition: "activeEditorHasComment" });
  add("editor.action.previousCommentThreadAction", t("Go to Previous Comment Thread"), () => goToThread(-1), { precondition: "activeEditorHasComment" });
  add("workbench.action.toggleEditorCommenting", t("Toggle Editor Commenting"), () => void (commenting.value = !commenting.peek()), { precondition: some });
  add("workbench.action.collapseAllComments", t("Collapse All Comments"), () => openAll(false), { precondition: some });
  add("workbench.action.expandAllComments", t("Expand All Comments"), () => openAll(true), { precondition: some });
  add("workbench.action.expandUnresolvedComments", t("Expand Unresolved Comments"), () => openAll(true, (thread) => !thread.info.peek().resolved), { precondition: some });
  add("twominal.comments.enterThread", t("Go Into the Comment Thread at the Cursor"), () => enterThread(false), { precondition: "activeEditorHasComment" });
  add("twominal.comments.reply", t("Reply to the Comment Thread at the Cursor"), () => enterThread(true), { precondition: "activeEditorHasComment" });
  add("twominal.comments.react", t("React to a Comment at the Cursor..."), reactHere, { precondition: "activeEditorHasComment" });
  add("twominal.comments.toggleResolved", t("Show or Hide Resolved Comments in the Panel"), () => void (showResolved.value = !showResolved.peek()), { precondition: some });
  add("twominal.comments.collapseFiles", t("Collapse All in the Panel"), collapseFiles, { precondition: some });
  add("workbench.action.focusCommentsPanel", t("Focus on Comments View"), () => {
    openPanel(PANEL);
    focusComments();
  }, { precondition: some });
  registerDefaultKeybindings([
    { command: "workbench.action.addComment", key: { mac: "cmd+k cmd+alt+c", win: "ctrl+k ctrl+alt+c", linux: "ctrl+k ctrl+alt+c" }, when: "activeEditorHasCommentingRange" },
    { command: "editor.action.submitComment", key: { mac: "cmd+enter", win: "ctrl+enter", linux: "ctrl+enter" }, when: "commentEditorFocused" },
    { command: "workbench.action.hideComment", key: "escape", when: "commentEditorFocused" },
    { command: "editor.action.nextCommentThreadAction", key: "alt+f9", when: "activeEditorHasComment" },
    { command: "editor.action.previousCommentThreadAction", key: "shift+alt+f9", when: "activeEditorHasComment" },
  ]);
}

/** Opens the panel with a file that has comments, as the setting says. */
function openWithFiles(): void {
  const seen = new Set<string>();
  let opened = false;
  effect(() => {
    const uri = editors.activeEntry.value && editors.activeCodeEditor()?.getModel()?.uri.toString();
    const here = written().filter((thread) => thread.info.value.uri.toString() === uri);
    const when = settingValue<string>("comments.openView", "firstFileUnresolved");
    if (!uri || seen.has(uri) || when === "never" || (opened && when !== "file")) return;
    if (!here.some((thread) => when !== "firstFileUnresolved" || !thread.info.peek().resolved)) return;
    seen.add(uri);
    opened = true;
    queueMicrotask(() => openPanel(PANEL, false));
  });
}

export function startComments(): void {
  registerCommentSettings();
  registerCommentCommands();
  registerPanelView(
    { id: PANEL, title: t("Comments"), order: 50, render: () => <CommentsView />, actions: () => <CommentsActions />, badge: () => written().filter((thread) => !thread.info.value.resolved).length, available: () => controllers.value.length > 0 || threads.value.length > 0 },
    { id: "workbench.action.toggleComments", title: t("Toggle Comments"), category: CATEGORY },
  );
  const keys = {
    some: createContextKey("workspaceHasCommenting", false),
    place: createContextKey("activeEditorHasCommentingRange", false),
    file: createContextKey("activeEditorCanCommentOnFile", false),
    comment: createContextKey("activeEditorHasComment", false),
  };
  effect(() => {
    const { commentable, file, commented } = activeFacts();
    keys.some.set(controllers.value.length > 0);
    keys.place.set(commentable);
    keys.file.set(file);
    keys.comment.set(commented);
  });
  followComments();
  startCommentEditors();
  openWithFiles();
}
