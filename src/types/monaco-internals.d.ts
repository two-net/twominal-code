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
  export interface IInstantiationService {
    /** Calls a function that gets its services from what it is given first. */
    invokeFunction<A extends unknown[], R>(run: (accessor: never, ...args: A) => R, ...args: A): R;
  }
  export const IInstantiationService: ServiceIdentifier<IInstantiationService>;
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
    getColorTheme(): { getColor(id: string): { toString(): string } | undefined };
  }
  export const IStandaloneThemeService: ServiceIdentifier<IStandaloneThemeService>;
}

/** Monaco's own themes, which ours build on; only tests read them. */
declare module "monaco-editor/editor/standalone/common/themes" {
  import type { editor } from "monaco-editor";
  export const vs: editor.IStandaloneThemeData;
  export const vs_dark: editor.IStandaloneThemeData;
}

declare module "monaco-editor/editor/contrib/format/browser/format" {
  import type { CancellationToken, editor, languages, Range } from "monaco-editor";
  import type { LanguageFeatureRegistry } from "monaco-editor/editor/common/languageFeatureRegistry";
  import type { ExtensionIdentifier } from "monaco-editor/platform/extensions/common/extensions";
  export interface Formatter {
    extensionId?: ExtensionIdentifier;
    displayName?: string;
  }
  type Whole = languages.DocumentFormattingEditProvider & Formatter;
  type Part = languages.DocumentRangeFormattingEditProvider & Formatter;
  type Target = editor.ICodeEditor | editor.ITextModel;
  export namespace FormattingConflicts {
    /** Chooses between the formatters of a text. The mode is 1 if the user asks for it, and 2 if not. */
    function setFormatterSelector(selector: <F extends Formatter>(formatters: readonly F[], model: editor.ITextModel, mode: number) => Promise<F | undefined>): { dispose(): void };
  }
  /** Those for a whole text, and those for parts as if they were. */
  export function getRealAndSyntheticDocumentFormattersOrdered(whole: LanguageFeatureRegistry<Whole>, part: LanguageFeatureRegistry<Part>, model: editor.ITextModel): Whole[];
  export function formatDocumentWithSelectedProvider(accessor: never, target: Target, mode: number, progress: { report(item: unknown): void }, token: CancellationToken, userGesture: boolean): Promise<void>;
  export function formatDocumentWithProvider(accessor: never, provider: Whole, target: Target, mode: number, token: CancellationToken, userGesture: boolean): Promise<boolean>;
  export function formatDocumentRangesWithProvider(accessor: never, provider: Part, target: Target, ranges: readonly Range[], token: CancellationToken, userGesture: boolean): Promise<boolean>;
}

declare module "monaco-editor/editor/contrib/codeAction/browser/codeAction" {
  import type { CancellationToken, editor, languages, Range } from "monaco-editor";
  import type { HierarchicalKind } from "monaco-editor/base/common/hierarchicalKind";
  import type { LanguageFeatureRegistry } from "monaco-editor/editor/common/languageFeatureRegistry";
  import type { CodeActionProvider } from "monaco-editor/editor/common/services/languageFeatures";
  export interface CodeActionItem {
    action: languages.CodeAction;
    provider?: CodeActionProvider;
  }
  export interface CodeActionSet {
    /** Those that can be applied, the best first. */
    readonly validActions: readonly CodeActionItem[];
    dispose(): void;
  }
  export interface CodeActionTrigger {
    /** 1 if the user asks for them, 2 if not. */
    type: number;
    triggerAction: string;
    filter?: { include?: HierarchicalKind; excludes?: readonly HierarchicalKind[]; includeSourceActions?: boolean };
  }
  export function getCodeActions(registry: LanguageFeatureRegistry<CodeActionProvider>, model: editor.ITextModel, range: Range, trigger: CodeActionTrigger, progress: { report(item: unknown): void }, token: CancellationToken): Promise<CodeActionSet>;
  export function applyCodeAction(accessor: never, item: CodeActionItem, reason: string, options: { editor?: editor.ICodeEditor; preview?: boolean }, token: CancellationToken): Promise<void>;
}

