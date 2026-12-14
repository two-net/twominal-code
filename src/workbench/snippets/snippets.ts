// Snippets (SRS WB-12): the user's snippet files (User/snippets) and each
// workspace folder's .vscode/*.code-snippets, offered as completions that
// insert as snippets, through Insert Snippet, and edited with Configure
// Snippets, as in VS Code.

import { effect } from "@preact/signals";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { join } from "../../base/paths";
import { knownLanguages, languageName } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { errorMessage, listDir, readTextFile } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { onUserFilesChange } from "../preferences/preferencesContribution";
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { onDidFilesChange, workspaceFolders } from "../workspace";
import { completionStart, fileLanguage, isSnippetFile, parseSnippetFile, snippetsFor, type Snippet, type SnippetSource } from "./snippetFile";

const userSnippetsDir = () => join(product.paths.userDir, "snippets");

let cache: Promise<Snippet[]> | undefined;

interface SnippetFileEntry {
  path: string;
  source: SnippetSource;
  /** The folder's name, for a workspace file. */
  folder?: string;
}

async function snippetFiles(): Promise<SnippetFileEntry[]> {
  const files: SnippetFileEntry[] = [];
  const list = async (dir: string, accept: (name: string) => boolean, source: SnippetSource, folder?: string) => {
    const entries = await listDir(dir).catch(() => []);
    for (const entry of entries) if (entry.kind === "file" && accept(entry.name)) files.push({ path: join(dir, entry.name), source, folder });
  };
  await list(userSnippetsDir(), isSnippetFile, "user");
  for (const folder of workspaceFolders.peek()) await list(join(folder.path, ".vscode"), (name) => name.endsWith(".code-snippets"), "workspace", folder.name);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function load(): Promise<Snippet[]> {
  const result: Snippet[] = [];
  for (const file of await snippetFiles()) {
    const text = await readTextFile(file.path).catch(() => undefined);
    if (text === undefined) continue;
    const { snippets, errors } = parseSnippetFile(text, file.path, file.source);
    if (errors.length) mainLog.warn(`${file.path} has syntax errors; the snippets it could be read for are used.`);
    result.push(...snippets);
  }
  return result;
}

/** Every snippet, read once and again after a snippet file changes. */
export function allSnippets(): Promise<Snippet[]> {
  cache ??= load();
  return cache;
}

interface ContributedFile {
  extension: string;
  path: string;
  /** Read only when a file in this language asks. All, if it is left out. */
  language?: string;
  snippets?: Promise<Snippet[]>;
}
const contributed = new Set<ContributedFile>();

/** A file of snippets that an extension brings (SRS EXT-5). */
export function contributeSnippets(file: Omit<ContributedFile, "snippets">): Disposable {
  const own: ContributedFile = { ...file };
  contributed.add(own);
  return toDisposable(() => contributed.delete(own));
}

async function read(file: ContributedFile): Promise<Snippet[]> {
  try {
    return parseSnippetFile((await readTextFile(file.path)) ?? "", file.path, "extension", file).snippets;
  } catch (error) {
    mainLog.warn(`Cannot read the snippets of ${file.extension}: ${errorMessage(error)}`);
    return [];
  }
}

/** The snippets for a language: the user's, the workspace's and those of extensions. */
export async function languageSnippets(language: string): Promise<Snippet[]> {
  const files = [...contributed].filter((file) => file.language === undefined || file.language === language);
  const all = await Promise.all([allSnippets(), ...files.map((file) => (file.snippets ??= read(file)))]);
  return snippetsFor(all.flat(), language);
}

function invalidate(): void {
  cache = undefined;
}

const sourceLabel = (s: Snippet) => s.extension ?? (s.source === "user" ? t("User Snippets") : t("Workspace Snippets"));

function provider(): monaco.languages.CompletionItemProvider {
  return {
    async provideCompletionItems(model, position, context) {
      const snippets = await languageSnippets(model.getLanguageId());
      const lineBefore = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const suggestions: monaco.languages.CompletionItem[] = [];
      const trigger = context.triggerCharacter?.toLowerCase();
      for (const snippet of snippets) {
        for (const prefix of snippet.prefixes) {
          if (trigger && !prefix.toLowerCase().startsWith(trigger)) continue;
          const start = completionStart(lineBefore, prefix);
          if (start === undefined) continue;
          suggestions.push({
            label: { label: prefix, description: snippet.name },
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: `${snippet.description ?? snippet.name} (${sourceLabel(snippet)})`,
            documentation: { value: "```\n" + snippet.body + "\n```" },
            insertText: snippet.body,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            filterText: prefix,
            sortText: prefix,
            range: new monaco.Range(position.lineNumber, start + 1, position.lineNumber, position.column),
          });
        }
      }
      return { suggestions };
    },
  };
}

interface SnippetController {
  insert(template: string, options?: { clipboardText?: string }): void;
}

/** What `$CLIPBOARD` in a snippet stands for. The clipboard is read only for snippets that ask for it. */
export const clipboardFor = (body: string): Promise<string | undefined> => (/\$\{?CLIPBOARD\b/.test(body) ? readText().catch(() => undefined) : Promise.resolve(undefined));

/** Puts a snippet in at the cursor, which goes to its first tab stop. */
export async function insertIn(editor: monaco.editor.ICodeEditor, body: string): Promise<void> {
  const model = editor.getModel();
  const clipboardText = await clipboardFor(body);
  // Another file can be in the editor by now.
  if (!model || editor.getModel() !== model) return;
  editor.getContribution<SnippetController & monaco.editor.IEditorContribution>("snippetController2")?.insert(body, { clipboardText });
  editor.focus();
}

/** editor.action.insertSnippet: `{ snippet }`, `{ name, langId }`, or a choice of the language's snippets. */
async function insertSnippet(args?: { snippet?: string; name?: string; langId?: string }): Promise<void> {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  if (!editor || !model) return;
  if (typeof args?.snippet === "string") {
    return insertIn(editor, args.snippet);
  }
  const language = args?.langId ?? model.getLanguageId();
  const snippets = await languageSnippets(language);
  if (typeof args?.name === "string") {
    const found = snippets.find((s) => s.name === args.name);
    if (found) await insertIn(editor, found.body);
    else notifications.warn(t("There is no snippet named '{0}' for {1}.", args.name, languageName(language)));
    return;
  }
  if (snippets.length === 0) {
    notifications.info(t("There are no snippets for {0}. Use 'Snippets: Configure Snippets' to add some.", languageName(language)));
    return;
  }
  const user = snippets.filter((s) => s.source === "user");
  const workspace = snippets.filter((s) => s.source === "workspace");
  const others = snippets.filter((s) => s.source === "extension");
  const item = (s: Snippet, i: number, separator: string): QuickPickItem & { snippet: Snippet } => ({
    label: s.prefixes[0] ?? s.name,
    description: s.name,
    detail: s.description,
    separator: i === 0 ? separator : undefined,
    snippet: s,
  });
  const picked = await quickInput.pick([...user.map((s, i) => item(s, i, t("User Snippets"))), ...workspace.map((s, i) => item(s, i, t("Workspace Snippets"))), ...others.map((s, i) => item(s, i, t("Extension Snippets")))], {
    placeholder: t("Select a snippet"),
    matchOnDescription: true,
    keepOrder: true,
  });
  if (picked) await insertIn(editor, picked.snippet.body);
}

/** A comment of a snippet file, in lines that are not too long. */
function comment(text: string): string {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + word.length < 73) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.map((line) => `\t// ${line}`).join("\n");
}

const COMMENT = comment(
  t(
    'Each snippet has a name, a "prefix" that brings it up as you type, the "body" it inserts and an optional "description". In the body, $1, $2 are tab stops, $0 is where the cursor ends, and ${1:label} is a placeholder; placeholders with the same number change together.',
  ),
);

function languageTemplate(language: string): string {
  return `{
${comment(t("Snippets for {0}.", languageName(language)))}
${COMMENT}
${comment(t("Example:"))}
	// "Print to console": {
	// 	"prefix": "log",
	// 	"body": [
	// 		"console.log('$1');",
	// 		"$2"
	// 	],
	// 	"description": "Log output to console"
	// }
}
`;
}

function sharedTemplate(where: string): string {
  return `{
${comment(where)}
${COMMENT}
${comment(t('"scope" lists the language ids a snippet is for, comma-separated; without it, a snippet is offered in every language. Example:'))}
	// "Print to console": {
	// 	"scope": "javascript,typescript",
	// 	"prefix": "log",
	// 	"body": [
	// 		"console.log('$1');",
	// 		"$2"
	// 	],
	// 	"description": "Log output to console"
	// }
}
`;
}

async function openOrCreate(path: string, template: string): Promise<void> {
  try {
    if ((await readTextFile(path)) === undefined) await writeFileThroughEditor(path, template);
    await editors.openFile(path, { preview: false });
  } catch (error) {
    notifications.error(t("Cannot create {0}: {1}", path, errorMessage(error)));
  }
}

async function askFileName(where: string): Promise<string | undefined> {
  const name = await quickInput.input({
    prompt: t("Type snippet file name ({0})", where),
    validate: (value) => (!value.trim() ? t("Provide a file name") : /[\\/:*?"<>|]/.test(value) ? t("The name has characters a file name cannot have") : undefined),
  });
  return name?.trim().replace(/\.code-snippets$/, "");
}

/** workbench.action.openSnippets: existing snippet files, new ones, and a file per language. */
async function configureSnippets(): Promise<void> {
  type Item = QuickPickItem & { run: () => Promise<void> };
  const files = await snippetFiles();
  const existing: Item[] = files.map((f, i) => {
    const language = f.source === "user" ? fileLanguage(f.path) : undefined;
    const name = f.path.slice(f.path.lastIndexOf("/") + 1);
    return {
      label: name,
      description: f.source === "user" ? (language ? `(${languageName(language)})` : t("User Snippets")) : t("{0} Workspace Snippets", f.folder ?? ""),
      separator: i === 0 ? t("existing snippets") : undefined,
      run: () => editors.openFile(f.path, { preview: false }).then(() => undefined),
    };
  });
  const create: Item[] = [
    {
      label: t("New Global Snippets file..."),
      separator: t("new snippets"),
      run: async () => {
        const name = await askFileName(t("global"));
        if (name) await openOrCreate(join(userSnippetsDir(), `${name}.code-snippets`), sharedTemplate(t("Snippets for every language and workspace.")));
      },
    },
    ...workspaceFolders.peek().map((folder) => ({
      label: t("New Snippets file for '{0}'...", folder.name),
      run: async () => {
        const name = await askFileName(folder.name);
        if (name) await openOrCreate(join(folder.path, ".vscode", `${name}.code-snippets`), sharedTemplate(t("Snippets for the '{0}' folder.", folder.name)));
      },
    })),
  ];
  const have = new Set(files.filter((f) => f.source === "user").map((f) => fileLanguage(f.path)));
  const languages: Item[] = knownLanguages()
    .filter((l) => !have.has(l.id))
    .map((l) => ({ id: l.id, name: languageName(l.id) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((l, i) => ({
      label: l.name,
      description: `(${l.id})`,
      separator: i === 0 ? t("languages") : undefined,
      run: () => openOrCreate(join(userSnippetsDir(), `${l.id}.json`), languageTemplate(l.id)),
    }));
  const picked = await quickInput.pick([...existing, ...create, ...languages], { placeholder: t("Select Snippets File or Create Snippets"), matchOnDescription: true, keepOrder: true });
  await picked?.run();
}

export function startSnippets(): void {
  registerSettings([
    {
      key: "editor.snippetSuggestions",
      type: "string",
      default: "inline",
      enum: ["top", "bottom", "inline", "none"],
      enumDescriptions: [t("Show snippet suggestions on top of other suggestions."), t("Show snippet suggestions below other suggestions."), t("Show snippets suggestions with other suggestions."), t("Do not show snippet suggestions.")],
      description: t("Controls whether snippets are shown with other suggestions and how they are sorted."),
      scope: "language-overridable",
      category: t("Text Editor › Suggestions"),
    },
  ]);
  monaco.languages.registerCompletionItemProvider("*", provider());
  registerCommand({ id: "editor.action.insertSnippet", title: t("Insert Snippet"), category: t("Snippets"), run: (args?: { snippet?: string; name?: string; langId?: string }) => insertSnippet(args) });
  registerCommand({ id: "workbench.action.openSnippets", title: t("Configure Snippets"), category: t("Snippets"), run: () => configureSnippets() });
  onUserFilesChange((changes) => {
    if (changes.some((c) => c.path.startsWith(userSnippetsDir()))) invalidate();
  });
  onDidFilesChange((changes) => {
    if (changes.some((c) => c.path.endsWith(".code-snippets") || c.path.endsWith("/.vscode"))) invalidate();
  });
  effect(() => {
    void workspaceFolders.value;
    invalidate();
  });
}
