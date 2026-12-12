// Monaco as the editor core uses it: workers for the bundled language
// services, Twominal's editor themes, language detection with
// `files.associations`, and editor options from `editor.*` settings.

import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { ICodeEditorService } from "monaco-editor/editor/browser/services/codeEditorService";
import { basename } from "../base/paths";
import { matchGlob } from "../base/glob";
import { settings, type SettingsScope } from "./settings";

export { monaco };

export const LIGHT_THEME = "twominal-light";
export const DARK_THEME = "twominal-dark";

function startWorkers(): void {
  (self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
    getWorker(_id: string, label: string) {
      switch (label) {
        case "json":
          return new JsonWorker();
        case "css":
        case "scss":
        case "less":
          return new CssWorker();
        case "html":
        case "handlebars":
        case "razor":
          return new HtmlWorker();
        case "typescript":
        case "javascript":
          return new TsWorker();
        default:
          return new EditorWorker();
      }
    },
  };
}

/** Editor colours from the brand tokens (src/styles.css); syntax keeps VS Code's. */
function defineThemes(): void {
  monaco.editor.defineTheme(LIGHT_THEME, {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#fbf8f3",
      "editor.foreground": "#1b1830",
      "editorCursor.foreground": "#b8441c",
      "editor.lineHighlightBackground": "#f1ebe2",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#ffb54759",
      "editor.inactiveSelectionBackground": "#ffb5472e",
      "editorLineNumber.foreground": "#a59fb5",
      "editorLineNumber.activeForeground": "#5b5470",
      "editorWidget.background": "#ffffff",
      "editorWidget.border": "#e0d8cb",
      "editorGutter.background": "#fbf8f3",
      "focusBorder": "#b8441c",
      "minimap.background": "#fbf8f3",
    },
  });
  monaco.editor.defineTheme(DARK_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#17142b",
      "editor.foreground": "#f4eee4",
      "editorCursor.foreground": "#ffb547",
      "editor.lineHighlightBackground": "#231e3d",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#ffb54747",
      "editor.inactiveSelectionBackground": "#ffb54724",
      "editorLineNumber.foreground": "#5f5880",
      "editorLineNumber.activeForeground": "#b7afc9",
      "editorWidget.background": "#221d3b",
      "editorWidget.border": "#2b2547",
      "editorGutter.background": "#17142b",
      "focusBorder": "#ffb547",
      "minimap.background": "#17142b",
    },
  });
  // Light and dark follow the OS until the appearance setting (#3).
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => monaco.editor.setTheme(dark.matches ? DARK_THEME : LIGHT_THEME);
  dark.addEventListener("change", apply);
  apply();
}

/** VS Code's "JSON with Comments" files, which Monaco's JSON mode also serves. */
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

function configureLanguages(): void {
  // Without the project's types and modules, TypeScript's semantic checks
  // would flag every import; syntax errors are still shown. Real language
  // support arrives with extensions (#11).
  const quiet = { noSemanticValidation: true, noSyntaxValidation: false };
  monaco.typescript.typescriptDefaults.setDiagnosticsOptions(quiet);
  monaco.typescript.javascriptDefaults.setDiagnosticsOptions(quiet);
  monaco.typescript.typescriptDefaults.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    allowNonTsExtensions: true,
    jsx: monaco.typescript.JsxEmit.Preserve,
  });
  // Comments and trailing commas are fine in VS Code's JSONC files, which
  // share the JSON language here.
  monaco.json.jsonDefaults.setDiagnosticsOptions({
    ...monaco.json.jsonDefaults.diagnosticsOptions,
    comments: "ignore",
    trailingCommas: "ignore",
  });
  monaco.languages.register({ id: "json", filenames: JSONC_FILENAMES, extensions: [".jsonc", ".code-workspace", ".code-snippets"] });
}

let started = false;