declare module "monaco-editor/platform/opener/common/opener" {
  import type { Uri } from "monaco-editor";
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface IOpenerService {
    /** It is asked before those that were there, and says whether it has opened the target. */
    registerOpener(opener: { open(target: string | Uri): Promise<boolean> }): { dispose(): void };
    open(target: string | Uri, options?: { allowCommands?: boolean }): Promise<boolean>;
  }
  /** Takes a place in the text, such as `#L10,3`, off an address. */
  export function extractSelection(uri: Uri): { uri: Uri; selection?: { startLineNumber: number; startColumn: number; endLineNumber?: number; endColumn?: number } };
  export const IOpenerService: ServiceIdentifier<IOpenerService>;
}

declare module "monaco-editor/platform/undoRedo/common/undoRedo" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface IUndoRedoService {
    pushElement(element: object): void;
  }
  export const IUndoRedoService: ServiceIdentifier<IUndoRedoService>;
}

declare module "monaco-editor/editor/common/model/editStack" {
  import type { editor } from "monaco-editor";
  export class SingleModelEditStackElement {
    constructor(label: string, code: string, model: editor.ITextModel, beforeCursorState: null);
  }
  /** One step to undo for many texts. It takes their edits until it is closed. */
  export class MultiModelEditStackElement {
    constructor(label: string, code: string, elements: readonly SingleModelEditStackElement[]);
    close(): void;
  }
}

declare module "monaco-editor/editor/browser/services/codeEditorService" {
  import type { editor, Uri } from "monaco-editor";
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface ICodeEditorService {
    getActiveCodeEditor(): editor.ICodeEditor | null;
    getFocusedCodeEditor(): editor.ICodeEditor | null;
    onCodeEditorAdd(listener: (editor: editor.ICodeEditor) => void): { dispose(): void };
    onCodeEditorRemove(listener: (editor: editor.ICodeEditor) => void): { dispose(): void };
    /** Opens places that are not in the text an editor shows. The last one added is asked first, and null means it does not. */
    registerCodeEditorOpenHandler(
      handler: (
        input: { resource: Uri; options?: { selection?: { startLineNumber: number; startColumn: number; endLineNumber?: number; endColumn?: number }; pinned?: boolean } },
        source: editor.ICodeEditor | null,
        sideBySide?: boolean,
      ) => Promise<editor.ICodeEditor | null>,
    ): { dispose(): void };
  }
  export const ICodeEditorService: ServiceIdentifier<ICodeEditorService>;
}

declare module "monaco-editor/platform/hover/browser/hover" {
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";
  export interface IHoverService {
    hideHover(force?: boolean): void;
  }
  export const IHoverService: ServiceIdentifier<IHoverService>;
}

declare module "monaco-editor/editor/common/languageFeatureRegistry" {
  import type { editor, languages, Uri } from "monaco-editor";
  export class LanguageFeatureRegistry<T> {
    constructor(notebookOf?: (uri: Uri) => { uri: Uri; type: string } | undefined);
    register(selector: languages.LanguageSelector, provider: T): { dispose(): void };
    has(model: editor.ITextModel): boolean;
    /** Those for a model, the closest match first. */
    ordered(model: editor.ITextModel): T[];
    onDidChange(listener: () => void): { dispose(): void };
  }
}

declare module "monaco-editor/base/common/hierarchicalKind" {
  /** Kinds with dots in them: "refactor.extract" is one of "refactor". */
  export class HierarchicalKind {
    constructor(value: string);
    readonly value: string;
    contains(other: HierarchicalKind): boolean;
  }
}

declare module "monaco-editor/base/common/dataTransfer" {
  import type { Uri } from "monaco-editor";
  export interface IDataTransferFile {
    readonly name: string;
    readonly uri?: Uri;
    data(): Promise<Uint8Array>;
  }
  export interface IDataTransferItem {
    asString(): Promise<string>;
    asFile(): IDataTransferFile | undefined;
  }
  export function createStringDataTransferItem(text: string | Promise<string>): IDataTransferItem;
  export function createFileDataTransferItem(name: string, uri: Uri | undefined, data: () => Promise<Uint8Array>): IDataTransferItem;
  export class VSDataTransfer {
    append(type: string, item: IDataTransferItem): void;
    replace(type: string, item: IDataTransferItem): void;
    has(type: string): boolean;
    [Symbol.iterator](): IterableIterator<[type: string, item: IDataTransferItem]>;
  }
}

declare module "monaco-editor/platform/extensions/common/extensions" {
  export class ExtensionIdentifier {
    constructor(value: string);
    readonly value: string;
  }
}

