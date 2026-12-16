// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// VS Code's own extensions for JSON, CSS, HTML, TypeScript, Markdown and Emmet,
// as they come with the app. `npm run resources` builds them; without them there is nothing to
// check here.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { languageFeatures } from "../../../editor-core/languageFeatures";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import { closeEntries } from "../../editor/editorActions";
import { editors, inputName } from "../../editor/editors";
import { executeCommand } from "../../commands";
import { monacoServices } from "../../../editor-core/monacoServices";
import { setJsonSchema, startJsonSchemas } from "../../jsonSchemas";
import { outputChannels } from "../../output/output";
import { extensionCatalog } from "../extensionsService";

const ROOT = join(process.cwd(), "src-tauri/resources/extensions");
const NAMES = ["json-language-features", "css-language-features", "html-language-features", "typescript-language-features", "markdown-language-features", "markdown-math", "emmet"];
const settled = { timeout: 20_000, interval: 50 };
let home: string;
let folder: string;
let opened: TestWindow;

const run = <T>(body: string, args?: unknown) => opened.run("run", body, args) as Promise<T>;
/** Shows a file with this text, and gives what `body` makes of the `document`. */
const inFile = <T>(name: string, text: string, body: string) =>
  run<T>(
    `const uri = vscode.Uri.file(args.path); await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(args.text.replace("|", "")));
     const document = await vscode.workspace.openTextDocument(uri); await vscode.window.showTextDocument(document, { preview: false }); const at = document.positionAt(Math.max(0, args.text.indexOf("|")));
     const labels = async (trigger) => (await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", uri, at, trigger)).items.map(({ label }) => label.label ?? label);
     ${body}`,
    { path: join(folder, name), text },
  );
/** The same, until it is so: an extension starts when there is a file for it. */
const shows = (name: string, text: string, body: string, expected: unknown) => vi.waitFor(async () => expect(await inFile(name, text, body)).toEqual(expected), settled);
const problems = (name: string) => run<string[]>(`return vscode.languages.getDiagnostics(vscode.Uri.file(args)).map(({ message, range }) => range.start.line + ": " + message)`, join(folder, name));

