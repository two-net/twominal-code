// Monaco's own help with JSON, TypeScript, CSS and HTML: completions,
// errors, outlines. Monaco gives it to its own languages; VS Code has more
// of them for the same text, such as `jsonc` and `typescriptreact`, so those
// are joined to it here.

import * as monaco from "monaco-editor";
import { isGrammarFor, onDidChangeGrammars } from "./textmate";

/** Files that are "JSON with Comments" in VS Code. */
const JSONC_FILENAMES = [
  "settings.json",
  "keybindings.json",
  "launch.json",
  "tasks.json",
  "extensions.json",
  "tsconfig.json",
  "jsconfig.json",
  ".eslintrc.json",
  "devcontainer.json",
];

function json(): void {
  const { jsonDefaults } = monaco.json;
  // Comments and trailing commas are fine in those, and they share the
  // settings with JSON here.
  jsonDefaults.setDiagnosticsOptions({ ...jsonDefaults.diagnosticsOptions, comments: "ignore", trailingCommas: "ignore" });
  monaco.languages.register({ id: "jsonc", aliases: ["JSON with Comments"], filenames: JSONC_FILENAMES, extensions: [".jsonc", ".code-workspace", ".code-snippets"] });
  monaco.languages.onLanguage("jsonc", () => {
    void import("monaco-editor/languages/features/json/jsonMode").then(({ setupMode }) => setupMode(Object.create(jsonDefaults, { languageId: { value: "jsonc" } }) as typeof jsonDefaults));
  });
  // The service colours JSON too, over any grammar, unless told not to.
  const follow = () => {
    const tokens = !isGrammarFor("json");
    if (jsonDefaults.modeConfiguration.tokens !== tokens) jsonDefaults.setModeConfiguration({ ...jsonDefaults.modeConfiguration, tokens });
  };
  onDidChangeGrammars(follow);
  follow();
}

async function react(language: string, service: "typescript" | "javascript"): Promise<void> {
  const mode = await import("monaco-editor/languages/features/typescript/tsMode");
  const defaults = service === "typescript" ? monaco.typescript.typescriptDefaults : monaco.typescript.javascriptDefaults;
  const client = new mode.WorkerManager(service, defaults);
  const worker = (...uris: monaco.Uri[]) => client.getLanguageServiceWorker(...uris);
  const libraries = new mode.LibFiles(worker);
  const { languages } = monaco;
  languages.registerCompletionItemProvider(language, new mode.SuggestAdapter(worker));
  languages.registerSignatureHelpProvider(language, new mode.SignatureHelpAdapter(worker));
  languages.registerHoverProvider(language, new mode.QuickInfoAdapter(worker));
  languages.registerDocumentHighlightProvider(language, new mode.DocumentHighlightAdapter(worker));
  languages.registerDefinitionProvider(language, new mode.DefinitionAdapter(libraries, worker));
  languages.registerReferenceProvider(language, new mode.ReferenceAdapter(libraries, worker));
  languages.registerDocumentSymbolProvider(language, new mode.OutlineAdapter(worker));
  languages.registerRenameProvider(language, new mode.RenameAdapter(libraries, worker));
  languages.registerDocumentRangeFormattingEditProvider(language, new mode.FormatAdapter(worker));
  languages.registerOnTypeFormattingEditProvider(language, new mode.FormatOnTypeAdapter(worker));
  new mode.DiagnosticsAdapter(libraries, defaults, language, worker);
}

function typescript(): void {
  // Without the project's types and modules, TypeScript's semantic checks
  // would flag every import; syntax errors are still shown.
  const quiet = { noSemanticValidation: true, noSyntaxValidation: false };
  const { typescriptDefaults, javascriptDefaults, ScriptTarget, JsxEmit } = monaco.typescript;
  typescriptDefaults.setDiagnosticsOptions(quiet);
  javascriptDefaults.setDiagnosticsOptions(quiet);
  typescriptDefaults.setCompilerOptions({ target: ScriptTarget.ESNext, allowNonTsExtensions: true, jsx: JsxEmit.Preserve });
  monaco.languages.onLanguage("typescriptreact", () => void react("typescriptreact", "typescript"));
  monaco.languages.onLanguage("javascriptreact", () => void react("javascriptreact", "javascript"));
}

export function startMonacoServices(): void {
  typescript();
  json();
}