declare module "monaco-editor/editor/common/services/languageFeatures" {
  import type { CancellationToken, editor, IDisposable, IRange, languages, Position, Range, Uri } from "monaco-editor";
  import type { ExtensionIdentifier } from "monaco-editor/platform/extensions/common/extensions";
  import type { HierarchicalKind } from "monaco-editor/base/common/hierarchicalKind";
  import type { LanguageFeatureRegistry } from "monaco-editor/editor/common/languageFeatureRegistry";
  import type { VSDataTransfer } from "monaco-editor/base/common/dataTransfer";
  import type { ServiceIdentifier } from "monaco-editor/platform/instantiation/common/instantiation";

  interface OfExtension {
    extensionId?: ExtensionIdentifier;
    displayName?: string;
  }
  export interface CodeActionProvider extends languages.CodeActionProvider, languages.CodeActionProviderMetadata, OfExtension {}
  export interface InsertionEdit {
    title: string;
    kind: HierarchicalKind;
    insertText: string | { snippet: string };
    additionalEdit?: languages.WorkspaceEdit;
    yieldTo?: { kind: HierarchicalKind }[];
  }
  export interface InsertionSession<E> extends IDisposable {
    edits: readonly E[];
  }
  export interface DocumentDropEditProvider {
    id?: string;
    dropMimeTypes?: readonly string[];
    providedDropEditKinds?: readonly HierarchicalKind[];
    provideDocumentDropEdits(model: editor.ITextModel, position: Position, data: VSDataTransfer, token: CancellationToken): Promise<InsertionSession<InsertionEdit> | undefined>;
    resolveDocumentDropEdit?(edit: InsertionEdit, token: CancellationToken): Promise<InsertionEdit>;
  }
  export interface DocumentPasteEditProvider {
    id?: string;
    copyMimeTypes: readonly string[];
    pasteMimeTypes: readonly string[];
    providedPasteEditKinds: readonly HierarchicalKind[];
    prepareDocumentPaste?(model: editor.ITextModel, ranges: readonly IRange[], data: VSDataTransfer, token: CancellationToken): Promise<VSDataTransfer | undefined>;
    provideDocumentPasteEdits?(model: editor.ITextModel, ranges: readonly IRange[], data: VSDataTransfer, context: { only?: HierarchicalKind; triggerKind: number }, token: CancellationToken): Promise<InsertionSession<InsertionEdit> | undefined>;
    resolveDocumentPasteEdit?(edit: InsertionEdit, token: CancellationToken): Promise<InsertionEdit>;
  }
  export interface ILanguageFeaturesService {
    readonly completionProvider: LanguageFeatureRegistry<languages.CompletionItemProvider>;
    readonly inlineCompletionsProvider: LanguageFeatureRegistry<languages.InlineCompletionsProvider>;
    readonly codeActionProvider: LanguageFeatureRegistry<CodeActionProvider>;
    readonly codeLensProvider: LanguageFeatureRegistry<languages.CodeLensProvider>;
    readonly definitionProvider: LanguageFeatureRegistry<languages.DefinitionProvider>;
    readonly declarationProvider: LanguageFeatureRegistry<languages.DeclarationProvider>;
    readonly typeDefinitionProvider: LanguageFeatureRegistry<languages.TypeDefinitionProvider>;
    readonly implementationProvider: LanguageFeatureRegistry<languages.ImplementationProvider>;
    readonly referenceProvider: LanguageFeatureRegistry<languages.ReferenceProvider>;
    readonly hoverProvider: LanguageFeatureRegistry<languages.HoverProvider>;
    readonly documentHighlightProvider: LanguageFeatureRegistry<languages.DocumentHighlightProvider>;
    readonly documentSymbolProvider: LanguageFeatureRegistry<languages.DocumentSymbolProvider>;
    readonly renameProvider: LanguageFeatureRegistry<languages.RenameProvider>;
    readonly documentSemanticTokensProvider: LanguageFeatureRegistry<languages.DocumentSemanticTokensProvider>;
    readonly documentRangeSemanticTokensProvider: LanguageFeatureRegistry<languages.DocumentRangeSemanticTokensProvider>;
    readonly documentFormattingEditProvider: LanguageFeatureRegistry<languages.DocumentFormattingEditProvider & OfExtension>;
    readonly documentRangeFormattingEditProvider: LanguageFeatureRegistry<languages.DocumentRangeFormattingEditProvider & OfExtension>;
    readonly onTypeFormattingEditProvider: LanguageFeatureRegistry<languages.OnTypeFormattingEditProvider>;
    readonly signatureHelpProvider: LanguageFeatureRegistry<languages.SignatureHelpProvider>;
    readonly linkProvider: LanguageFeatureRegistry<languages.LinkProvider>;
    readonly colorProvider: LanguageFeatureRegistry<languages.DocumentColorProvider>;
    readonly inlayHintsProvider: LanguageFeatureRegistry<languages.InlayHintsProvider>;
    readonly foldingRangeProvider: LanguageFeatureRegistry<languages.FoldingRangeProvider>;
    readonly selectionRangeProvider: LanguageFeatureRegistry<languages.SelectionRangeProvider>;
    readonly linkedEditingRangeProvider: LanguageFeatureRegistry<languages.LinkedEditingRangeProvider>;
    readonly documentDropEditProvider: LanguageFeatureRegistry<DocumentDropEditProvider>;
    readonly documentPasteEditProvider: LanguageFeatureRegistry<DocumentPasteEditProvider>;
    /** Not in Monaco itself: see setNotebookOf. */
    _notebookTypeResolver?: (uri: Uri) => { uri: Uri; type: string } | undefined;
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
  /** A command that does something else by where the focus is: the first that says it did something wins. */
  export interface MultiCommand {
    addImplementation(priority: number, name: string, implementation: (accessor: unknown, ...args: unknown[]) => boolean): { dispose(): void };
  }
  export const UndoCommand: MultiCommand;
  export const RedoCommand: MultiCommand;
  export const SelectAllCommand: MultiCommand;
}

declare module "monaco-editor/editor/contrib/clipboard/browser/clipboard" {
  import type { MultiCommand } from "monaco-editor/editor/browser/editorExtensions";
  // Not where the browser has no such command.
  export const CutAction: MultiCommand | undefined;
  export const CopyAction: MultiCommand | undefined;
  export const PasteAction: MultiCommand | undefined;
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
    /** Extensions of marked. `postprocess` gets the HTML before it is sanitized. */
    markedExtensions?: { hooks?: { postprocess?: (html: string) => string } }[];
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
    static readonly CommandPalette: MenuId;
  }
  interface Place {
    when?: ContextKeyExpression;
    group?: string;
    order?: number;
  }
  export const MenuRegistry: {
    getMenuItems(menu: MenuId): readonly (Place & { command?: { id: string; title: string | { value: string } } })[];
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
    /** Text as it has to stand in a snippet to mean itself. */
    static escape(value: string): string;
    /** Its `toString` is the text, with the defaults of its places. */
    parse(value: string, insertFinalTabstop?: boolean, enforceFinalTabstop?: boolean): { toString(): string };
  }
}

