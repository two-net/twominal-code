// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// What extensions know about a language, in the window's editors (SRS EXT-6):
// the real host asks for it, and Monaco, the editor's commands and other
// extensions get it.

import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStringDataTransferItem, VSDataTransfer } from "monaco-editor/base/common/dataTransfer";
import { TokenizationRegistry } from "monaco-editor/editor/common/languages";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { callHierarchy, languageFeatures } from "../../../editor-core/languageFeatures";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { editors } from "../../editor/editors";
import { monacoOverrides } from "../../editor/monacoBridge";
import { notificationList } from "../../notifications/notifications";
import { workspaceSymbols } from "../../quickinput/editorQuickAccess";
import { currentQuickInput } from "../../quickinput/quickinput";
import { statusbarItems } from "../../statusbar/statusbar";
import { semanticColors } from "../../themes/semanticColors";
import { activeTheme } from "../../themes/themeService";

let home: string;
let folder: string;
let opened: TestWindow;

/** Runs a piece of JavaScript in the extension, and gives what it returns, as JSON has it there. */
const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, args)) as string) as T;
const path = (name: string) => join(folder, name);
const never = () => new monaco.CancellationTokenSource().token;

const TEXT = "alpha beta\nbeta gamma\n#ff0000 see https://x.org\n";
/** Opens a file with a text of its own, which each test can change. */
async function show(name: string, text = TEXT) {
  await writeFiles(folder, { [name]: text });
  await editors.openFile(path(name));
  const editor = await vi.waitFor(() => {
    const found = editors.activeCodeEditor();
    expect(found?.getModel()?.uri.fsPath).toBe(path(name));
    return found!;
  });
  const model = editor.getModel()!;
  return { editor, model, uri: model.uri };
}
/** Registers something in the extension, which the next test is rid of. */
const provide = (body: string, args: object = {}) => ext(`const { languages: l } = vscode; const at = (a, b, c, d) => new vscode.Range(a, b, c, d); const uri = (n) => vscode.Uri.file(args.folder + "/" + n); (kept.own ??= []).push(...[${body}].flat());`, { folder, ...args });
/** Asks as an extension does. */
const ask = <T = unknown>(command: string, name: string, more = ""): Promise<T> => ext<T>(`return await vscode.commands.executeCommand(${JSON.stringify(command)}, vscode.Uri.file(args.path)${more && `, ${more}`})`, { path: path(name) });
const POSITION = "new vscode.Position(0, 7)";

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-languages-")));
  folder = join(home, "project");
  await writeFiles(folder, { "a.demo": TEXT });
  const manifest = { activationEvents: ["*"], displayName: "One", capabilities: { untrustedWorkspaces: { supported: true } }, contributes: { languages: [{ id: "demo", extensions: [".demo"], aliases: ["Demo"] }] } };
  const { path: one } = await makeExtension(join(home, "extensions"), "one", { manifest, files: { "extension.js": RUNNER } });
  const second = `const vscode = require("vscode"); exports.activate = () => vscode.languages.registerDocumentFormattingEditProvider("twice", { provideDocumentFormattingEdits: () => [vscode.TextEdit.insert(new vscode.Position(0, 0), "two ")] });`;
  const { path: two } = await makeExtension(join(home, "extensions"), "two", { manifest: { ...manifest, displayName: "Two", contributes: { languages: [{ id: "twice", extensions: [".twice"], aliases: ["Twice"] }] } }, files: { "extension.js": second } });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(one), await installedIn(two)], launch: launchHost });
  await vi.waitFor(async () => expect(await ext("return 1")).toBe(1), { timeout: 20_000, interval: 100 });
}, 40_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  world.dialogs.length = world.answers.length = world.opened.length = 0;
  await ext("(kept.own ?? []).splice(0).forEach((one) => one.dispose()); seen.length = 0;");
});

