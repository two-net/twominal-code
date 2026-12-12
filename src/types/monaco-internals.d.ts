// Types for the parts of Monaco's bundled VS Code platform that the workbench
// uses: the keybinding resolver, context keys and commands. Monaco ships these
// modules without declarations, so only what we call is declared here.
// `monaco-editor` is pinned to an exact version in package.json because these
// are internals; check them when upgrading.

declare module "monaco-editor/platform/instantiation/common/instantiation" {
  export interface ServiceIdentifier<T> {
    (...args: unknown[]): void;
    type: T;
  }
  export function createDecorator<T>(serviceId: string): ServiceIdentifier<T>;
}

declare module "monaco-editor/editor/standalone/browser/standaloneServices" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export namespace StandaloneServices {
    function get<T>(id: ServiceIdentifier<T>): T;
    function initialize(overrides: Record<string, unknown>): unknown;
  }
}

declare module "monaco-editor/base/common/codicons" {}

declare module "monaco-editor/base/common/codiconsUtil" {
  /** The characters of the codicon font, by the names of the icons. */
  export function getCodiconFontCharacters(): Record<string, number>;
}

declare module "monaco-editor/base/common/lifecycle" {
  export interface IDisposable {
    dispose(): void;
  }
}

declare module "monaco-editor/platform/contextkey/common/contextkey" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  import type { IDisposable } from "monaco-editor/base/common/lifecycle";

  export interface ContextKeyExpression {
    serialize(): string;
    evaluate(context: { getValue(key: string): unknown }): boolean;
    keys(): string[];
  }
  export const ContextKeyExpr: {
    deserialize(expr: string | null | undefined): ContextKeyExpression | undefined;
  };
  export interface IContextKey<T> {
    set(value: T): void;
    reset(): void;
    get(): T | undefined;
  }
  export interface IContextKeyChangeEvent {
    affectsSome(keys: { has(key: string): boolean }): boolean;
  }
  export interface IScopedContextKeyService extends IContextKeyService, IDisposable {}
  export interface IContextKeyService {
    createKey<T>(key: string, defaultValue: T | undefined): IContextKey<T>;
    contextMatchesRules(rules: ContextKeyExpression | undefined): boolean;
    getContextKeyValue<T>(key: string): T | undefined;
    createScoped(target: HTMLElement): IScopedContextKeyService;
    onDidChangeContext(listener: (e: IContextKeyChangeEvent) => void): IDisposable;
  }
  export const IContextKeyService: ServiceIdentifier<IContextKeyService>;
}

declare module "monaco-editor/platform/contextkey/browser/contextKeyService" {
  import type { IContextKeyService } from "monaco-editor/platform/contextkey/common/contextkey";
  import type { IDisposable } from "monaco-editor/base/common/lifecycle";
  /** What it needs to know the values of `config.*` keys. */
  export interface ConfigurationForKeys {
    getValue(key: string): unknown;
    /** `source` 7: the defaults changed. */
    onDidChangeConfiguration(listener: (e: { source: number; affectedKeys: Iterable<string> }) => void): IDisposable;
  }
  export const ContextKeyService: new (configuration: ConfigurationForKeys) => IContextKeyService;
}

declare module "monaco-editor/platform/commands/common/commands" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  import type { IDisposable } from "monaco-editor/base/common/lifecycle";

  export interface ICommand {
    id: string;
    handler: (accessor: unknown, ...args: unknown[]) => unknown;
  }
  export const CommandsRegistry: {
    registerCommand(id: string, handler: (accessor: unknown, ...args: unknown[]) => unknown): IDisposable;
    getCommand(id: string): ICommand | undefined;
    getCommands(): Map<string, ICommand>;
  };
  export interface ICommandService {
    executeCommand<T = unknown>(commandId: string, ...args: unknown[]): Promise<T | undefined>;
    onDidExecuteCommand(listener: (e: { commandId: string; args: unknown[] }) => void): IDisposable;
  }
  export const ICommandService: ServiceIdentifier<ICommandService>;
}

declare module "monaco-editor/base/common/keybindings" {
  export interface ResolvedChord {
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
    readonly keyLabel: string | null;
  }
  export interface ResolvedKeybinding {
    getLabel(): string | null;
    getAriaLabel(): string | null;
    getElectronAccelerator(): string | null;
    getUserSettingsLabel(): string | null;
    hasMultipleChords(): boolean;
    getChords(): ResolvedChord[];
  }
  export interface Keybinding {
    readonly chords: unknown[];
  }
  export function decodeKeybinding(keybinding: number | number[], os: number): Keybinding | null;
}

