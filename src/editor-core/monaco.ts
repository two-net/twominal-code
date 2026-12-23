// Monaco as the editor core uses it: workers for the bundled language
// services, the editor's theme, and editor options from `editor.*` settings.

import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IStandaloneThemeService } from "monaco-editor/editor/standalone/common/standaloneTheme";
import { ICodeEditorService } from "monaco-editor/editor/browser/services/codeEditorService";
import type { Disposable } from "../base/event";
import { caretBlinks, motionLevel } from "../base/motion";
import { featureSettingsFor, FONT_SIZE } from "./fonts";
import { watchLanguages } from "./languages";
import { startMonacoServices } from "./monacoServices";
import { settings, type SettingsScope } from "./settings";
import { setTokenColors, type TokenColor } from "./textmate";

export { monaco };

function startWorkers(): void {
  (self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
    getWorker(_id: string, label: string) {
      switch (label) {
        case "json":
        case "jsonc":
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

/** The colours of an editor, from the workbench's theme. */
export interface EditorTheme {
  readonly type: "light" | "dark" | "hcLight" | "hcDark";
  /** By VS Code's colour ids, as `#rrggbb` or `#rrggbbaa`; the rest are Monaco's defaults. */
  readonly colors: Readonly<Record<string, string>>;
  /** Syntax colours for text that a TextMate grammar colours; each a `#rrggbb`. */
  readonly tokenColors: readonly TokenColor[];
  /** The same for Monaco's own languages, over Monaco's colours for the type. */
  readonly rules: readonly monaco.editor.ITokenThemeRule[];
  /** For what a language's program says about the text. */
  readonly semantic?: {
    readonly wanted: boolean;
    /** All colours that `styleOf` gives; each a `#rrggbb`. */
    readonly colors: readonly string[];
    styleOf(type: string, modifiers: readonly string[], language: string): TokenStyle | undefined;
  };
}

/** What a token looks like, as far as its kind decides about it. */
export interface TokenStyle {
  foreground?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
}

const THEME_NAME = "twominal";
const BASE_THEMES = { light: "vs", dark: "vs-dark", hcLight: "hc-light", hcDark: "hc-black" } as const;

/** Colours every editor; decorations with theme colours follow. */
export function setEditorTheme(theme: EditorTheme): void {
  const dark = theme.type === "dark" || theme.type === "hcDark";
  const colour = (id: string, otherwise: string) => (theme.colors[id] ?? otherwise).slice(0, 7);
  const encodedTokensColors = setTokenColors(theme.tokenColors, colour("editor.foreground", dark ? "#d4d4d4" : "#000000"), colour("editor.background", dark ? "#1e1e1e" : "#ffffff"));
  // A colour is known by its row in the table, and Monaco has each only once.
  const rows = new Map(encodedTokensColors.map((color, i) => [color.toUpperCase(), i + 1]));
  for (const color of theme.semantic?.colors ?? []) if (!rows.has(color.toUpperCase())) rows.set(color.toUpperCase(), encodedTokensColors.push(color));
  semantic = { theme: theme.semantic, rows };
  styleSemanticTokens();
  monaco.editor.defineTheme(THEME_NAME, { base: BASE_THEMES[theme.type], inherit: true, rules: [...theme.rules], colors: { ...theme.colors }, encodedTokensColors });
  monaco.editor.setTheme(THEME_NAME);
}

let semantic: { theme: EditorTheme["semantic"]; rows: ReadonlyMap<string, number> } = { theme: undefined, rows: new Map() };
let styled = false;
/**
 * Monaco's own themes match semantic tokens with their rules for Monaco's
 * languages, and never ask for any. All its themes answer with ours instead.
 */
function styleSemanticTokens(): void {
  if (styled) return;
  styled = true;
  const prototype = Object.getPrototypeOf(StandaloneServices.get(IStandaloneThemeService).getColorTheme()) as object;
  Object.defineProperties(prototype, {
    // A theme sets its own to false when it is made.
    semanticHighlighting: { get: () => semantic.theme?.wanted ?? false, set: () => undefined },
    getTokenStyleMetadata: {
      value: (type: string, modifiers: string[], language: string) => {
        const style = semantic.theme?.styleOf(type, modifiers, language);
        return style && { ...style, foreground: style.foreground && semantic.rows.get(style.foreground.toUpperCase()) };
      },
    },
  });
}

let started = false;

/** Sets Monaco up. Call once, after the workbench services are initialised. */
export function startMonaco(activeEditor: () => monaco.editor.ICodeEditor | null): void {
  if (started) return;
  started = true;
  startWorkers();
  watchLanguages();
  followModelSettings();
  startMonacoServices();
  // Menu items and keybindings act on the active editor even when focus is
  // elsewhere, as in VS Code. Standalone Monaco only knows the focused one.
  const service = StandaloneServices.get(ICodeEditorService);
  const original = service.getActiveCodeEditor.bind(service);
  service.getActiveCodeEditor = () => original() ?? activeEditor();
}

/** The options that animate the editor: the user's, as far as the motion level goes (SRS ANI-2, ANI-4). */
export function editorMotionOptions(scope: SettingsScope = {}): monaco.editor.IEditorOptions {
  const full = motionLevel.value === "full";
  return {
    cursorSmoothCaretAnimation: full ? settings().get("editor.cursorSmoothCaretAnimation", scope) : "off",
    smoothScrolling: full && settings().get<boolean>("editor.smoothScrolling", scope),
    cursorBlinking: caretBlinks.value ? settings().get("editor.cursorBlinking", scope) : "solid",
  };
}

/** VS Code's `editor.*` settings, as Monaco's editor options (same names). */
export function editorOptions(scope: SettingsScope = {}): monaco.editor.IEditorOptions {
  // VS Code's default, which Monaco's standalone build lowers to 2 and VS Code does not offer as a setting.
  const options: Record<string, unknown> = { overviewRulerLanes: 3, ...(settings().get<Record<string, unknown>>("editor", scope) ?? {}) };
  // Model options are applied to the model, not the editor. Whether there is a screen reader is the same for all editors.
  for (const key of ["accessibilitySupport", "tabSize", "insertSpaces", "detectIndentation", "trimAutoWhitespace", "defaultFormatter", "formatOnSave"]) {
    delete options[key];
  }
  // Monaco takes the ligature setting as a list of font features, too.
  if (typeof options.fontFamily === "string") options.fontLigatures = featureSettingsFor(options.fontFamily, options.fontLigatures);
  // For a size it cannot use, Monaco takes its own, which is not the default here.
  if (options.fontSize !== undefined && !(typeof options.fontSize === "number" ? options.fontSize : parseFloat(String(options.fontSize)))) {
    options.fontSize = FONT_SIZE;
  }
  return Object.assign(options, editorMotionOptions(scope));
}

/** The same for a comparison. Two of its settings have the name of one of an editor, and Monaco another for them. */
export function diffEditorOptions(scope: SettingsScope = {}): monaco.editor.IDiffEditorOptions {
  type Settings = Omit<monaco.editor.IDiffEditorOptions, "wordWrap"> & { codeLens?: boolean; wordWrap?: "off" | "on" | "inherit" };
  const { codeLens, wordWrap, ...own } = settings().get<Settings>("diffEditor", scope) ?? {};
  const renamed = { ...(codeLens !== undefined && { diffCodeLens: codeLens }), ...(wordWrap !== undefined && { diffWordWrap: wordWrap }) };
  // Room for the sign of a line that was added or removed, as in VS Code.
  return { ...editorOptions(scope), lineDecorationsWidth: "2ch", ...own, ...renamed };
}

/** What the settings say about indentation and whitespace in a model. */
function indentationFor(model: monaco.editor.ITextModel, path: string | undefined) {
  const scope = { resource: path, language: model.getLanguageId() };
  return {
    tabSize: settings().get<number>("editor.tabSize", scope) ?? 4,
    insertSpaces: settings().get<boolean>("editor.insertSpaces", scope) ?? true,
    trimAutoWhitespace: settings().get<boolean>("editor.trimAutoWhitespace", scope) ?? true,
    detect: settings().get<boolean>("editor.detectIndentation", scope) ?? true,
  };
}
/** What they said when a model last got it, and for which path. */
const applied = new WeakMap<monaco.editor.ITextModel, { path: string | undefined; said: string }>();

/** Indentation and whitespace options for a model, from settings. */
export function applyModelOptions(model: monaco.editor.ITextModel, path: string | undefined): void {
  const said = indentationFor(model, path);
  const { tabSize, insertSpaces, trimAutoWhitespace, detect } = said;
  applied.set(model, { path, said: JSON.stringify(said) });
  if (detect) {
    model.detectIndentation(insertSpaces, tabSize);
    model.updateOptions({ trimAutoWhitespace });
  } else {
    model.updateOptions({ tabSize, indentSize: tabSize, insertSpaces, trimAutoWhitespace });
  }
}

/**
 * Open texts follow these settings when they change (SRS WB-10). While they say
 * the same as before, what the user has chosen for a text stays.
 */
export function followModelSettings(): Disposable {
  return settings().onDidChange((e) => {
    if (!e.affects("editor")) return;
    for (const model of monaco.editor.getModels()) {
      const last = applied.get(model);
      if (last && JSON.stringify(indentationFor(model, last.path)) !== last.said) applyModelOptions(model, last.path);
    }
  });
}