describe("providers", () => {
  it("complete, and resolve what is chosen", async () => {
    const { model } = await show("c.demo");
    await provide(
      `l.registerCompletionItemProvider({ language: "demo", scheme: "file" }, {
        provideCompletionItems: (d, p, t, c) => {
          seen.push([d.getText(d.getWordRangeAtPosition(p)), c.triggerKind, c.triggerCharacter]);
          const one = new vscode.CompletionItem("one", vscode.CompletionItemKind.Function);
          one.command = { command: "run", title: "Go", arguments: [uri("a")] };
          const two = new vscode.CompletionItem({ label: "two", detail: "()", description: "here" }, vscode.CompletionItemKind.Keyword);
          two.insertText = new vscode.SnippetString("two($1)"); two.range = { inserting: at(0, 6, 0, 7), replacing: at(0, 6, 0, 10) }; two.tags = [1]; two.preselect = true;
          return new vscode.CompletionList([one, two], true);
        },
        resolveCompletionItem: (item) => { item.documentation = new vscode.MarkdownString("**doc** of " + (item.label.label ?? item.label)); return item; },
      }, ".")`,
    );
    const [provider] = languageFeatures().completionProvider.ordered(model);
    expect(provider!.triggerCharacters).toEqual(["."]);
    const list = (await provider!.provideCompletionItems(model, new monaco.Position(1, 8), { triggerKind: 1, triggerCharacter: "." }, never()))!;
    expect(await ext("return seen")).toEqual([["beta", 1, "."]]);
    expect(list.incomplete).toBe(true);
    const [one, two] = list.suggestions;
    expect(one).toMatchObject({ label: "one", insertText: "one", kind: monaco.languages.CompletionItemKind.Function, range: { insert: { startColumn: 7, endColumn: 8 }, replace: { startColumn: 7, endColumn: 11 } } });
    expect(two).toMatchObject({ label: { label: "two", detail: "()", description: "here" }, insertText: "two($1)", insertTextRules: 4, preselect: true, tags: [1], range: { insert: { endColumn: 8 }, replace: { endColumn: 11 } } });
    const full = (await provider!.resolveCompletionItem!(one!, never()))!;
    expect(full).toMatchObject({ label: "one", documentation: { value: "**doc** of one" }, range: one!.range });
    // A command keeps its arguments, as the objects that they are.
    await ext(`kept.run = vscode.commands.registerCommand("got", (u) => seen.push(u instanceof vscode.Uri && u.path.endsWith("/a"))); seen.length = 0;`);
    await ext(`kept.own.push(l.registerCompletionItemProvider("demo", { provideCompletionItems: () => [Object.assign(new vscode.CompletionItem("x"), { command: { command: "got", title: "", arguments: [vscode.Uri.file("/a")] } })] }))`.replace("l.", "vscode.languages."));
    const other = languageFeatures().completionProvider.ordered(model).find((each) => each !== provider)!;
    const { command } = (await other.provideCompletionItems(model, new monaco.Position(1, 8), { triggerKind: 0 }, never()))!.suggestions[0]!;
    await executeCommand(command!.id, ...(command!.arguments ?? []));
    expect(await ext("return seen")).toEqual([true]);
    list.dispose?.();
    expect(await ask("vscode.executeCompletionItemProvider", "c.demo", POSITION)).toMatchObject({ isIncomplete: true, items: [{ label: "one" }, { label: { label: "two" }, insertText: { value: "two($1)" }, kind: 13 }, { label: "x" }] });
  });

  it("say what something is, and where it is used", async () => {
    await show("h.demo");
    await provide(
      `l.registerHoverProvider("demo", { provideHover: (d, p) => new vscode.Hover([new vscode.MarkdownString("*here*"), { language: "js", value: "1" }], d.getWordRangeAtPosition(p)) }),
       l.registerDefinitionProvider("demo", { provideDefinition: () => new vscode.Location(uri("a.demo"), new vscode.Position(1, 0)) }),
       l.registerTypeDefinitionProvider("demo", { provideTypeDefinition: () => [{ targetUri: uri("a.demo"), targetRange: at(0, 0, 1, 0), targetSelectionRange: at(0, 6, 0, 10), originSelectionRange: at(0, 6, 0, 10) }] }),
       l.registerDeclarationProvider("demo", { provideDeclaration: () => undefined }),
       l.registerImplementationProvider("demo", { provideImplementation: () => { throw new Error("no"); } }),
       l.registerReferenceProvider("demo", { provideReferences: (d, p, c) => [new vscode.Location(d.uri, at(0, 6, 0, 10)), new vscode.Location(d.uri, at(1, 0, 1, 4))] }),
       l.registerDocumentHighlightProvider("demo", { provideDocumentHighlights: () => [new vscode.DocumentHighlight(at(0, 6, 0, 10), 2)] })`,
    );
    expect(await ask("vscode.executeHoverProvider", "h.demo", POSITION)).toEqual([{ contents: [expect.objectContaining({ value: "*here*" }), expect.objectContaining({ value: "\n```js\n1\n```\n" })], range: [{ line: 0, character: 6 }, { line: 0, character: 10 }] }]);
    const where = [{ line: 1, character: 0 }, { line: 1, character: 0 }];
    expect(await ask("vscode.executeDefinitionProvider", "h.demo", POSITION)).toEqual([expect.objectContaining({ range: where, uri: expect.objectContaining({ path: path("a.demo") }) })]);
    expect(await ask("vscode.executeTypeDefinitionProvider", "h.demo", POSITION)).toEqual([expect.objectContaining({ targetSelectionRange: [{ line: 0, character: 6 }, { line: 0, character: 10 }] })]);
    expect(await ask("vscode.executeDeclarationProvider", "h.demo", POSITION)).toEqual([]);
    expect(await ask("vscode.executeImplementationProvider", "h.demo", POSITION)).toEqual([]);
    expect(await ask<unknown[]>("vscode.executeReferenceProvider", "h.demo", POSITION)).toHaveLength(2);
    expect(await ask("vscode.executeDocumentHighlights", "h.demo", POSITION)).toEqual([{ range: [{ line: 0, character: 6 }, { line: 0, character: 10 }], kind: 2 }]);
  });

  it("outline a text and the folder", async () => {
    await show("o.demo");
    await provide(
      `l.registerDocumentSymbolProvider("demo", { provideDocumentSymbols: () => { const s = new vscode.DocumentSymbol("A", "d", vscode.SymbolKind.Class, at(0, 0, 1, 5), at(0, 0, 0, 5)); s.children = [new vscode.DocumentSymbol("b", "", vscode.SymbolKind.Method, at(1, 0, 1, 4), at(1, 0, 1, 4))]; return [s]; } }, { label: "Demo" }),
       l.registerWorkspaceSymbolProvider({ provideWorkspaceSymbols: (q) => [new vscode.SymbolInformation("Zeta" + q, vscode.SymbolKind.Enum, "In", new vscode.Location(uri("a.demo"), at(1, 0, 1, 4)))], resolveWorkspaceSymbol: (s) => s }),
       l.registerFoldingRangeProvider("demo", { provideFoldingRanges: () => [new vscode.FoldingRange(0, 1, vscode.FoldingRangeKind.Region)] }),
       l.registerSelectionRangeProvider("demo", { provideSelectionRanges: (d, ps) => ps.map((p) => new vscode.SelectionRange(d.getWordRangeAtPosition(p), new vscode.SelectionRange(at(0, 0, 0, 10)))) })`,
    );
    expect(await ask("vscode.executeDocumentSymbolProvider", "o.demo")).toMatchObject([{ name: "A", detail: "d", kind: 4, children: [{ name: "b", kind: 5 }] }]);
    expect(await ask("vscode.executeFoldingRangeProvider", "o.demo")).toMatchObject([{ start: 0, end: 1, kind: 3 }]);
    expect(await ask("vscode.executeSelectionRangeProvider", "o.demo", `[${POSITION}]`)).toMatchObject([{ range: [{ character: 6 }, { character: 10 }], parent: { range: [{ character: 0 }, { character: 10 }] } }]);
    const found = (await workspaceSymbols("X")).find(({ name }) => name === "ZetaX")!;
    expect(found).toMatchObject({ container: "In", range: { startLineNumber: 2, startColumn: 1 } });
    expect(found.uri.fsPath).toBe(path("a.demo"));
    expect(await ext(`return (await vscode.commands.executeCommand("vscode.executeWorkspaceSymbolProvider", "X")).filter((s) => s.name === "ZetaX").map((s) => [s.containerName, s.kind])`)).toEqual([["In", 9]]);
  });

  it("help while writing", async () => {
    const { model } = await show("w.demo");
    await provide(
      `l.registerSignatureHelpProvider("demo", { provideSignatureHelp: (d, p, t, c) => { seen.push([c.triggerKind, c.triggerCharacter, c.isRetrigger]); const s = new vscode.SignatureInformation("f(a, b)", "doc"); s.parameters = [new vscode.ParameterInformation("a"), new vscode.ParameterInformation([5, 6], new vscode.MarkdownString("b!"))]; const h = new vscode.SignatureHelp(); h.signatures = [s]; h.activeSignature = 0; h.activeParameter = 1; return h; } }, "(", ","),
       l.registerInlayHintsProvider("demo", { onDidChangeInlayHints: (kept.hints = new vscode.EventEmitter()).event, provideInlayHints: () => [Object.assign(new vscode.InlayHint(new vscode.Position(0, 5), ": T", vscode.InlayHintKind.Type), { paddingLeft: true })], resolveInlayHint: (h) => { h.tooltip = "late"; return h; } }),
       l.registerCodeLensProvider("demo", { provideCodeLenses: () => [new vscode.CodeLens(at(0, 0, 0, 5))], resolveCodeLens: (c) => { c.command = { command: "run", title: "2 uses" }; return c; } }),
       l.registerInlineCompletionItemProvider("demo", { provideInlineCompletionItems: () => [new vscode.InlineCompletionItem("ghost", at(0, 5, 0, 5))] }),
       l.registerLinkedEditingRangeProvider("demo", { provideLinkedEditingRanges: () => new vscode.LinkedEditingRanges([at(0, 6, 0, 10), at(1, 0, 1, 4)], /\\w+/) }),
       l.registerDocumentLinkProvider("demo", { provideDocumentLinks: () => [new vscode.DocumentLink(at(0, 0, 0, 5))], resolveDocumentLink: (k) => { k.target = vscode.Uri.parse("https://a.org/b"); return k; } }),
       l.registerColorProvider("demo", { provideDocumentColors: () => [new vscode.ColorInformation(at(2, 0, 2, 7), new vscode.Color(1, 0, 0, 1))], provideColorPresentations: (c, { range }) => [Object.assign(new vscode.ColorPresentation("red"), { textEdit: vscode.TextEdit.replace(range, "red") })] })`,
    );
    expect(await ask("vscode.executeSignatureHelpProvider", "w.demo", `${POSITION}, "("`)).toMatchObject({ signatures: [{ label: "f(a, b)", documentation: "doc", parameters: [{ label: "a" }, { label: [5, 6] }] }], activeParameter: 1 });
    expect(await ext("return seen")).toEqual([[1, "(", false]]);
    expect(await ask("vscode.executeInlayHintProvider", "w.demo", "new vscode.Range(0, 0, 2, 0)")).toMatchObject([{ label: ": T", kind: 1, paddingLeft: true, position: { line: 0, character: 5 } }]);
    expect(await ask("vscode.executeCodeLensProvider", "w.demo", "1")).toMatchObject([{ command: { title: "2 uses" } }]);
    expect(await ask("vscode.executeDocumentColorProvider", "w.demo")).toMatchObject([{ color: { red: 1, green: 0 } }]);
    expect(await ext(`return await vscode.commands.executeCommand("vscode.executeColorPresentationProvider", new vscode.Color(1, 0, 0, 1), { uri: vscode.Uri.file(args.path), range: new vscode.Range(2, 0, 2, 7) })`, { path: path("w.demo") })).toMatchObject([{ label: "red", textEdit: { newText: "red" } }]);
    const features = languageFeatures();
    // Monaco's own looks for links in a worker, which is not there in a test.
    const [link] = (await features.linkProvider.ordered(model)[0]!.provideLinks(model, never()))!.links;
    expect(link!.url).toBeUndefined();
    expect(String((await features.linkProvider.ordered(model)[0]!.resolveLink!(link!, never()))!.url)).toBe("https://a.org/b");
    expect(await features.linkedEditingRangeProvider.ordered(model)[0]!.provideLinkedEditingRanges(model, new monaco.Position(1, 8), never())).toMatchObject({ ranges: [{ startLineNumber: 1 }, { startLineNumber: 2 }], wordPattern: /\w+/ });
    const ghost = await features.inlineCompletionsProvider.ordered(model)[0]!.provideInlineCompletions(model, new monaco.Position(1, 6), { triggerKind: 0, selectedSuggestionInfo: undefined } as never, never());
    expect(ghost!.items).toMatchObject([{ insertText: "ghost", range: { startColumn: 6 } }]);
    const [hints] = features.inlayHintsProvider.ordered(model);
    const changed = vi.fn();
    const listener = hints!.onDidChangeInlayHints!(changed);
    await ext("kept.hints.fire()");
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    listener.dispose();
    const given = (await hints!.provideInlayHints(model, model.getFullModelRange(), never()))!;
    expect(await hints!.resolveInlayHint!(given.hints[0]!, never())).toMatchObject({ label: ": T", tooltip: "late" });
  });

  it("colour by meaning, and send only what changed", async () => {
    const { model } = await show("s.demo");
    await provide(
      `l.registerDocumentSemanticTokensProvider("demo", {
         provideDocumentSemanticTokens: () => { const b = new vscode.SemanticTokensBuilder(new vscode.SemanticTokensLegend(["variable", "function"], ["static"])); b.push(at(0, 0, 0, 5), "function", ["static"]); b.push(at(1, 0, 1, 4), "variable"); return Object.assign(b.build("r1")); },
         provideDocumentSemanticTokensEdits: (d, last) => { seen.push(last); return new vscode.SemanticTokensEdits([new vscode.SemanticTokensEdit(2, 1, new Uint32Array([4]))], "r2"); },
       }, new vscode.SemanticTokensLegend(["variable", "function"], ["static"]))`,
    );
    const [provider] = languageFeatures().documentSemanticTokensProvider.ordered(model);
    expect(provider!.getLegend()).toEqual({ tokenTypes: ["variable", "function"], tokenModifiers: ["static"] });
    const first = (await provider!.provideDocumentSemanticTokens(model, null, never())) as monaco.languages.SemanticTokens;
    expect([...first.data]).toEqual([0, 0, 5, 1, 1, 1, 0, 4, 0, 0]);
    const next = (await provider!.provideDocumentSemanticTokens(model, first.resultId!, never())) as monaco.languages.SemanticTokensEdits;
    expect(next).toMatchObject({ resultId: expect.any(String), edits: [{ start: 2, deleteCount: 1 }] });
    expect([...next.edits[0]!.data!]).toEqual([4]);
    expect(await ext("return seen")).toEqual(["r1"]);
    // The theme's colour for a function, in the table that Monaco draws with.
    await vi.waitFor(() => expect((model as unknown as { tokenization: { hasCompleteSemanticTokens(): boolean } }).tokenization.hasCompleteSemanticTokens()).toBe(true), { timeout: 4000 });
    const { styleOf } = semanticColors(activeTheme.value, "#000000");
    const drawn = (lineNumber: number) => (model as unknown as { tokenization: { getLineTokens(line: number): { getForeground(i: number): number } } }).tokenization.getLineTokens(lineNumber).getForeground(0);
    const table = TokenizationRegistry.getColorMap()!;
    expect(String(table[drawn(1)])).toBe(styleOf("function", ["static"], "demo")!.foreground);
    expect(String(table[drawn(2)])).toBe(styleOf("variable", [], "demo")!.foreground);
    expect(await ask("vscode.provideDocumentSemanticTokensLegend", "s.demo")).toEqual({ tokenTypes: ["variable", "function"], tokenModifiers: ["static"] });
    expect(Object.values(await ext<object>(`return [...(await vscode.commands.executeCommand("vscode.provideDocumentSemanticTokens", vscode.Uri.file(args.path))).data]`, { path: path("s.demo") }))).toEqual([0, 0, 5, 1, 1, 1, 0, 4, 0, 0]);
  });

  it("show who calls whom", async () => {
    const { model } = await show("g.demo");
    await provide(
      `l.registerCallHierarchyProvider("demo", {
         prepareCallHierarchy: (d) => new vscode.CallHierarchyItem(vscode.SymbolKind.Function, "beta", "x", d.uri, at(0, 6, 0, 10), at(0, 6, 0, 10)),
         provideCallHierarchyIncomingCalls: (item) => { seen.push(item.name); return [new vscode.CallHierarchyIncomingCall(new vscode.CallHierarchyItem(vscode.SymbolKind.Function, "alpha", "", item.uri, at(0, 0, 0, 5), at(0, 0, 0, 5)), [at(0, 6, 0, 10)])]; },
         provideCallHierarchyOutgoingCalls: () => [],
       })`,
    );
    const [provider] = callHierarchy.ordered(model);
    const [item] = await provider!.prepare(model, new monaco.Position(1, 8), never());
    expect(item).toMatchObject({ name: "beta", detail: "x", selection: { startColumn: 7 } });
    const links = await provider!.links(item!, "incoming", never());
    expect(links).toMatchObject([{ item: { name: "alpha" }, calls: [{ startColumn: 7 }] }]);
    expect(await provider!.links(links[0]!.item, "incoming", never())).toHaveLength(1);
    expect(await ext("return seen")).toEqual(["beta", "alpha"]);
    expect(await ext(`const [i] = await vscode.commands.executeCommand("vscode.prepareCallHierarchy", vscode.Uri.file(args.path), new vscode.Position(0, 7)); return (await vscode.commands.executeCommand("vscode.provideIncomingCalls", i)).map((c) => c.from.name)`, { path: path("g.demo") })).toEqual(["alpha"]);
  });

  it("change what is dropped and pasted", async () => {
    const { model } = await show("p.demo");
    await provide(
      `l.registerDocumentDropEditProvider("demo", { provideDocumentDropEdits: async (d, p, t) => { const item = t.get("text/plain"); seen.push(await item.asString()); return new vscode.DocumentDropEdit("dropped", "Drop it"); } }, { dropMimeTypes: ["text/plain"] }),
       l.registerDocumentPasteEditProvider("demo", {
         prepareDocumentPaste: (d, r, t) => { t.set("x/y", new vscode.DataTransferItem("copied " + d.getText(r[0]))); },
         provideDocumentPasteEdits: async (d, r, t) => [new vscode.DocumentPasteEdit(new vscode.SnippetString((await t.get("x/y").asString()) + "$0"), "Paste it", vscode.DocumentDropOrPasteEditKind.Text)],
       }, { providedPasteEditKinds: [vscode.DocumentDropOrPasteEditKind.Text], copyMimeTypes: ["x/y"], pasteMimeTypes: ["x/y"] })`,
    );
    const transfer = new VSDataTransfer();
    transfer.append("text/plain", createStringDataTransferItem("hello"));
    const features = languageFeatures();
    const dropped = await features.documentDropEditProvider.ordered(model).find(({ dropMimeTypes }) => dropMimeTypes?.includes("text/plain"))!.provideDocumentDropEdits(model, new monaco.Position(1, 1), transfer, never());
    expect(dropped!.edits).toMatchObject([{ title: "Drop it", insertText: "dropped" }]);
    expect(await ext("return seen")).toEqual(["hello"]);
    const paste = features.documentPasteEditProvider.ordered(model).find(({ pasteMimeTypes }) => pasteMimeTypes.includes("x/y"))!;
    const ranges = [new monaco.Range(1, 1, 1, 6)];
    const copied = (await paste.prepareDocumentPaste!(model, ranges, transfer, never()))!;
    expect(await Promise.all([...copied].map(async ([type, item]) => [type, await item.asString()]))).toEqual([["x/y", "copied alpha"]]);
    const pasted = await paste.provideDocumentPasteEdits!(model, ranges, copied, { triggerKind: 0 }, never());
    expect(pasted!.edits).toMatchObject([{ title: "Paste it", insertText: { snippet: "copied alpha$0" } }]);
    pasted!.dispose();
  });

  it("go, and leave nothing behind", async () => {
    const { model } = await show("z.demo");
    await provide(`l.registerHoverProvider({ pattern: new vscode.RelativePattern(args.folder, "z.*") }, { provideHover: () => new vscode.Hover("x") })`);
    expect(languageFeatures().hoverProvider.has(model)).toBe(true);
    await ext("kept.own.splice(0).forEach((one) => one.dispose())");
    await vi.waitFor(() => expect(languageFeatures().hoverProvider.has(model)).toBe(false));
  });
});

