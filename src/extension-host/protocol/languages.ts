// What the window and the extension host say to each other about languages
// (SRS EXT-6). Numbers of kinds are the API's own, and so are places: lines
// and characters count from zero.
//
// What an extension gave back can have parts that only it knows, such as the
// arguments of a command. The host keeps those, in numbered lists, and the
// window says when it needs a list no more.

import type { Token } from "./rpc";
import type { EditData, MarkdownData, RangeData, TextEditData, UriLike } from "./services";

export type PositionData = readonly [line: number, character: number];

/** One of the filters of a selector; a language alone is one, too. */
export interface FilterData {
  language?: string;
  scheme?: string;
  pattern?: string | { base: string; pattern: string };
  notebookType?: string;
}

/** One thing in a list that the host keeps. */
export type KeptData = readonly [list: number, index: number];

export interface CommandData {
  id: string;
  title: string;
  tooltip?: string;
  /** It has arguments, and the host has them: `runKept` runs it. */
  kept?: KeptData;
  /** Those of a command of the window's. */
  args?: unknown[];
}

/** Every kind of provider, with what is known of one from the start. */
export interface ProviderOptions {
  completion: { triggers: string[]; resolves: boolean };
  inlineCompletion: object;
  codeAction: { kinds?: string[]; resolves: boolean; documentation?: { kind: string; command: CommandData }[] };
  codeLens: { resolves: boolean };
  definition: object;
  declaration: object;
  typeDefinition: object;
  implementation: object;
  references: object;
  hover: object;
  evaluatableExpression: object;
  inlineValues: object;
  highlights: object;
  symbols: { label?: string };
  workspaceSymbols: { resolves: boolean };
  rename: { prepares: boolean };
  semanticTokens: LegendData;
  rangeSemanticTokens: LegendData;
  format: object;
  formatRange: { many: boolean };
  formatOnType: { triggers: string[] };
  signatureHelp: { triggers: string[]; retriggers: string[] };
  links: { resolves: boolean };
  colors: object;
  inlayHints: { resolves: boolean };
  folding: object;
  selectionRanges: object;
  callHierarchy: object;
  typeHierarchy: object;
  linkedEditing: object;
  drop: { kinds?: string[]; types: string[]; resolves: boolean };
  paste: { kinds: string[]; copyTypes?: string[]; pasteTypes?: string[]; prepares: boolean; provides: boolean; resolves: boolean };
}
export type Feature = keyof ProviderOptions;
export interface LegendData {
  types: string[];
  modifiers: string[];
}

export interface LocationData {
  uri: UriLike;
  range: RangeData;
  /** What stands for it where it was asked, and its name at the place itself. */
  origin?: RangeData;
  selection?: RangeData;
}

export interface HoverData {
  contents: MarkdownData[];
  range?: RangeData;
  /** One that can say more or less about the same. It is asked for with the number. */
  levels?: { id: number; more: boolean; less: boolean };
}
/** The same again, with more (1) or less (-1) than the hover with this number said. */
export interface HoverStep {
  from: number;
  delta: number;
}

export interface CompletionData {
  label: string | { label: string; detail?: string; description?: string };
  kind?: number;
  tags?: number[];
  detail?: string;
  documentation?: string | MarkdownData;
  sortText?: string;
  filterText?: string;
  preselect?: boolean;
  /** The label, if there is none. */
  insertText?: string;
  snippet?: boolean;
  keepWhitespace?: boolean;
  /** Where it goes when it is inserted, and when it replaces; the list's if there is none. */
  ranges?: readonly [RangeData, RangeData];
  commitCharacters?: string[];
  edits?: TextEditData[];
  command?: CommandData;
}
export interface CompletionListData {
  list: number;
  incomplete: boolean;
  ranges: readonly [RangeData, RangeData];
  items: CompletionData[];
}

export interface InlineCompletionData {
  text: string;
  snippet: boolean;
  filterText?: string;
  range?: RangeData;
  command?: CommandData;
}

export interface DiagnosticData {
  range: RangeData;
  message: string;
  severity: number;
  source?: string;
  code?: string | { value: string; target: UriLike };
  tags?: number[];
  related?: { uri: UriLike; range: RangeData; message: string }[];
}

export interface CodeActionData {
  title: string;
  kind?: string;
  edit?: EditData[];
  command?: CommandData;
  diagnostics?: DiagnosticData[];
  isPreferred?: boolean;
  /** Why it cannot be done. */
  disabled?: string;
}

