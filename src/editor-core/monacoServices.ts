// Monaco's own help with JSON, TypeScript, CSS and HTML: completions,
// errors, outlines. The extensions that come with the app know more, so this
// is for the time when they do not run: in safe mode, or when the user has
// disabled them (SRS EXT-14).
//
// Monaco gives its help to its own languages; VS Code has more of them for
// the same text, such as `jsonc` and `typescriptreact`, so those are joined
// to it here.

import * as monaco from "monaco-editor";
import { signal, type ReadonlySignal } from "@preact/signals";
import { isGrammarFor, onDidChangeGrammars } from "./textmate";

export const MONACO_SERVICES = ["json", "css", "html", "typescript"] as const;
export type MonacoService = (typeof MONACO_SERVICES)[number];

const on = signal<ReadonlySet<MonacoService>>(new Set(MONACO_SERVICES));
/** Those that are used now. */
export const monacoServices: ReadonlySignal<ReadonlySet<MonacoService>> = on;

/** What each of them does when it is used, as Monaco has it at the start. */
type Modes = { readonly modeConfiguration: object; setModeConfiguration(modes: object): void };
const all = new Map<Modes, object>();
const none = (modes: object) => Object.fromEntries(Object.keys(modes).map((key) => [key, false]));

function apply(service: MonacoService): void {
  const used = on.peek().has(service);
  const { json, css, html, typescript } = monaco;
  const groups: Record<MonacoService, Modes[]> = {
    json: [json.jsonDefaults],
    css: [css.cssDefaults, css.scssDefaults, css.lessDefaults],
    html: [html.htmlDefaults, html.handlebarDefaults, html.razorDefaults],
    typescript: [typescript.typescriptDefaults, typescript.javascriptDefaults],
  };
  for (const defaults of groups[service]) {
    if (!all.has(defaults)) all.set(defaults, defaults.modeConfiguration);
    const full = all.get(defaults)!;
    const modes: Record<string, unknown> = used ? { ...full } : none(full);
    // The service colours JSON too, over any grammar, unless told not to.
    if (service === "json") modes.tokens = used && !isGrammarFor("json");
    if (JSON.stringify(modes) !== JSON.stringify(defaults.modeConfiguration)) defaults.setModeConfiguration(modes);
  }
  if (service === "typescript") for (const language of Object.keys(REACT)) void joinReact(language);
}

/** Says which are used from now on. */
export function setMonacoServices(services: ReadonlySet<MonacoService>): void {
  const changed = MONACO_SERVICES.filter((service) => services.has(service) !== on.peek().has(service));
  if (!changed.length) return;
  on.value = new Set(services);
  changed.forEach(apply);
}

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
  onDidChangeGrammars(() => apply("json"));
  apply("json");
}

/** The languages of React, and whose service knows them. */
const REACT: Record<string, "typescript" | "javascript"> = { typescriptreact: "typescript", javascriptreact: "javascript" };
/** Those that there are files of, with what is registered for them. */
const joined = new Map<string, monaco.IDisposable[]>();

async function joinReact(language: string): Promise<void> {
  if (!joined.has(language)) return;
  const mode = await import("monaco-editor/languages/features/typescript/tsMode");
  const registered = joined.get(language)!;
  const used = on.peek().has("typescript");
  if (!used) registered.splice(0).forEach((one) => one.dispose());
  if (!used || registered.length) return;
  const service = REACT[language]!;
  const defaults = service === "typescript" ? monaco.typescript.typescriptDefaults : monaco.typescript.javascriptDefaults;
  const client = new mode.WorkerManager(service, defaults);
  const worker = (...uris: monaco.Uri[]) => client.getLanguageServiceWorker(...uris);
  const libraries = new mode.LibFiles(worker);
  const { languages } = monaco;
  registered.push(
    client,
    languages.registerCompletionItemProvider(language, new mode.SuggestAdapter(worker)),
    languages.registerSignatureHelpProvider(language, new mode.SignatureHelpAdapter(worker)),
    languages.registerHoverProvider(language, new mode.QuickInfoAdapter(worker)),
    languages.registerDocumentHighlightProvider(language, new mode.DocumentHighlightAdapter(worker)),
    languages.registerDefinitionProvider(language, new mode.DefinitionAdapter(libraries, worker)),
    languages.registerReferenceProvider(language, new mode.ReferenceAdapter(libraries, worker)),
    languages.registerDocumentSymbolProvider(language, new mode.OutlineAdapter(worker)),
    languages.registerRenameProvider(language, new mode.RenameAdapter(libraries, worker)),
    languages.registerDocumentRangeFormattingEditProvider(language, new mode.FormatAdapter(worker)),
    languages.registerOnTypeFormattingEditProvider(language, new mode.FormatOnTypeAdapter(worker)),
    new mode.DiagnosticsAdapter(libraries, defaults, language, worker),
  );
}

function typescript(): void {
  // Without the project's types and modules, TypeScript's semantic checks
  // would flag every import; syntax errors are still shown.
  const quiet = { noSemanticValidation: true, noSyntaxValidation: false };
  const { typescriptDefaults, javascriptDefaults, ScriptTarget, JsxEmit } = monaco.typescript;
  typescriptDefaults.setDiagnosticsOptions(quiet);
  javascriptDefaults.setDiagnosticsOptions(quiet);
  typescriptDefaults.setCompilerOptions({ target: ScriptTarget.ESNext, allowNonTsExtensions: true, jsx: JsxEmit.Preserve });
  for (const language of Object.keys(REACT)) {
    monaco.languages.onLanguage(language, () => {
      joined.set(language, []);
      void joinReact(language);
    });
  }
}

export function startMonacoServices(): void {
  typescript();
  json();
}