describe.skipIf(!NAMES.every((name) => existsSync(join(ROOT, name))))("the languages that come with the app", () => {
  beforeAll(async () => {
    home = await temporaryFolder("languages");
    folder = join(home, "work");
    await writeFiles(folder, {
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "es2022" }, include: ["src"] }),
      "src/shape.ts": "export interface Shape { sides: number; }\nexport const square: Shape = { sides: 4 };\n",
      "src/use.ts": 'import { square } from "./shape";\nconst wrong: string = square.sides;\nsquare.\n',
    });
    const own = await makeExtension(join(home, "extensions"), "shapes", {
      manifest: { activationEvents: ["*"], enabledApiProposals: ["extensionsAny", "editorHoverVerbosityLevel", "workspaceTrust", "portsAttributes"], contributes: { jsonValidation: [{ fileMatch: "*.shape.json", url: "./shape.json" }] } },
      files: { "extension.js": RUNNER, "shape.json": JSON.stringify({ type: "object", properties: { sides: { type: "number", description: "How many." } } }) },
    });
    startJsonSchemas();
    setJsonSchema("vscode://schemas/launch", [".vscode/launch.json"], () => ({ type: "object", properties: { version: { enum: ["1"] } } }));
    opened = await startTestWindow({ home, folder, extensions: [...(await Promise.all(NAMES.map((name) => installedIn(join(ROOT, name), { kind: "builtin" })))), await installedIn(own.path)], settings: { "editor.wordBasedSuggestions": "off" }, launch: launchHost });
    await vi.waitFor(() => run("return 1"), settled);
  }, 60_000);
  afterAll(async () => {
    await opened.dispose();
    await removeFolder(home);
  });

  it("check JSON with the schemas of extensions and of the app", async () => {
    await shows("a.shape.json", `{ | }`, `return labels()`, ["sides"]);
    await inFile("b.shape.json", `{ "sides": "four" }`, `return 1`);
    await vi.waitFor(async () => expect(await problems("b.shape.json")).toEqual([`0: Incorrect type. Expected "number".`]), settled);
    await shows("b.json", `{ "a": 1, }`, `return (await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", uri)).map((one) => one.name)`, ["a"]);
    await vi.waitFor(async () => expect(await problems("b.json")).toEqual(["0: Trailing comma"]), settled);

    await inFile(".vscode/launch.json", `{ "version": "2" }`, `return 1`);
    await vi.waitFor(async () => expect(await problems(".vscode/launch.json")).toEqual([expect.stringContaining(`"1"`)]), settled);
    // The app's schema is another one from now on.
    setJsonSchema("vscode://schemas/launch", [".vscode/launch.json"], () => ({ type: "object", properties: { version: { enum: ["2"] } } }));
    await vi.waitFor(async () => expect(await problems(".vscode/launch.json")).toEqual([]), settled);
  });

  it("know CSS, and where its colours are", async () => {
    await shows("a.css", "a { colr: red; | }", `return labels()`, expect.arrayContaining(["background-color", "display"]));
    await vi.waitFor(async () => expect(await problems("a.css")).toEqual(["0: Unknown property: 'colr'"]), settled);
    await shows("b.scss", "$a: #ff0000; b { color: $a; |}", `return (await vscode.commands.executeCommand("vscode.executeDocumentColorProvider", uri)).map(({ color }) => [color.red, color.green])`, [[1, 0]]);
  });

  it("know HTML, with the scripts and styles in it, and Emmet", async () => {
    await shows("a.html", "<p></p>\n<|", `return labels("<")`, expect.arrayContaining(["section"]));
    await shows("b.html", "<script>document.getElem|</script>", `return labels()`, expect.arrayContaining(["getElementById"]));
    await shows("c.html", "<style>a { col| }</style>", `return labels()`, expect.arrayContaining(["color"]));
    const text = `return (await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", uri, at)).items.filter(({ label }) => label === "ul>li*2").map((one) => one.insertText.value)`;
    await shows("d.html", "ul>li*2|", text, ["<ul>\n\t<li>${1}</li>\n\t<li>${0}</li>\n</ul>"]);
  });

  it("know a TypeScript project", async () => {
    /** What `body` makes of what the command found. */
    const at = (line: number, column: number, command: string, body: string) =>
      run<unknown>(
        `const uri = vscode.Uri.file(args.path); await vscode.window.showTextDocument(uri, { preview: false }); const found = await vscode.commands.executeCommand(args.command, uri, new vscode.Position(args.line, args.column)); ${body}`,
        { path: join(folder, "src/use.ts"), line, column, command },
      );
    const labels = () => at(2, 7, "vscode.executeCompletionItemProvider", "return found.items.map(({ label }) => label)");
    await vi.waitFor(async () => expect(await labels()).toEqual(["sides"]), settled);
    await vi.waitFor(async () => expect(await problems("src/use.ts")).toEqual(expect.arrayContaining(["1: Type 'number' is not assignable to type 'string'."])), settled);
    expect(await at(0, 10, "vscode.executeDefinitionProvider", "return found.map((one) => [(one.targetUri ?? one.uri).fsPath, (one.targetSelectionRange ?? one.range).start.line])")).toEqual([[join(folder, "src/shape.ts"), 1]]);
    const tasks = await run<string[]>(`return (await vscode.tasks.fetchTasks({ type: "typescript" })).map(({ name, source }) => source + ": " + name)`);
    expect(tasks.sort()).toEqual(["tsc: build - tsconfig.json", "tsc: watch - tsconfig.json"]);
  });

  it("say more in a hover when they are asked to", async () => {
    const { hoverProvider } = languageFeatures();
    const model = monaco.editor.getModel(monaco.Uri.file(join(folder, "src/shape.ts"))) ?? (await textFiles.open(join(folder, "src/shape.ts"))).model;
    const [provider] = hoverProvider.ordered(model);
    const token = new monaco.CancellationTokenSource().token;
    const ask = async (context?: monaco.languages.HoverContext) => (await provider!.provideHover(model, new monaco.Position(2, 24), token, context as never))!;
    const textOf = (hover: monaco.languages.Hover) => hover.contents.map(({ value }) => value).join();
    const short = await ask();
    expect(short).toMatchObject({ canIncreaseVerbosity: true, canDecreaseVerbosity: false });
    const long = await ask({ verbosityRequest: { verbosityDelta: 1, previousHover: short } });
    expect(textOf(long)).toContain("sides: number");
    expect(textOf(short)).not.toContain("sides: number");
    expect(textOf(await ask({ verbosityRequest: { verbosityDelta: -1, previousHover: long } }))).toBe(textOf(short));
  });

  it("follow the links of Markdown files", async () => {
    await writeFiles(folder, { "docs/other.md": "# Other\n\ntext\n\n## The second\n" });
    await shows("docs/a.md", "[go](other.md#the-|second)", `return (await vscode.commands.executeCommand("vscode.executeDefinitionProvider", uri, at)).map((one) => [(one.targetUri ?? one.uri).fsPath, (one.targetRange ?? one.range).start.line])`, [[join(folder, "docs/other.md"), 4]]);
    await shows("docs/b.md", "[go](other.md#|)", `return labels()`, ["#other", "#the-second"]);
  });

  it("show Markdown as a page, with its formulas", async () => {
    const pageWith = (text: string) => [...world.pages.values()].find(({ html }) => html.includes(text));
    const file = join(folder, "docs/page.md");
    await inFile("docs/page.md", "# A *page*\n\nwith $x^2$\n", "return 1");
    expect(await run<string>(`return vscode.commands.executeCommand("markdown.api.render", "a **b** $x$")`)).toMatch(/a <strong>b<\/strong> <span class="katex">/);
    await executeCommand("markdown.showPreviewToSide");
    await vi.waitFor(() => expect(pageWith("A <em>page</em>")?.html).toContain("class=&quot;katex&quot;"), settled);
    const preview = editors.activeEntry.value!;
    expect(inputName(preview.input)).toBe("Preview page.md");
    expect(preview.input).toMatchObject({ kind: "custom", context: { activeWebviewPanelId: "markdown.preview" } });
    // It stays in sight: files open beside it.
    const [beside, at] = [editors.activeGroup.value, () => editors.groups.value.indexOf(editors.activeGroup.value)];
    expect([at(), beside.locked.value]).toEqual([1, true]);
    await run(`await vscode.window.showTextDocument(vscode.Uri.file(args))`, join(folder, "docs/other.md"));
    expect(at()).toBe(0);
    await executeCommand("markdown.showPreviewToSide", monaco.Uri.file(file));
    expect(editors.activeGroup.value).toBe(beside);
    await executeCommand("markdown.showSource");
    expect(editors.activeEntry.value!.input).toMatchObject({ kind: "text", file: { path: file } });

    // In the place of the text, as another editor for the file.
    await executeCommand("markdown.togglePreview");
    await vi.waitFor(() => expect(editors.activeEntry.value!.input).toMatchObject({ kind: "custom", context: { activeCustomEditorId: "vscode.markdown.preview.editor" } }), settled);
    // The extension asks for the active text to know which way to go.
    await vi.waitFor(async () => expect(await run("return vscode.window.activeTextEditor === undefined")).toBe(true), settled);
    await executeCommand("markdown.togglePreview");
    await vi.waitFor(() => expect(editors.activeEntry.value!.input).toMatchObject({ kind: "text", file: { path: file } }), settled);
  });

  it("let a preview's group go when the preview goes", async () => {
    const tabs = () => editors.groups.value.map((group) => group.editors.value.map(({ input }) => inputName(input)));
    const show = (name: string) => run(`await vscode.window.showTextDocument(vscode.Uri.file(args), { preview: false })`, join(folder, name));
    await writeFiles(folder, { "docs/page.md": "# A page\n", "notes.txt": "notes\n" });
    for (const group of editors.groups.peek()) await closeEntries(group, [...group.editors.peek()]);
    await show("docs/page.md");
    await executeCommand("markdown.showPreviewToSide");
    await vi.waitFor(() => expect(tabs()).toEqual([["page.md"], ["Preview page.md"]]), settled);
    const [text, beside] = editors.groups.value;
    expect(beside.locked.value).toBe(true);
    // It is kept so, with the next start.
    expect(JSON.stringify(editors.serialize())).toContain(`"locked":"auto"`);
    // The text goes first: the preview is left on its own, and stays in sight.
    await closeEntries(text, [...text.editors.peek()]);
    await show("notes.txt");
    expect(tabs()).toEqual([["Preview page.md"], ["notes.txt"]]);
    await closeEntries(editors.groups.value[1], [...editors.groups.value[1].editors.peek()]);
    // Then the preview: its lock goes with it, and a file has the whole editor area again.
    await closeEntries(beside, [...beside.editors.peek()]);
    expect(editors.groups.value).toEqual([beside]);
    expect(beside.locked.value).toBe(false);
    await show("notes.txt");
    expect(tabs()).toEqual([["notes.txt"]]);
  });

  it("alone have the parts of the API that are not stable", async () => {
    expect(await run("return [vscode.extensions.allAcrossExtensionHosts, vscode.VerboseHover, vscode.workspace.requestWorkspaceTrust].map((one) => one === undefined)")).toEqual([true, true, true]);
    const said = outputChannels.peek().find(({ name }) => name === "Extension Host")!.lines.peek().filter((line) => line.includes("not stable"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("test.shapes asks for API that is not stable yet, which installed extensions do not get here: extensionsAny, editorHoverVerbosityLevel, workspaceTrust, portsAttributes");
    // One that does not matter here can be offered all the same.
    expect(await run("return typeof vscode.workspace.registerPortAttributesProvider({}, {}).dispose")).toBe("function");
    expect(await run("return vscode.workspace.name")).toBe("work");
  });

  it("take the place of Monaco's, which comes back without them", async () => {
    expect([...monacoServices.value]).toEqual([]);
    const { extensions } = (await world.handlers.extensions_installed!({} as never)) as { extensions: object[] };
    world.handlers.extensions_installed = () => ({ extensions, disabled: ["vscode.css-language-features"] });
    await extensionCatalog.enable("vscode.css-language-features", false, "everywhere");
    expect([...monacoServices.value]).toEqual(["css"]);
  });
});