declare module "monaco-editor/base/common/keyCodes" {
  export const KeyCodeUtils: {
    fromUserSettings(key: string): number;
    toUserSettingsUS(keyCode: number): string;
  };
  export function KeyChord(firstPart: number, secondPart: number): number;
}

declare module "monaco-editor/platform/keybinding/common/keybindingsRegistry" {
  import type { IDisposable } from "monaco-editor/base/common/lifecycle";
  import type { ContextKeyExpression } from "monaco-editor/platform/contextkey/common/contextkey";
  import type { Keybinding } from "monaco-editor/base/common/keybindings";

  export interface IKeybindings {
    primary?: number;
    secondary?: number[];
    win?: { primary: number; secondary?: number[] };
    linux?: { primary: number; secondary?: number[] };
    mac?: { primary: number; secondary?: number[] };
  }
  export interface IKeybindingRule extends IKeybindings {
    id: string;
    weight: number;
    args?: unknown;
    when?: ContextKeyExpression | null | undefined;
  }
  export interface IKeybindingItem {
    keybinding: Keybinding | null;
    command: string | null;
    commandArgs?: unknown;
    when: ContextKeyExpression | null | undefined;
    weight1: number;
    weight2: number;
  }
  export const KeybindingsRegistry: {
    registerKeybindingRule(rule: IKeybindingRule): IDisposable;
    getDefaultKeybindings(): IKeybindingItem[];
  };
}

declare module "monaco-editor/platform/keybinding/common/keybinding" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  import type { IDisposable } from "monaco-editor/base/common/lifecycle";
  import type { ResolvedKeybinding } from "monaco-editor/base/common/keybindings";
  import type { ContextKeyExpression } from "monaco-editor/platform/contextkey/common/contextkey";

  export interface ResolvedKeybindingItem {
    readonly resolvedKeybinding: ResolvedKeybinding | undefined;
    readonly command: string | null;
    readonly commandArgs: unknown;
    readonly when: ContextKeyExpression | undefined;
    readonly isDefault: boolean;
  }
  /** `kind`: 0 no matching keybinding, 1 more chords needed, 2 found. */
  export type ResolutionResult =
    | { kind: 0 }
    | { kind: 1 }
    | { kind: 2; commandId: string | null; commandArgs: unknown; isBubble: boolean };

  export interface IKeybindingService {
    dispatchEvent(e: unknown, target: EventTarget | null): boolean;
    softDispatch(e: unknown, target: EventTarget | null): ResolutionResult;
    /** True between the chords of a multi-chord keybinding. */
    readonly inChordMode: boolean;
    lookupKeybinding(commandId: string): ResolvedKeybinding | undefined;
    getKeybindings(): readonly ResolvedKeybindingItem[];
    getDefaultKeybindings(): readonly ResolvedKeybindingItem[];
    onDidUpdateKeybindings(listener: () => void): IDisposable;
    /** The keybinding a keyboard event (a StandardKeyboardEvent) is. */
    resolveKeyboardEvent(e: unknown): ResolvedKeybinding;
    /** StandaloneKeybindingService only. */
    updateResolver(): void;
  }
  export const IKeybindingService: ServiceIdentifier<IKeybindingService>;
}

declare module "monaco-editor/base/browser/keyboardEvent" {
  export class StandardKeyboardEvent {
    constructor(source: KeyboardEvent);
    readonly target: HTMLElement;
    preventDefault(): void;
    stopPropagation(): void;
  }
}

declare module "monaco-editor/platform/notification/common/notification" {
  export class NoOpNotification {}
}

declare module "monaco-editor/platform/configuration/common/configuration" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface IConfigurationService {
    updateValue(key: string, value: unknown): Promise<void>;
  }
  export const IConfigurationService: ServiceIdentifier<IConfigurationService>;
}

declare module "monaco-editor/editor/standalone/common/standaloneTheme" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  import type { IDisposable } from "monaco-editor/base/common/lifecycle";
  export interface IStandaloneThemeService {
    registerEditorContainer(domNode: HTMLElement): IDisposable;
  }
  export const IStandaloneThemeService: ServiceIdentifier<IStandaloneThemeService>;
}

/** Monaco's own themes, which ours build on; only tests read them. */
declare module "monaco-editor/editor/standalone/common/themes" {
  import type { editor } from "monaco-editor";
  export const vs: editor.IStandaloneThemeData;
  export const vs_dark: editor.IStandaloneThemeData;
}

declare module "monaco-editor/editor/browser/services/codeEditorService" {
  import type { editor } from "monaco-editor";
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface ICodeEditorService {
    getActiveCodeEditor(): editor.ICodeEditor | null;
    getFocusedCodeEditor(): editor.ICodeEditor | null;
  }
  export const ICodeEditorService: ServiceIdentifier<ICodeEditorService>;
}