declare module "monaco-editor/editor/contrib/snippet/browser/snippetController2" {
  import type { editor, IRange } from "monaco-editor";
  export class SnippetController2 {
    static get(editor: editor.ICodeEditor): SnippetController2 | null;
    /** In place of what is selected, or of each range given. */
    insert(template: string | readonly { range: IRange; template: string; keepWhitespace?: boolean }[], options?: { overwriteBefore?: number; overwriteAfter?: number; undoStopBefore?: boolean; undoStopAfter?: boolean; adjustWhitespace?: boolean; clipboardText?: string }): void;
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
    dispose(): void;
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

declare module "monaco-editor/platform/registry/common/platform" {
  export const Registry: { as<T>(id: string): T };
}

declare module "monaco-editor/base/common/color" {
  export class Color {
    static fromHex(hex: string): Color;
    /** For CSS. */
    toString(): string;
  }
}

declare module "monaco-editor/platform/theme/common/colorUtils" {
  import type { Color } from "monaco-editor/base/common/color";
  export const Extensions: { readonly ColorContribution: string };
  /** What a colour that is made from others asks about them. */
  export interface ColorSource {
    readonly type: "light" | "dark" | "hcLight" | "hcDark";
    getColor(id: string): Color | undefined;
    defines(id: string): boolean;
  }
  export interface IColorRegistry {
    getColors(): { id: string; description: string }[];
    /** What VS Code has for a colour that a theme leaves out. */
    resolveDefaultColor(id: string, theme: ColorSource): Color | undefined;
  }
}

declare module "monaco-editor/editor/browser/stableEditorScroll" {
  import type { editor } from "monaco-editor";
  /** Where the first visible line is, to put it there again. */
  export class StableEditorScrollState {
    static capture(editor: editor.ICodeEditor): StableEditorScrollState;
    restore(editor: editor.ICodeEditor): void;
  }
}