describe("edits", () => {
  it("rename in files that are not open, undone in one step", async () => {
    await writeFiles(folder, { "other.demo": "use beta\n" });
    const { editor, model, uri } = await show("r.demo");
    await provide(
      `l.registerRenameProvider("demo", {
         prepareRename: (d, p) => { const range = d.getWordRangeAtPosition(p); if (d.getText(range) === "alpha") throw new Error("Not this one."); return range; },
         provideRenameEdits: (d, p, name) => { const e = new vscode.WorkspaceEdit(); e.replace(d.uri, at(0, 6, 0, 10), name); e.replace(d.uri, at(1, 0, 1, 4), name); e.replace(uri("other.demo"), at(0, 4, 0, 8), name); return e; },
       })`,
    );
    expect(await ask("vscode.prepareRename", "r.demo", POSITION)).toMatchObject({ placeholder: "beta" });
    await expect(ask("vscode.prepareRename", "r.demo", "new vscode.Position(0, 1)")).rejects.toThrow("Not this one.");
    const [provider] = languageFeatures().renameProvider.ordered(model);
    const edit = await provider!.provideRenameEdits(model, new monaco.Position(1, 8), "delta", never());
    const result = await monacoOverrides.IWorkspaceEditService.apply(edit!, { editor, label: "Renaming", respectAutoSaveConfig: true });
    expect(result).toEqual({ isApplied: true, ariaSummary: "Made 3 edits in 2 files" });
    // A refactoring is saved where nothing else was unsaved.
    expect(await readFile(path("r.demo"), "utf8")).toBe(TEXT.replaceAll("beta", "delta"));
    expect(await readFile(path("other.demo"), "utf8")).toBe("use delta\n");
    world.answers.push("Undo in 2 Files");
    await model.undo();
    expect(model.getValue()).toBe(TEXT);
    expect(textFiles.byUri(uri.with({ path: path("other.demo") }).toString())!.model.getValue()).toBe("use beta\n");
    await textFiles.saveAll();
  });

  it("open another file for a definition, and keep the one it started from", async () => {
    const { editor } = await show("d.demo");
    await provide(`l.registerDefinitionProvider("demo", { provideDefinition: () => new vscode.Location(uri("target.demo"), at(1, 0, 1, 4)) })`);
    await writeFiles(folder, { "target.demo": TEXT });
    editor.setPosition({ lineNumber: 1, column: 8 });
    await executeCommand("editor.action.revealDefinition");
    await vi.waitFor(() => expect(editors.activeCodeEditor()!.getModel()!.uri.fsPath).toBe(path("target.demo")));
    expect(editors.activeCodeEditor()!.getPosition()).toMatchObject({ lineNumber: 2 });
    expect(editors.activeGroup.peek().editors.peek().map(({ input }) => input.id.slice(input.id.lastIndexOf("/") + 1))).toEqual(expect.arrayContaining(["d.demo", "target.demo"]));
  });

  it("fix and format what is saved, as the settings say", async () => {
    const { model } = await show("f.demo", "x\n");
    await provide(
      `l.registerCodeActionsProvider("demo", { provideCodeActions: (d, r, c) => {
         seen.push(c.only?.value);
         const make = (kind, text) => { const a = new vscode.CodeAction(text, kind); a.edit = new vscode.WorkspaceEdit(); a.edit.insert(d.uri, new vscode.Position(0, 0), text + " "); return a; };
         return [make(vscode.CodeActionKind.SourceFixAll.append("demo"), "fixed"), make(vscode.CodeActionKind.SourceOrganizeImports, "sorted"), make(vscode.CodeActionKind.QuickFix, "quick")];
       } }, { providedCodeActionKinds: [vscode.CodeActionKind.Source, vscode.CodeActionKind.QuickFix] }),
       l.registerDocumentFormattingEditProvider("demo", { provideDocumentFormattingEdits: (d, o) => [vscode.TextEdit.insert(new vscode.Position(0, 0), o.tabSize + "! ")] })`,
    );
    await configuration.update("editor.codeActionsOnSave", { "source.organizeImports": "explicit", "source.fixAll": true });
    await configuration.update("editor.formatOnSave", true);
    model.pushEditOperations([], [{ range: new monaco.Range(1, 2, 1, 2), text: "y" }], () => null);
    await textFiles.saveAll();
    expect(await readFile(path("f.demo"), "utf8")).toBe("4! sorted fixed xy\n");
    // The light bulb asks for those of any kind.
    expect(await ext("return seen.filter((kind) => kind)")).toEqual(["source.fixAll", "source.organizeImports"]);
    await configuration.update("editor.codeActionsOnSave", undefined);
    await configuration.update("editor.formatOnSave", undefined);
    expect(await ask("vscode.executeCodeActionProvider", "f.demo", "new vscode.Range(0, 0, 0, 1), 'quickfix'")).toMatchObject([{ title: "quick", kind: { value: "quickfix" } }]);
    expect(await ask("vscode.executeFormatDocumentProvider", "f.demo", "{ tabSize: 3, insertSpaces: true }")).toMatchObject([{ newText: "3! " }]);
  });

  it("ask once which of two extensions formats a language", async () => {
    const { editor, model } = await show("t.twice", "text\n");
    await provide(`l.registerDocumentFormattingEditProvider("twice", { provideDocumentFormattingEdits: () => [vscode.TextEdit.insert(new vscode.Position(0, 0), "one ")] })`);
    const formatting = editor.getAction("editor.action.formatDocument")!.run();
    const asked = await vi.waitFor(() => {
      expect(currentQuickInput.value).toBeTruthy();
      return currentQuickInput.value!;
    });
    expect(asked.placeholder).toBe("Select a default formatter for 'Twice' files");
    const items = asked.items.value;
    expect(items.map(({ label }) => label).sort()).toEqual(["One", "Two"]);
    asked.onAccept(items.find(({ label }) => label === "Two")!, { sideways: false });
    await formatting;
    expect(model.getValue()).toBe("two text\n");
    expect(configuration.get("editor.defaultFormatter", { language: "twice" })).toBe("test.two");
    await editor.getAction("editor.action.formatDocument")!.run();
    expect(model.getValue()).toBe("two two text\n");
  });
});