export interface CodeLensData {
  range: RangeData;
  command?: CommandData;
}

export interface SymbolData {
  name: string;
  detail: string;
  kind: number;
  tags?: number[];
  container?: string;
  range: RangeData;
  selection: RangeData;
  children?: SymbolData[];
}
export interface WorkspaceSymbolData {
  name: string;
  kind: number;
  tags?: number[];
  container?: string;
  uri: UriLike;
  /** Without one, resolving the symbol gives it. */
  range?: RangeData;
}

/** An edit, or why there is none. */
export type RenameData = { edits: EditData[] } | { reason: string };
export type RenameStartData = { range: RangeData; text: string } | { reason: string };

/** Five numbers for each token, as in the API; or what has changed since the last ones. */
export type TokensData = { id?: string; data: Uint8Array } | { id?: string; edits: { start: number; deleteCount: number; data?: Uint8Array }[] };

export interface SignatureHelpData {
  signatures: { label: string; documentation?: string | MarkdownData; parameters: { label: string | readonly [number, number]; documentation?: string | MarkdownData }[]; activeParameter?: number }[];
  activeSignature: number;
  activeParameter: number;
}

export interface LinkData {
  range: RangeData;
  target?: string;
  tooltip?: string;
}

/** Red, green, blue and alpha, from 0 to 1. */
export type ColorData = readonly [number, number, number, number];
export interface ColorPresentationData {
  label: string;
  edit?: TextEditData;
  more?: TextEditData[];
}

export interface InlayHintData {
  at: PositionData;
  label: string | { value: string; tooltip?: string | MarkdownData; location?: LocationData; command?: CommandData }[];
  kind?: number;
  tooltip?: string | MarkdownData;
  edits?: TextEditData[];
  paddingLeft?: boolean;
  paddingRight?: boolean;
}

/** The lines it goes from and to, and its kind: 1 comment, 2 imports, 3 region. */
export type FoldingData = readonly [start: number, end: number, kind?: number];

export interface HierarchyItemData {
  key: KeptData;
  kind: number;
  tags?: number[];
  name: string;
  detail?: string;
  uri: UriLike;
  range: RangeData;
  selection: RangeData;
}
/** An item of a hierarchy beside another, with the calls between them. */
export interface HierarchyLinkData {
  item: HierarchyItemData;
  /** Undefined for types. */
  calls?: RangeData[];
}
export type HierarchyDirection = "incoming" | "outgoing" | "supertypes" | "subtypes";

/** What is pasted or dropped, by kind. The content of a file is asked for. */
export interface TransferData {
  id: number;
  items: { type: string; text?: string; file?: { name: string; uri?: UriLike } }[];
}
export interface InsertionData {
  title?: string;
  kind?: string;
  text: string;
  snippet: boolean;
  yieldTo?: string[];
  edits?: EditData[];
}

export type InlineValueData =
  | { kind: "text"; range: RangeData; text: string }
  | { kind: "variable"; range: RangeData; name?: string; caseSensitive: boolean }
  | { kind: "expression"; range: RangeData; expression?: string };

export interface Kept<T> {
  list: number;
  items: T[];
}

export interface FormattingData {
  tabSize: number;
  insertSpaces: boolean;
}

/** Regular expressions do not travel as such. */
export interface RegExpData {
  source: string;
  flags: string;
}

/** What the host's providers answer, each by its number. Undefined: nothing to say. */
export interface HostLanguages {
  /** Diagnostics that others than extensions have found; none of a file if the list is empty. */
  onMarkers(files: { uri: UriLike; diagnostics: DiagnosticData[] }[]): void;
  onRelease(list: number): void;
  runKept(command: KeptData, args: unknown[]): Promise<unknown>;