/** Sets Monaco up. Call once, after the workbench services are initialised. */
export function startMonaco(activeEditor: () => monaco.editor.ICodeEditor | null): void {
  if (started) return;
  started = true;
  startWorkers();
  defineThemes();
  configureLanguages();
  // Menu items and keybindings act on the active editor even when focus is
  // elsewhere, as in VS Code. Standalone Monaco only knows the focused one.
  const service = StandaloneServices.get(ICodeEditorService);
  const original = service.getActiveCodeEditor.bind(service);
  service.getActiveCodeEditor = () => original() ?? activeEditor();
}

/**
 * The language for a file: `files.associations` first (a pattern with a `/`
 * matches the whole path, others the file name), then Monaco's own rules.
 */
export function languageFor(path: string, firstLine?: string): string | undefined {
  const associations = settings().get<Record<string, string>>("files.associations", { resource: path }) ?? {};
  const name = basename(path);
  const normalized = path.replace(/\\/g, "/");
  for (const [pattern, language] of Object.entries(associations)) {
    const target = pattern.includes("/") ? normalized : name;
    if (matchGlob(pattern, target) || (pattern.includes("/") && matchGlob(`**/${pattern}`, normalized))) {
      return language;
    }
  }
  return guessLanguage(path, firstLine);
}

function guessLanguage(path: string, firstLine?: string): string | undefined {
  const name = basename(path).toLowerCase();
  let best: { id: string; score: number } | undefined;
  for (const language of monaco.languages.getLanguages()) {
    let score = 0;
    if (language.filenames?.some((f) => f.toLowerCase() === name)) score = 3;
    else if (language.extensions?.some((ext) => name.endsWith(ext.toLowerCase()))) {
      // The longest matching extension wins: ".d.ts" over ".ts".
      score = 1 + Math.max(...language.extensions.filter((e) => name.endsWith(e.toLowerCase())).map((e) => e.length)) / 100;
    } else if (language.filenamePatterns?.some((p) => matchGlob(p.toLowerCase(), name))) score = 2;
    else if (firstLine && language.firstLine && new RegExp(language.firstLine).test(firstLine)) score = 0.5;
    if (score > 0 && (!best || score > best.score)) best = { id: language.id, score };
  }
  return best?.id;
}

export function languageName(id: string): string {
  const language = monaco.languages.getLanguages().find((l) => l.id === id);
  return language?.aliases?.[0] ?? id;
}

/** VS Code's `editor.*` settings, as Monaco's editor options (same names). */
export function editorOptions(scope: SettingsScope = {}): monaco.editor.IEditorOptions {
  // VS Code's default, which Monaco's standalone build lowers to 2 and VS Code does not offer as a setting.
  const options: Record<string, unknown> = { overviewRulerLanes: 3, ...(settings().get<Record<string, unknown>>("editor", scope) ?? {}) };
  // Model options are applied to the model, not the editor.
  for (const key of ["tabSize", "insertSpaces", "detectIndentation", "trimAutoWhitespace", "defaultFormatter", "formatOnSave"]) {
    delete options[key];
  }
  return options as monaco.editor.IEditorOptions;
}

/** Indentation and whitespace options for a model, from settings. */
export function applyModelOptions(model: monaco.editor.ITextModel, path: string | undefined): void {
  const scope = { resource: path, language: model.getLanguageId() };
  const tabSize = settings().get<number>("editor.tabSize", scope) ?? 4;
  const insertSpaces = settings().get<boolean>("editor.insertSpaces", scope) ?? true;
  const trimAutoWhitespace = settings().get<boolean>("editor.trimAutoWhitespace", scope) ?? true;
  if (settings().get<boolean>("editor.detectIndentation", scope) ?? true) {
    model.detectIndentation(insertSpaces, tabSize);
    model.updateOptions({ trimAutoWhitespace });
  } else {
    model.updateOptions({ tabSize, indentSize: tabSize, insertSpaces, trimAutoWhitespace });
  }
}