describe("problems and status", () => {
  it("of extensions show in the editor, and extensions see everyone's", async () => {
    const { uri } = await show("m.demo");
    await provide(
      `(() => { const c = kept.problems = l.createDiagnosticCollection("demo"); const d = new vscode.Diagnostic(at(0, 6, 0, 10), "wrong", vscode.DiagnosticSeverity.Warning); d.code = { value: "E1", target: vscode.Uri.parse("https://x.org/E1") }; d.source = "demo"; d.tags = [1]; c.set(uri("m.demo"), [d]); return c; })(),
       l.onDidChangeDiagnostics((e) => seen.push(e.uris.map((u) => u.path.split("/").pop())))`,
    );
    await vi.waitFor(() => expect(monaco.editor.getModelMarkers({ resource: uri })).toMatchObject([{ message: "wrong", severity: 4, startColumn: 7, endColumn: 11, source: "demo", tags: [1], code: { value: "E1" } }]));
    monaco.editor.setModelMarkers(monaco.editor.getModel(uri)!, "task", [{ severity: 8, message: "task", startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }]);
    await vi.waitFor(async () => expect(await ext(`return vscode.languages.getDiagnostics(vscode.Uri.file(args.path)).map((d) => [d.message, d.severity])`, { path: path("m.demo") })).toEqual([["wrong", 1], ["task", 0]]));
    expect(await ext("return seen")).toContainEqual(["m.demo"]);
    await ext("kept.problems.clear()");
    await vi.waitFor(() => expect(monaco.editor.getModelMarkers({ resource: uri })).toMatchObject([{ message: "task" }]));
    // Extensions go through this without looking whether there is a list.
    expect(await ext(`return [...kept.problems.get(vscode.Uri.file(args.path))]`, { path: path("m.demo") })).toEqual([]);
  });

  it("shows what an extension says about the language", async () => {
    await show("l.demo");
    await provide(`(() => { const s = l.createLanguageStatusItem("version", { language: "demo" }); s.name = "Demo Version"; s.text = "$(check) 5.4"; s.detail = "from here"; s.severity = 1; return s; })()`);
    const item = () => statusbarItems.value.find(({ id }) => id === "status.languageStatus");
    await vi.waitFor(() => expect(item()).toMatchObject({ kind: "warning", tooltip: "Demo Version: 5.4: from here" }));
    await show("l.txt");
    await vi.waitFor(() => expect(item()).toBeUndefined());
  });

  it("takes word patterns and brackets of a language", async () => {
    const { model } = await show("k.demo", "one-two three");
    await provide(`l.setLanguageConfiguration("demo", { wordPattern: /[\\w-]+/ })`);
    await vi.waitFor(() => expect(model.getWordAtPosition({ lineNumber: 1, column: 2 })?.word).toBe("one-two"));
    await vi.waitFor(async () => expect(await ext(`const d = await vscode.workspace.openTextDocument(vscode.Uri.file(args.path)); return d.getText(d.getWordRangeAtPosition(new vscode.Position(0, 1)))`, { path: path("k.demo") })).toBe("one-two"));
  });
});

describe("what is wrong in an extension", () => {
  it("stops nobody else, and is not shown to the user", async () => {
    const { model } = await show("e.demo");
    const before = notificationList.value.length;
    await provide(`l.registerHoverProvider("demo", { provideHover: () => { throw new Error("broken"); } }), l.registerHoverProvider("demo", { provideHover: () => new vscode.Hover("fine") }), l.registerHoverProvider("demo", { provideHover: () => 5 })`);
    expect(await ask("vscode.executeHoverProvider", "e.demo", POSITION)).toMatchObject([{ contents: [{ value: "fine" }] }]);
    expect(notificationList.value.length).toBe(before);
    expect(model.isDisposed()).toBe(false);
  });
});