  completion(id: number, uri: UriLike, at: PositionData, context: { trigger: number; character?: string }, token?: Token): Promise<CompletionListData | undefined>;
  resolveCompletion(id: number, item: KeptData, token?: Token): Promise<CompletionData | undefined>;
  inlineCompletion(id: number, uri: UriLike, at: PositionData, context: { trigger: number; selected?: { range: RangeData; text: string } }, token?: Token): Promise<Kept<InlineCompletionData> | undefined>;
  codeAction(id: number, uri: UriLike, range: RangeData, context: { trigger: number; only?: string; selection: boolean }, token?: Token): Promise<Kept<CodeActionData> | undefined>;
  resolveCodeAction(id: number, item: KeptData, token?: Token): Promise<CodeActionData | undefined>;
  codeLens(id: number, uri: UriLike, token?: Token): Promise<Kept<CodeLensData> | undefined>;
  resolveCodeLens(id: number, item: KeptData, token?: Token): Promise<CodeLensData | undefined>;
  /** For the five features that answer with places. */
  locations(id: number, uri: UriLike, at: PositionData, context?: { declaration: boolean }, token?: Token): Promise<LocationData[] | undefined>;
  hover(id: number, uri: UriLike, at: PositionData, step: HoverStep | undefined, token?: Token): Promise<HoverData | undefined>;
  evaluatableExpression(id: number, uri: UriLike, at: PositionData, token?: Token): Promise<{ range: RangeData; expression?: string } | undefined>;
  inlineValues(id: number, uri: UriLike, range: RangeData, context: { frameId: number; stopped: RangeData }, token?: Token): Promise<InlineValueData[] | undefined>;
  highlights(id: number, uri: UriLike, at: PositionData, token?: Token): Promise<{ range: RangeData; kind?: number }[] | undefined>;
  symbols(id: number, uri: UriLike, token?: Token): Promise<SymbolData[] | undefined>;
  workspaceSymbols(id: number, query: string, token?: Token): Promise<Kept<WorkspaceSymbolData> | undefined>;
  resolveWorkspaceSymbol(id: number, item: KeptData, token?: Token): Promise<WorkspaceSymbolData | undefined>;
  rename(id: number, uri: UriLike, at: PositionData, name: string, token?: Token): Promise<RenameData | undefined>;
  prepareRename(id: number, uri: UriLike, at: PositionData, token?: Token): Promise<RenameStartData | undefined>;
  semanticTokens(id: number, uri: UriLike, previous: string | undefined, token?: Token): Promise<TokensData | undefined>;
  rangeSemanticTokens(id: number, uri: UriLike, range: RangeData, token?: Token): Promise<TokensData | undefined>;
  format(id: number, uri: UriLike, options: FormattingData, token?: Token): Promise<TextEditData[] | undefined>;
  formatRange(id: number, uri: UriLike, ranges: RangeData[], options: FormattingData, token?: Token): Promise<TextEditData[] | undefined>;
  formatOnType(id: number, uri: UriLike, at: PositionData, character: string, options: FormattingData, token?: Token): Promise<TextEditData[] | undefined>;
  signatureHelp(id: number, uri: UriLike, at: PositionData, context: { trigger: number; character?: string; again: boolean; active?: SignatureHelpData }, token?: Token): Promise<SignatureHelpData | undefined>;
  links(id: number, uri: UriLike, token?: Token): Promise<Kept<LinkData> | undefined>;
  resolveLink(id: number, item: KeptData, token?: Token): Promise<LinkData | undefined>;
  colors(id: number, uri: UriLike, token?: Token): Promise<{ range: RangeData; color: ColorData }[] | undefined>;
  colorPresentations(id: number, uri: UriLike, range: RangeData, color: ColorData, token?: Token): Promise<ColorPresentationData[] | undefined>;
  inlayHints(id: number, uri: UriLike, range: RangeData, token?: Token): Promise<Kept<InlayHintData> | undefined>;
  resolveInlayHint(id: number, item: KeptData, token?: Token): Promise<InlayHintData | undefined>;
  folding(id: number, uri: UriLike, token?: Token): Promise<FoldingData[] | undefined>;
  /** For each place the ranges around it, from the inside out. */
  selectionRanges(id: number, uri: UriLike, at: PositionData[], token?: Token): Promise<RangeData[][] | undefined>;
  hierarchy(id: number, uri: UriLike, at: PositionData, token?: Token): Promise<Kept<HierarchyItemData> | undefined>;
  hierarchyLinks(id: number, item: KeptData, direction: HierarchyDirection, token?: Token): Promise<Kept<HierarchyLinkData> | undefined>;
  linkedEditing(id: number, uri: UriLike, at: PositionData, token?: Token): Promise<{ ranges: RangeData[]; word?: RegExpData } | undefined>;
  drop(id: number, uri: UriLike, at: PositionData, data: TransferData, token?: Token): Promise<Kept<InsertionData> | undefined>;
  resolveInsertion(id: number, item: KeptData, token?: Token): Promise<InsertionData | undefined>;
  /** Gives what the extension adds to what is copied. */
  preparePaste(id: number, uri: UriLike, ranges: RangeData[], data: TransferData, token?: Token): Promise<{ type: string; text: string }[] | undefined>;
  paste(id: number, uri: UriLike, ranges: RangeData[], data: TransferData, context: { trigger: number; only?: string }, token?: Token): Promise<Kept<InsertionData> | undefined>;
}