declare module "monaco-editor/editor/common/services/languageFeatures" {
  import type { editor, languages } from "monaco-editor";
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface ILanguageFeaturesService {
    documentFormattingEditProvider: {
      ordered(model: editor.ITextModel): languages.DocumentFormattingEditProvider[];
    };
    documentRangeFormattingEditProvider: {
      ordered(model: editor.ITextModel): languages.DocumentRangeFormattingEditProvider[];
    };
    documentSymbolProvider: {
      ordered(model: editor.ITextModel): languages.DocumentSymbolProvider[];
    };
  }
  export const ILanguageFeaturesService: ServiceIdentifier<ILanguageFeaturesService>;
}

declare module "monaco-editor/editor/contrib/find/browser/replacePattern" {
  export interface ReplacePattern {
    readonly hasReplacementPatterns: boolean;
    /** `matches`: the whole match first, then the groups. */
    buildReplaceString(matches: string[] | null, preserveCase?: boolean): string;
  }
  /** VS Code's replace strings: `$1`, `$&`, `\n`, `\t` and `\u` `\U` `\l` `\L`. */
  export function parseReplaceString(replaceString: string): ReplacePattern;
}

declare module "monaco-editor/editor/common/core/wordHelper" {
  /** The characters that separate words for "Match Whole Word". */
  export const USUAL_WORD_SEPARATORS: string;
}

declare module "monaco-editor/base/common/search" {
  /** `pattern` with the case of `matches[0]` (all upper, all lower, capitalised). */
  export function buildReplaceStringWithCasePreserved(matches: string[] | null, pattern: string): string;
}

declare module "monaco-editor/editor/browser/editorExtensions" {
  export namespace EditorExtensionsRegistry {
    /** Every editor action (Format Document, Fold All, ...), with its label. */
    function getEditorActions(): readonly { id: string; label: string; alias: string }[];
  }
}

declare module "monaco-editor/platform/markers/common/markers" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  import type * as monaco from "monaco-editor";
  export interface IMarkerService {
    /** Replaces `owner`'s markers of one resource, open in an editor or not. */
    changeOne(owner: string, resource: monaco.Uri, markers: monaco.editor.IMarkerData[]): void;
    remove(owner: string, resources: monaco.Uri[]): void;
    read(filter?: { owner?: string; resource?: monaco.Uri; take?: number }): monaco.editor.IMarker[];
  }
  export const IMarkerService: ServiceIdentifier<IMarkerService>;
}

declare module "monaco-editor/editor/common/diff/linesDiffComputers" {
  interface LineRange {
    readonly startLineNumber: number;
    readonly endLineNumberExclusive: number;
  }
  export const linesDiffComputers: {
    getDefault(): {
      computeDiff(
        originalLines: string[],
        modifiedLines: string[],
        options: { ignoreTrimWhitespace: boolean; maxComputationTimeMs: number; computeMoves: boolean },
      ): { readonly changes: readonly { readonly original: LineRange; readonly modified: LineRange }[]; readonly hitTimeout: boolean };
    };
  };
}

declare module "monaco-editor/base/browser/markdownRenderer" {
  export interface MarkdownRenderOptions {
    codeBlockRendererSync?: (languageId: string, value: string, raw?: string) => HTMLElement;
    actionHandler?: (linkContent: string) => void;
    /** Closes what a message that still streams in has left open. */
    fillInIncompleteTokens?: boolean;
    sanitizerConfig?: { replaceWithPlaintext?: boolean; remoteImageIsAllowed?: (uri: unknown) => boolean };
  }
  /** Renders, sanitized, into `target`, in place of what was there. */
  export function renderMarkdown(
    markdown: { value: string; isTrusted?: boolean; supportHtml?: boolean; supportThemeIcons?: boolean },
    options?: MarkdownRenderOptions,
    target?: HTMLElement,
  ): { element: HTMLElement; dispose(): void };
}

declare module "monaco-editor/platform/actions/common/actions" {
  import type { ContextKeyExpression } from "monaco-editor/platform/contextkey/common/contextkey";
  export class MenuId {
    constructor(id: string);
    /** The editor's context menu. */
    static readonly EditorContext: MenuId;
  }
  interface Place {
    when?: ContextKeyExpression;
    group?: string;
    order?: number;
  }
  export const MenuRegistry: {
    appendMenuItem(menu: MenuId, item: Place & ({ command: { id: string; title: string; precondition?: ContextKeyExpression } } | { title: string; submenu: MenuId })): { dispose(): void };
  };
}

declare module "monaco-editor/editor/common/languages/modesRegistry" {
  import type { languages } from "monaco-editor";
  export const ModesRegistry: { registerLanguage(language: languages.ILanguageExtensionPoint): { dispose(): void } };
}

