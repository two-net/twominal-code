// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Comments of extensions (SRS EXT-6) with the real extension host: where they
// can be made, answering, changing, reactions, and the Comments panel.

import { h, render } from "preact";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { allows, without } from "../../comments/commentEditor";
import { startComments } from "../../comments/commentsContribution";
import { controllers, threads, type CommentThread } from "../../comments/comments";
import { CommentsActions, CommentsView } from "../../comments/CommentsView";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { editors } from "../../editor/editors";
import { currentQuickInput } from "../../quickinput/quickinput";
import { getOutputChannel } from "../../output/output";
import { contextKeyService } from "../../services";
import { LOG_CHANNEL } from "./log";
import { panelViews } from "../../views/views";

let home: string;
let folder: string;
let opened: TestWindow;
const ext = async <T = unknown>(body: string): Promise<T> => JSON.parse((await opened.run("run", `const file = vscode.Uri.file(args.folder + "/a.txt"); return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder })) as string) as T;
const settled = { timeout: 20_000, interval: 20 };
const key = (name: string) => contextKeyService().getContextKeyValue(name);
const editor = () => editors.activeCodeEditor()!;
const only = (): CommentThread => {
  expect(threads.value).toHaveLength(1);
  return threads.value[0]!;
};
/** What the threads in the editor show. */
const boxes = () => [...document.querySelectorAll<HTMLElement>(".comment-zone")];
const box = async () => {
  await vi.waitFor(() => expect(boxes()).toHaveLength(1), settled);
  return boxes()[0]!;
};
const all = (within: Element, what: string) => [...within.querySelectorAll<HTMLElement>(what)];
const textOf = (element: Element | null | undefined) => element?.textContent?.trim() ?? "";
const button = (within: Element, name: string) => all(within, "button").find((one) => textOf(one) === name || one.getAttribute("aria-label") === name)!;
const write = (within: Element, text: string) => {
  const area = within.querySelector("textarea")!;
  area.value = text;
  area.dispatchEvent(new Event("input", { bubbles: true }));
  return area;
};
const glyphs = (name: string) =>
  editor()
    .getModel()!
    .getAllDecorations()
    .filter(({ options }) => options.glyphMarginClassName?.includes(name))
    .map(({ range }) => [range.startLineNumber, range.endLineNumber]);

const START = `
  const c = kept.c = vscode.comments.createCommentController("notes", "Notes");
  c.options = { prompt: "Answer", placeHolder: "Say it" };
  c.commentingRangeProvider = { provideCommentingRanges: (document) => document.uri.scheme === "file" ? [new vscode.Range(0, 0, 3, 0)] : [] };
  kept.comment = (body, more) => ({ body, mode: vscode.CommentMode.Preview, author: { name: "Ada" }, ...more });`;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-comments-")));
  folder = join(home, "work");
  await writeFiles(folder, { "a.txt": "one\ntwo\nthree\nfour\nfive\nsix\n", "b.txt": "b\n" });
  const command = (name: string) => ({ command: `notes.${name}`, title: name[0]!.toUpperCase() + name.slice(1) });
  const { path } = await makeExtension(join(home, "extensions"), "notes", {
    manifest: {
      activationEvents: ["*"],
      contributes: {
        commands: ["create", "draft", "close", "edit", "remove", "save", "cancel"].map(command),
        menus: {
          "comments/commentThread/context": [
            { command: "notes.create", group: "inline@1", when: "commentController == notes && !commentIsEmpty" },
            { command: "notes.draft", group: "inline@2", when: "commentThreadIsEmpty" },
          ],
          "comments/commentThread/title": [{ command: "notes.close", group: "navigation", when: "commentThread =~ /open/" }],
          "comments/comment/title": [
            { command: "notes.edit", group: "inline@1", when: "comment == mine" },
            { command: "notes.remove", group: "more@1", when: "comment == mine" },
          ],
          "comments/comment/context": [
            { command: "notes.save", group: "inline@1" },
            { command: "notes.cancel", group: "inline@2" },
          ],
        },
      },
    },
    files: { "extension.js": RUNNER },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], settings: { "comments.openView": "never" }, launch: launchHost });
  startComments();
  await vi.waitFor(() => ext(""), settled);
  await ext(`
    const { commands, CommentMode } = vscode;
    const add = (reply, context) => { reply.thread.comments = [...reply.thread.comments, kept.comment(new vscode.MarkdownString(reply.text), { contextValue: context })]; reply.thread.contextValue = "open"; reply.thread.canReply = true; };
    commands.registerCommand("notes.create", (reply) => { seen.push(["create", reply.text, reply.thread.range.start.line, reply.thread.range.end.line, reply.thread.comments.length]); add(reply, "mine"); });
    commands.registerCommand("notes.draft", (reply) => add(reply, "draft"));
    commands.registerCommand("notes.close", (thread) => { seen.push(["close", thread.comments.length]); thread.state = vscode.CommentThreadState.Resolved; thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed; });
    const within = (comment) => kept.threads?.find((one) => one.comments.includes(comment)) ?? kept.thread;
    const change = (comment, fields) => { const thread = within(comment); thread.comments = thread.comments.map((one) => one === comment ? Object.assign(one, fields) : one); };
    commands.registerCommand("notes.edit", (comment) => { kept.before = comment.body; change(comment, { mode: CommentMode.Editing }); });
    commands.registerCommand("notes.save", (comment) => { seen.push(["save", comment.body.value ?? comment.body]); change(comment, { mode: CommentMode.Preview }); });
    commands.registerCommand("notes.cancel", (comment) => change(comment, { mode: CommentMode.Preview, body: kept.before }));
    commands.registerCommand("notes.remove", (comment) => { const thread = within(comment); thread.comments = thread.comments.filter((one) => one !== comment); });`);
  await editors.openFile(join(folder, "a.txt"), { preview: false });
  await vi.waitFor(() => expect(editor()?.getModel()?.getLineCount()).toBe(7), settled);
}, 60_000);
afterEach(async () => {
  await ext("kept.c?.dispose(); kept.other?.dispose(); kept.c = kept.other = kept.thread = kept.threads = undefined; seen.length = 0");
  await vi.waitFor(() => expect([controllers.value, threads.value]).toEqual([[], []]), settled);
  await configuration.update("comments.visible", undefined);
});
afterAll(async () => {
  await opened.dispose();
  await rm(home, { recursive: true, force: true });
});

describe("where comments can be made", () => {
  it("leaves out lines that have a mark", () => {
    const range = { startLineNumber: 2, startColumn: 1, endLineNumber: 6, endColumn: 1 };
    const lines = (...marked: number[]) => without(range, new Set(marked)).map((one) => [one.startLineNumber, one.endLineNumber]);
    expect(lines()).toEqual([[2, 6]]);
    expect(lines(1, 2, 4, 9)).toEqual([[3, 3], [5, 6]]);
    expect(lines(2, 3, 4, 5, 6)).toEqual([]);
    expect([3, 6, 7].map((end) => allows({ ranges: [range], file: false }, { ...range, endLineNumber: end }))).toEqual([true, true, false]);
  });

  it("asks the extension, also again after it has changed its mind", async () => {
    expect([key("workspaceHasCommenting") ?? false, panelViews.value.some(({ id }) => id === "workbench.panel.comments")]).toEqual([false, false]);
    await ext(START);
    await vi.waitFor(() => expect(glyphs("comment-add")).toEqual([[1, 4]]), settled);
    expect([key("workspaceHasCommenting"), key("activeEditorHasCommentingRange"), key("activeEditorCanCommentOnFile"), key("activeEditorHasComment")]).toEqual([true, true, false, false]);
    expect(panelViews.value.some(({ id }) => id === "workbench.panel.comments")).toBe(true);
    await ext("kept.c.commentingRangeProvider = { provideCommentingRanges: async () => ({ enableFileComments: true, ranges: [new vscode.Range(4, 0, 5, 0)] }) }");
    await vi.waitFor(() => expect(glyphs("comment-add")).toEqual([[5, 6]]), settled);
    expect(key("activeEditorCanCommentOnFile")).toBe(true);
    await executeCommand("workbench.action.toggleEditorCommenting");
    await vi.waitFor(() => expect(glyphs("comment-add")).toEqual([]), settled);
    await executeCommand("workbench.action.toggleEditorCommenting");
    await ext("kept.c.commentingRangeProvider = { provideCommentingRanges: () => { throw new Error('not now') } }");
    await vi.waitFor(() => expect(key("activeEditorHasCommentingRange")).toBe(false), settled);
    await vi.waitFor(() => expect(getOutputChannel(LOG_CHANNEL, "").lines.value.join("\n")).toContain("Cannot ask where comments can be made: Error: not now"), settled);
  });
});

describe("a thread", () => {
  it("begins with a command and gets what is written", async () => {
    await ext(START);
    await vi.waitFor(() => expect(key("activeEditorHasCommentingRange")).toBe(true), settled);
    editor().setSelection({ startLineNumber: 2, startColumn: 1, endLineNumber: 3, endColumn: 3 });
    await executeCommand("workbench.action.addComment");
    const shown = await box();
    expect([textOf(shown.querySelector(".comment-thread-title")), shown.querySelector("textarea")!.placeholder]).toEqual(["Start discussion", "Say it"]);
    // Nothing is written yet, so only one of the two applies.
    expect(all(shown, ".comment-buttons button").map(textOf)).toEqual(["Draft"]);
    const area = write(shown, "**Why** two?");
    await vi.waitFor(() => expect(all(shown, ".comment-buttons button").map(textOf)).toEqual(["Create", "Draft"]), settled);
    area.focus();
    expect(key("commentEditorFocused")).toBe(true);
    await executeCommand("editor.action.submitComment");
    await vi.waitFor(() => expect(all(shown, ".comment")).toHaveLength(1), settled);
    expect(await ext("return seen")).toEqual([["create", "**Why** two?", 1, 2, 0]]);
    expect([textOf(shown.querySelector(".comment-author")), shown.querySelector(".comment-text strong")?.textContent, textOf(shown.querySelector(".comment-thread-title"))]).toEqual(["Ada", "Why", "Participants: Ada"]);
    expect([only().answer.value, key("commentEditorFocused")]).toEqual(["", false]);
    // A button opens the box for an answer.
    button(shown, "Answer").click();
    await vi.waitFor(() => expect(shown.querySelector("textarea")).not.toBeNull(), settled);
    write(shown, "Because.");
    await vi.waitFor(() => expect(all(shown, ".comment-buttons button").map(textOf)).toEqual(["Create"]), settled);
    button(shown, "Create").click();
    await vi.waitFor(() => expect(all(shown, ".comment-text").map(textOf)).toEqual(["Why two?", "Because."]), settled);
    expect(glyphs("comment-mark")).toEqual([[3, 3]]);
    expect(glyphs("comment-add")).toEqual([[1, 2], [4, 4]]);
    // The extension resolves and closes it.
    button(shown, "Close").click();
    await vi.waitFor(() => expect(boxes()).toHaveLength(0), settled);
    expect([only().info.value.resolved, await ext("return seen.at(-1)")]).toEqual([true, ["close", 2]]);
  });

  it("takes the focus in the editor where it began, not in the one beside it", async () => {
    await ext(START);
    const left = editors.activeGroup.value;
    editors.splitGroup(left, "right");
    const right = editors.activeGroup.value;
    await vi.waitFor(() => expect(document.querySelectorAll(".editor-group .monaco-editor")).toHaveLength(2), settled);
    for (const group of [left, right]) {
      editors.focusGroup(group);
      await vi.waitFor(() => expect(key("activeEditorHasCommentingRange")).toBe(true), settled);
      const wanted = editor().getContainerDomNode();
      await executeCommand("workbench.action.addComment");
      await vi.waitFor(() => expect(boxes()).toHaveLength(2), settled);
      await vi.waitFor(() => expect(document.activeElement?.closest(".comment-writer")).toBeTruthy(), settled);
      expect(wanted.contains(document.activeElement)).toBe(true);
      await executeCommand("workbench.action.hideComment");
      await vi.waitFor(() => expect(boxes()).toEqual([]), settled);
    }
    await executeCommand("workbench.action.closeGroup");
    expect(editors.groups.value).toEqual([left]);
  });

  it("goes again if nothing was written", async () => {
    await ext(START);
    await vi.waitFor(() => expect(key("activeEditorHasCommentingRange")).toBe(true), settled);
    editor().setPosition({ lineNumber: 1, column: 1 });
    await executeCommand("workbench.action.addComment");
    const shown = await box();
    shown.querySelector("textarea")!.focus();
    await executeCommand("workbench.action.hideComment");
    await vi.waitFor(() => expect([threads.value, boxes()]).toEqual([[], []]), settled);
    // Not where the extension does not want any.
    editor().setPosition({ lineNumber: 6, column: 1 });
    await executeCommand("workbench.action.addComment");
    expect(threads.value).toEqual([]);
  });

  it("can be for one of several extensions, and about the whole file", async () => {
    await ext(`${START} kept.other = vscode.comments.createCommentController("more", "More"); for (const one of [c, kept.other]) one.commentingRangeProvider = { provideCommentingRanges: () => ({ enableFileComments: true, ranges: [] }) };`);
    await vi.waitFor(() => expect(controllers.value).toHaveLength(2), settled);
    await vi.waitFor(() => expect(key("activeEditorCanCommentOnFile")).toBe(true), settled);
    const begun = executeCommand("twominal.comments.addOnFile");
    await vi.waitFor(() => expect(currentQuickInput.value).toBeDefined(), settled);
    const picker = currentQuickInput.value!;
    expect(picker.items.value.map(({ label }) => label)).toEqual(["Notes", "More"]);
    picker.onAccept(picker.items.value[1]!, { sideways: false });
    await begun;
    await box();
    expect([only().controller.id, only().info.value.range]).toEqual(["more", undefined]);
  });

  it("shows what the extension says of it, and follows the text", async () => {
    await ext(`${START}
      const times = [new Date(Date.now() - 3600_000), undefined];
      const thread = kept.thread = c.createCommentThread(file, new vscode.Range(3, 0, 3, 2), times.map((timestamp, i) => kept.comment(i ? "plain *text*" : new vscode.MarkdownString("a [link](https://example.com)"), { timestamp, label: i ? "Pending" : undefined, author: { name: i ? "Bo" : "Ada", iconPath: i ? vscode.Uri.parse("https://example.com/a.png") : undefined } })));
      thread.label = "A question"; thread.canReply = false; thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;`);
    const shown = await box();
    await vi.waitFor(() => expect(textOf(shown.querySelector(".comment-thread-title"))).toBe("A question"), settled);
    expect(all(shown, ".comment-author").map(textOf)).toEqual(["Ada", "Bo"]);
    expect(all(shown, ".comment-picture").map(textOf)).toEqual(["A", "B"]);
    expect(all(shown, ".comment-time, .comment-label").map(textOf)).toEqual(["1 h ago", "Pending"]);
    expect(shown.querySelector(".comment-answer")).toBeNull();
    // Lines above it move it, and the extension's next word does not move it back.
    editor().getModel()!.applyEdits([{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: "zero\n\n" }]);
    expect(glyphs("comment-mark")).toEqual([[6, 6]]);
    await ext("kept.thread.label = 'Another'");
    await vi.waitFor(() => expect(textOf(shown.querySelector(".comment-thread-title"))).toBe("Another"), settled);
    expect(glyphs("comment-mark")).toEqual([[6, 6]]);
    await ext("kept.thread.range = new vscode.Range(1, 0, 1, 0)");
    await vi.waitFor(() => expect(glyphs("comment-mark")).toEqual([[2, 2]]), settled);
    editor().getModel()!.applyEdits([{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 3, endColumn: 1 }, text: "" }]);
    // Closed by the user, which the extension sees.
    button(shown, "Collapse").click();
    await vi.waitFor(async () => expect(await ext("return kept.thread.collapsibleState")).toBe(0), settled);
    expect(boxes()).toEqual([]);
    await configuration.update("comments.visible", false);
    await vi.waitFor(() => expect(glyphs("comment-mark")).toEqual([]), settled);
  });

  it("is found with the keys", async () => {
    await ext(`${START} kept.threads = [4, 1].map((line) => c.createCommentThread(file, new vscode.Range(line, 0, line, 0), [kept.comment("at " + line)]));`);
    await vi.waitFor(() => expect(key("activeEditorHasComment")).toBe(true), settled);
    await vi.waitFor(() => expect(glyphs("comment-mark")).toHaveLength(2), settled);
    editor().setPosition({ lineNumber: 1, column: 1 });
    const lines: number[] = [];
    for (const step of ["next", "next", "next", "previous"]) {
      await executeCommand(`editor.action.${step}CommentThreadAction`);
      lines.push(editor().getPosition()!.lineNumber);
    }
    expect(lines).toEqual([2, 5, 2, 5]);
    await vi.waitFor(() => expect(boxes()).toHaveLength(2), settled);
    await executeCommand("workbench.action.collapseAllComments");
    await vi.waitFor(() => expect(boxes()).toHaveLength(0), settled);
  });
});

describe("a comment", () => {
  it("is changed in its place", async () => {
    await ext(`${START} kept.thread = c.createCommentThread(file, new vscode.Range(0, 0, 0, 0), [kept.comment(new vscode.MarkdownString("first"), { contextValue: "mine" }), kept.comment("second")]); kept.thread.collapsibleState = 1;`);
    const shown = await box();
    const first = () => all(shown, ".comment")[0]!;
    expect(all(shown, ".comment").map((one) => !!button(one, "Edit"))).toEqual([true, false]);
    button(first(), "Edit").click();
    await vi.waitFor(() => expect(first().querySelector("textarea")?.value).toBe("first"), settled);
    write(first(), "first, better");
    // What else changes leaves alone what is written.
    await ext("kept.thread.comments = [...kept.thread.comments, kept.comment('third')]");
    await vi.waitFor(() => expect(all(shown, ".comment")).toHaveLength(3), settled);
    expect(first().querySelector("textarea")!.value).toBe("first, better");
    button(first(), "Save").click();
    await vi.waitFor(() => expect(textOf(first().querySelector(".comment-text"))).toBe("first, better"), settled);
    expect(await ext("return [seen.at(-1), kept.thread.comments[0].body instanceof vscode.MarkdownString]")).toEqual([["save", "first, better"], true]);
    button(first(), "Edit").click();
    await vi.waitFor(() => expect(first().querySelector("textarea")).not.toBeNull(), settled);
    write(first(), "nothing of this");
    button(first(), "Cancel").click();
    await vi.waitFor(() => expect(textOf(first().querySelector(".comment-text"))).toBe("first, better"), settled);
    // What is not "inline" stands behind one more button.
    button(first(), "More Actions").click();
    await vi.waitFor(() => expect(world.menu?.map(({ text }) => text)).toEqual(["Remove"]), settled);
  });

  it("has reactions", async () => {
    await ext(`${START}
      const reaction = (label, count, authorHasReacted = false) => ({ label, iconPath: "", count, authorHasReacted });
      kept.thread = c.createCommentThread(file, new vscode.Range(0, 0, 0, 0), [kept.comment("nice", { reactions: [reaction("👍", 2), reaction("🎉", 0)] })]); kept.thread.collapsibleState = 1;
      c.reactionHandler = async (comment, one) => { const thread = kept.thread; thread.comments = [{ ...comment, reactions: comment.reactions.map((other) => other.label === one.label ? reaction(one.label, one.count + 1, true) : other) }]; };`);
    const shown = await box();
    const given = () => all(shown, ".comment-reaction").map((one) => [textOf(one), one.getAttribute("aria-pressed")]);
    await vi.waitFor(() => expect(given()).toEqual([["👍 2", "false"]]), settled);
    await vi.waitFor(() => expect((shown.querySelector(".comment-reaction") as HTMLButtonElement).disabled).toBe(false), settled);
    shown.querySelector<HTMLElement>(".comment-reaction")!.click();
    await vi.waitFor(() => expect(given()).toEqual([["👍 3", "true"]]), settled);
    expect(button(shown, "Add Reaction")).toBeDefined();
  });
});

describe("the Comments panel", () => {
  it("lists the threads of all files", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    render(h("div", {}, h(CommentsActions, {}), h(CommentsView, {})), root);
    await ext(`${START}
      const other = vscode.Uri.file(args.folder + "/b.txt");
      const at = (uri, line, ...comments) => c.createCommentThread(uri, new vscode.Range(line, 0, line, 0), comments);
      kept.threads = [at(other, 0, kept.comment("in b")), at(file, 2, kept.comment("later\\nmore"), kept.comment("yes", { author: { name: "Bo" } })), at(file, 0, kept.comment("early"))];
      kept.threads[2].state = vscode.CommentThreadState.Resolved;`);
    const rows = () => all(root, ".tree-row").sort((a, b) => parseInt(a.style.top) - parseInt(b.style.top)).map((row) => [row.querySelector(".tree-label")!.firstChild!.textContent, textOf(row.querySelector(".tree-description"))]);
    await vi.waitFor(() => expect(rows()).toEqual([["a.txt", ""], ["Ada: early", "[Ln 1] · resolved"], ["Ada: later", "[Ln 3] · 1 reply, the last by Bo"], ["b.txt", ""], ["Ada: in b", "[Ln 1]"]]), settled);
    expect(panelViews.value.find(({ id }) => id === "workbench.panel.comments")!.badge!()).toBe(2);
    button(root, "Show Only Unresolved Comments").click();
    await vi.waitFor(() => expect(rows().map(([label]) => label)).toEqual(["a.txt", "Ada: later", "b.txt", "Ada: in b"]), settled);
    // Enter goes there, and opens it.
    const row = all(root, ".tree-row").find((one) => textOf(one).includes("in b"))!;
    row.click();
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await vi.waitFor(() => expect(editor().getModel()!.uri.fsPath).toBe(join(folder, "b.txt")), settled);
    expect(textOf((await box()).querySelector(".comment-text"))).toBe("in b");
    render(null, root);
    root.remove();
  });

  it("shows a comment in Markdown as plain text", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    render(h(CommentsView, {}), root);
    const texts = ["Why `List<T>`? It is **slower** than [this](https://example.com):\n\n```js\nfor (;;) {}\n```", "## Title\n\nand more", "- a & b\n- c"];
    await ext(`${START}
      kept.threads = ${JSON.stringify(texts)}.map((text, line) => c.createCommentThread(file, new vscode.Range(line, 0, line, 0), [kept.comment(new vscode.MarkdownString(text))]));`);
    const rows = () => all(root, ".tree-row").sort((a, b) => parseInt(a.style.top) - parseInt(b.style.top)).map((row) => row.querySelector(".tree-label")!.firstChild!.textContent);
    await vi.waitFor(() => expect(rows()).toEqual(["a.txt", "Ada: Why List<T>? It is slower than this:", "Ada: Title", "Ada: a & b"]), settled);
    render(null, root);
    root.remove();
  });
});