/** How a language is typed: a part of it can be missing. Where a pattern is, it stands as text. */
export interface LanguageConfigurationData {
  comments?: { lineComment?: string | { comment: string; noIndent?: boolean }; blockComment?: readonly [string, string] };
  brackets?: (readonly [string, string])[];
  word?: RegExpData;
  indentation?: { decrease: RegExpData; increase: RegExpData; next?: RegExpData; not?: RegExpData };
  onEnter?: { before: RegExpData; after?: RegExpData; previous?: RegExpData; action: { indentAction: number; appendText?: string; removeText?: number } }[];
  pairs?: { open: string; close: string; notIn?: string[] }[];
}

export interface LanguageStatusData {
  extension: string;
  name?: string;
  selector: FilterData[];
  severity: number;
  text: string;
  detail?: string;
  busy: boolean;
  command?: CommandData;
  label?: string;
}

/**
 * What the host tells of its providers, and what all providers together say,
 * the window's own included, for the commands that extensions ask this with.
 */
export interface WindowLanguages {
  onProvider<F extends Feature>(id: number, feature: F, extension: string, selector: FilterData[], options: ProviderOptions[F]): void;
  onProviderGone(id: number): void;
  /** What it has said so far is out of date. */
  onProviderChanged(id: number): void;
  onConfiguration(id: number, language: string, configuration: LanguageConfigurationData): void;
  onConfigurationGone(id: number): void;
  /** Of one collection: the files that have changed, or undefined for all that it has. */
  onDiagnostics(owner: string, files: { uri: UriLike; diagnostics: DiagnosticData[] }[] | undefined): void;
  onStatus(id: string, status: LanguageStatusData | undefined): void;
  /** The content of a file that is pasted or dropped. */
  transferred(id: number, index: number): Promise<Uint8Array>;

  completion(uri: UriLike, at: PositionData, character: string | undefined, resolve: number): Promise<{ incomplete: boolean; items: CompletionData[] }>;
  codeAction(uri: UriLike, range: RangeData, only: string | undefined, resolve: number): Promise<CodeActionData[]>;
  codeLens(uri: UriLike, resolve: number): Promise<CodeLensData[]>;
  locations(feature: LocationFeature, uri: UriLike, at: PositionData): Promise<LocationData[]>;
  hover(uri: UriLike, at: PositionData): Promise<HoverData[]>;
  highlights(uri: UriLike, at: PositionData): Promise<{ range: RangeData; kind?: number }[] | undefined>;
  symbols(uri: UriLike): Promise<SymbolData[] | undefined>;
  workspaceSymbols(query: string): Promise<WorkspaceSymbolData[]>;
  rename(uri: UriLike, at: PositionData, name: string): Promise<EditData[]>;
  prepareRename(uri: UriLike, at: PositionData): Promise<{ range: RangeData; text: string } | undefined>;
  semanticLegend(uri: UriLike, range: boolean): Promise<LegendData | undefined>;
  semanticTokens(uri: UriLike, range?: RangeData): Promise<{ id?: string; data: Uint8Array } | undefined>;
  format(uri: UriLike, options: FormattingData): Promise<TextEditData[] | undefined>;
  formatRange(uri: UriLike, range: RangeData, options: FormattingData): Promise<TextEditData[] | undefined>;
  formatOnType(uri: UriLike, at: PositionData, character: string, options: FormattingData): Promise<TextEditData[] | undefined>;
  signatureHelp(uri: UriLike, at: PositionData, character: string | undefined): Promise<SignatureHelpData | undefined>;
  links(uri: UriLike, resolve: number): Promise<LinkData[]>;
  colors(uri: UriLike): Promise<{ range: RangeData; color: ColorData }[]>;
  colorPresentations(uri: UriLike, range: RangeData, color: ColorData): Promise<ColorPresentationData[]>;
  inlayHints(uri: UriLike, range: RangeData): Promise<InlayHintData[]>;
  folding(uri: UriLike): Promise<FoldingData[]>;
  selectionRanges(uri: UriLike, at: PositionData[]): Promise<RangeData[][]>;
}
export type LocationFeature = "definition" | "declaration" | "typeDefinition" | "implementation" | "references";