declare module "monaco-editor/editor/common/languages/language" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface ILanguageService {
    readonly languageIdCodec: { encodeLanguageId(language: string): number; decodeLanguageId(id: number): string };
    onDidRequestBasicLanguageFeatures(listener: (language: string) => void): { dispose(): void };
    requestBasicLanguageFeatures(language: string): void;
  }
  export const ILanguageService: ServiceIdentifier<ILanguageService>;
}

declare module "monaco-editor/editor/contrib/snippet/browser/snippetParser" {
  export class SnippetParser {
    /** Its `toString` is the text, with the defaults of its places. */
    parse(value: string, insertFinalTabstop?: boolean, enforceFinalTabstop?: boolean): { toString(): string };
  }
}

declare module "monaco-editor/editor/contrib/snippet/browser/snippetController2" {
  import type { editor } from "monaco-editor";
  export class SnippetController2 {
    static get(editor: editor.ICodeEditor): SnippetController2 | null;
    /** In place of what is selected. */
    insert(template: string, options?: { overwriteBefore?: number; overwriteAfter?: number; undoStopBefore?: boolean; undoStopAfter?: boolean; adjustWhitespace?: boolean }): void;
  }
}

declare module "monaco-editor/editor/common/languages/languageConfigurationRegistry" {
  import type { languages } from "monaco-editor";
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface ILanguageConfigurationService {
    onDidChange(listener: (event: { affects(languageId: string): boolean }) => void): { dispose(): void };
    getLanguageConfiguration(languageId: string): { getWordDefinition(): RegExp };
    register(language: string, configuration: languages.LanguageConfiguration, priority?: number): { dispose(): void };
  }
  export const ILanguageConfigurationService: ServiceIdentifier<ILanguageConfigurationService>;
}

declare module "monaco-editor/editor/common/languages" {
  export interface IState {
    clone(): IState;
    equals(other: IState): boolean;
  }
  export class EncodedTokenizationResult {
    constructor(tokens: Uint32Array, fonts: readonly unknown[], endState: IState);
    readonly tokens: Uint32Array;
    readonly endState: IState;
  }
  export interface ITokenizationSupport {
    getInitialState(): IState;
    tokenize(line: string, hasEOL: boolean, state: IState): unknown;
    tokenizeEncoded(line: string, hasEOL: boolean, state: IState): EncodedTokenizationResult;
  }
  export const TokenizationRegistry: {
    get(language: string): ITokenizationSupport | null;
    getOrCreate(language: string): Promise<ITokenizationSupport | null>;
    registerFactory(language: string, factory: { readonly tokenizationSupport: Promise<ITokenizationSupport | null> }): { dispose(): void };
    getColorMap(): unknown[] | null;
  };
}

declare module "monaco-editor/languages/features/json/jsonMode" {
  import type { json } from "monaco-editor";
  export function setupMode(defaults: typeof json.jsonDefaults): void;
}

declare module "monaco-editor/languages/features/typescript/tsMode" {
  import type { languages, typescript, Uri } from "monaco-editor";
  type Worker = (...uris: Uri[]) => Promise<unknown>;
  export class WorkerManager {
    constructor(mode: string, defaults: typescript.LanguageServiceDefaults);
    getLanguageServiceWorker(...uris: Uri[]): Promise<unknown>;
  }
  export class LibFiles {
    constructor(worker: Worker);
  }
  export const SuggestAdapter: new (worker: Worker) => languages.CompletionItemProvider;
  export const SignatureHelpAdapter: new (worker: Worker) => languages.SignatureHelpProvider;
  export const QuickInfoAdapter: new (worker: Worker) => languages.HoverProvider;
  export const DocumentHighlightAdapter: new (worker: Worker) => languages.DocumentHighlightProvider;
  export const DefinitionAdapter: new (libraries: LibFiles, worker: Worker) => languages.DefinitionProvider;
  export const ReferenceAdapter: new (libraries: LibFiles, worker: Worker) => languages.ReferenceProvider;
  export const OutlineAdapter: new (worker: Worker) => languages.DocumentSymbolProvider;
  export const RenameAdapter: new (libraries: LibFiles, worker: Worker) => languages.RenameProvider;
  export const FormatAdapter: new (worker: Worker) => languages.DocumentRangeFormattingEditProvider;
  export const FormatOnTypeAdapter: new (worker: Worker) => languages.OnTypeFormattingEditProvider;
  export const DiagnosticsAdapter: new (libraries: LibFiles, defaults: typescript.LanguageServiceDefaults, selector: string, worker: Worker) => { dispose(): void };
}
