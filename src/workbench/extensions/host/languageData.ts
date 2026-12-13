// Language features between the form they travel in (protocol/languages.ts)
// and Monaco's. Places count from zero there and from one here, and some
// kinds have other numbers.

import { HierarchicalKind } from "monaco-editor/base/common/hierarchicalKind";
import type { InsertionEdit } from "monaco-editor/editor/common/services/languageFeatures";
import type { HierarchyItem, InlineValue } from "../../../editor-core/languageFeatures";
import { monaco } from "../../../editor-core/monaco";
import type {
  CodeActionData,
  CodeLensData,
  ColorPresentationData,
  CommandData,
  CompletionData,
  DiagnosticData,
  FilterData,
  FoldingData,
  HierarchyItemData,
  HoverData,
  InlayHintData,
  InlineCompletionData,
  InlineValueData,
  InsertionData,
  KeptData,
  LanguageConfigurationData,
  LinkData,
  LocationData,
  PositionData,
  RegExpData,
  SignatureHelpData,
  SymbolData,
} from "../../../extension-host/protocol/languages";
import type { EditData, MarkdownData, RangeData, TextEditData } from "../../../extension-host/protocol/services";
import { markdownOf } from "./decorations";
import { monacoRange, monacoUri, rangeData } from "./documents";

type Languages = typeof monaco.languages;
const { languages } = monaco;

/** Runs a command whose arguments the host has. */
export const KEPT_COMMAND = "_extensionHost.runKept";

/** What Monaco has of something that the host keeps. */
export interface Kept {
  kept?: KeptData;
}

export const positionData = ({ lineNumber, column }: monaco.IPosition): PositionData => [lineNumber - 1, column - 1];
export const monacoPosition = ([line, character]: PositionData): monaco.Position => new monaco.Position(line + 1, character + 1);

const textEdits = (edits: readonly TextEditData[] | undefined) => edits?.map(({ range, text }) => ({ range: monacoRange(range), text }));
export const monacoTextEdits = (edits: readonly TextEditData[]): monaco.languages.TextEdit[] => textEdits(edits)!;
export const textEditData = (edits: readonly { range: monaco.IRange; text: string | null }[] | null | undefined): TextEditData[] | undefined => edits?.map(({ range, text }) => ({ range: rangeData(range), text: text ?? "" }));

type Text = string | monaco.IMarkdownString;
const monacoText = (text: string | MarkdownData | undefined): Text | undefined => (typeof text === "object" ? markdownOf(text) : text);
const textData = (text: Text | undefined): string | MarkdownData | undefined => {
  if (typeof text !== "object") return text;
  const { value, isTrusted, supportHtml, supportThemeIcons, baseUri } = text;
  return { value, isTrusted: isTrusted as MarkdownData["isTrusted"], supportHtml, supportThemeIcons, baseUri: baseUri && monaco.Uri.revive(baseUri) };
};

export function monacoCommand(command: CommandData): monaco.languages.Command {
  const { id, title, tooltip, kept, args } = command;
  return kept ? { id: KEPT_COMMAND, title, tooltip, arguments: [...kept] } : { id, title, tooltip, arguments: args };
}
export function commandData({ id, title, tooltip, arguments: args }: monaco.languages.Command): CommandData {
  return id === KEPT_COMMAND ? { id, title, tooltip, kept: args as unknown as KeptData } : { id, title, tooltip, args };
}

/** Monaco takes an empty list for none, and nothing for everything. */
export const monacoSelector = (selector: readonly FilterData[]): monaco.languages.LanguageSelector => selector as monaco.languages.LanguageFilter[];

// ---- Places ----

export const monacoLocation = ({ uri, range, origin, selection }: LocationData): monaco.languages.LocationLink => ({
  uri: monacoUri(uri),
  range: monacoRange(range),
  originSelectionRange: origin && monacoRange(origin),
  targetSelectionRange: selection && monacoRange(selection),
});
export const locationData = ({ uri, range, originSelectionRange, targetSelectionRange }: monaco.languages.LocationLink): LocationData => ({
  uri,
  range: rangeData(range),
  origin: originSelectionRange && rangeData(originSelectionRange),
  selection: targetSelectionRange && rangeData(targetSelectionRange),
});

export const monacoHover = ({ contents, range, levels }: HoverData): monaco.languages.Hover => ({
  contents: contents.map(markdownOf),
  ...(range && { range: monacoRange(range) }),
  ...(levels && { canIncreaseVerbosity: levels.more, canDecreaseVerbosity: levels.less }),
});
export const hoverData = ({ contents, range }: monaco.languages.Hover): HoverData => ({ contents: contents.map((text) => textData(text) as MarkdownData), range: range && rangeData(range) });

// ---- Completions ----

/** In the order of the API's numbers. */
const COMPLETION_KINDS = [
  "Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module", "Property", "Unit", "Value", "Enum", "Keyword", "Snippet", "Color", "File", "Reference", "Folder", "EnumMember", "Constant", "Struct",
  "Event", "Operator", "TypeParameter", "User", "Issue",
] as const satisfies readonly (keyof Languages["CompletionItemKind"])[];
const KIND_TO_MONACO: readonly monaco.languages.CompletionItemKind[] = COMPLETION_KINDS.map((name) => languages.CompletionItemKind[name]);

const AS_SNIPPET = languages.CompletionItemInsertTextRule.InsertAsSnippet;
const KEEP_WHITESPACE = languages.CompletionItemInsertTextRule.KeepWhitespace;

export function monacoCompletion(data: CompletionData, [insert, replace]: readonly [monaco.IRange, monaco.IRange]): monaco.languages.CompletionItem {
  const own = data.ranges && { insert: monacoRange(data.ranges[0]), replace: monacoRange(data.ranges[1]) };
  return {
    label: data.label,
    kind: KIND_TO_MONACO[data.kind ?? -1] ?? languages.CompletionItemKind.Property,
    tags: data.tags,
    detail: data.detail,
    documentation: monacoText(data.documentation),
    sortText: data.sortText,
    filterText: data.filterText,
    preselect: data.preselect,
    insertText: data.insertText ?? (typeof data.label === "string" ? data.label : data.label.label),
    insertTextRules: (data.snippet ? AS_SNIPPET : 0) | (data.keepWhitespace ? KEEP_WHITESPACE : 0),
    range: own ?? { insert, replace },
    commitCharacters: data.commitCharacters,
    additionalTextEdits: textEdits(data.edits),
    command: data.command && monacoCommand(data.command),
  };
}
export function completionData(item: monaco.languages.CompletionItem): CompletionData {
  const { range, insertTextRules: rules = 0 } = item;
  const [insert, replace] = "insert" in range ? [range.insert, range.replace] : [range, range];
  return {
    label: item.label,
    kind: KIND_TO_MONACO.indexOf(item.kind),
    tags: item.tags && [...item.tags],
    detail: item.detail,
    documentation: textData(item.documentation),
    sortText: item.sortText,
    filterText: item.filterText,
    preselect: item.preselect,
    insertText: item.insertText,
    snippet: !!(rules & AS_SNIPPET),
    keepWhitespace: !!(rules & KEEP_WHITESPACE),
    ranges: [rangeData(insert), rangeData(replace)],
    commitCharacters: item.commitCharacters,
    edits: textEditData(item.additionalTextEdits),
    command: item.command && commandData(item.command),
  };
}

export const monacoInlineCompletion = ({ text, snippet, range, command }: InlineCompletionData): monaco.languages.InlineCompletion => ({
  insertText: snippet ? { snippet: text } : text,
  range: range && monacoRange(range),
  command: command && monacoCommand(command),
});

export const monacoSignatureHelp = ({ signatures, activeSignature, activeParameter }: SignatureHelpData): monaco.languages.SignatureHelp => ({
  signatures: signatures.map((signature) => ({
    label: signature.label,
    documentation: monacoText(signature.documentation),
    parameters: signature.parameters.map(({ label, documentation }) => ({ label: label as string | [number, number], documentation: monacoText(documentation) })),
    activeParameter: signature.activeParameter,
  })),
  activeSignature,
  activeParameter,
});
export const signatureHelpData = ({ signatures, activeSignature, activeParameter }: monaco.languages.SignatureHelp): SignatureHelpData => ({
  signatures: signatures.map((signature) => ({
    label: signature.label,
    documentation: textData(signature.documentation),
    parameters: signature.parameters.map(({ label, documentation }) => ({ label, documentation: textData(documentation) })),
    activeParameter: signature.activeParameter,
  })),
  activeSignature,
  activeParameter,
});

// ---- Problems and what to do about them ----

const { MarkerSeverity } = monaco;
/** In the order of the API's numbers. */
const SEVERITIES = [MarkerSeverity.Error, MarkerSeverity.Warning, MarkerSeverity.Info, MarkerSeverity.Hint];

export function markerOf(data: DiagnosticData): monaco.editor.IMarkerData {
  const { code, related } = data;
  return {
    ...monacoRange(data.range),
    message: data.message,
    severity: SEVERITIES[data.severity] ?? MarkerSeverity.Error,
    source: data.source,
    code: typeof code === "object" ? { value: code.value, target: monacoUri(code.target) } : code,
    tags: data.tags,
    relatedInformation: related?.map(({ uri, range, message }) => ({ resource: monacoUri(uri), ...monacoRange(range), message })),
  };
}
export const diagnosticData = (marker: monaco.editor.IMarkerData): DiagnosticData => ({
  range: rangeData(marker),
  message: marker.message,
  severity: Math.max(0, SEVERITIES.indexOf(marker.severity)),
  source: marker.source,
  code: marker.code,
  tags: marker.tags,
  related: marker.relatedInformation?.map((one) => ({ uri: one.resource, range: rangeData(one), message: one.message })),
});

type MonacoEdit = monaco.languages.WorkspaceEdit["edits"][number];
type NotebookEdit = Extract<EditData, { kind: "notebook" }>;
export const monacoEdit = (edits: readonly EditData[]): monaco.languages.WorkspaceEdit => ({
  edits: edits.map((edit): MonacoEdit => {
    const { metadata } = edit;
    if (edit.kind === "file") {
      // Monaco only passes the options on, with whatever is in them.
      return { oldResource: edit.from && monacoUri(edit.from), newResource: edit.to && monacoUri(edit.to), options: edit.options as monaco.languages.WorkspaceFileEditOptions, metadata };
    }
    // Monaco passes on what it does not know, and it comes back with the others.
    if (edit.kind === "notebook") return { resource: monacoUri(edit.uri), notebook: edit, metadata } as unknown as MonacoEdit;
    const range = monacoRange(edit.range);
    const textEdit = edit.kind === "snippet" ? { range, text: edit.snippet, insertAsSnippet: true, keepWhitespace: edit.keepWhitespace } : { range, text: edit.text, eol: edit.eol === undefined ? undefined : edit.eol === "\n" ? 0 : 1 };
    return { resource: monacoUri(edit.uri), textEdit, versionId: undefined, metadata };
  }),
});
export const editData = (edits: readonly MonacoEdit[]): EditData[] =>
  edits.flatMap((edit): EditData[] => {
    if ("notebook" in edit) return [(edit as { notebook: NotebookEdit }).notebook];
    const metadata = edit.metadata && { needsConfirmation: edit.metadata.needsConfirmation, label: edit.metadata.label, description: edit.metadata.description };
    if ("textEdit" in edit) {
      const { range, text, insertAsSnippet, keepWhitespace, eol } = edit.textEdit;
      if (insertAsSnippet) return [{ kind: "snippet", uri: edit.resource, range: rangeData(range), snippet: text, keepWhitespace, metadata }];
      return [{ kind: "text", uri: edit.resource, range: rangeData(range), text, eol: eol === undefined ? undefined : eol === 0 ? "\n" : "\r\n", metadata }];
    }
    if (!("oldResource" in edit) && !("newResource" in edit)) return [];
    const { oldResource: from, newResource: to, options = {} } = edit;
    return [{ kind: "file", from, to, options: options as Extract<EditData, { kind: "file" }>["options"], metadata }];
  });

export const monacoCodeAction = (data: CodeActionData): monaco.languages.CodeAction => ({
  title: data.title,
  kind: data.kind,
  edit: data.edit && monacoEdit(data.edit),
  command: data.command && monacoCommand(data.command),
  diagnostics: data.diagnostics?.map(markerOf),
  isPreferred: data.isPreferred,
  disabled: data.disabled,
});
export const codeActionData = (action: monaco.languages.CodeAction): CodeActionData => ({
  title: action.title,
  kind: action.kind,
  edit: action.edit && editData(action.edit.edits),
  command: action.command && commandData(action.command),
  diagnostics: action.diagnostics?.map(diagnosticData),
  isPreferred: action.isPreferred,
  disabled: action.disabled,
});

export const monacoCodeLens = ({ range, command }: CodeLensData): monaco.languages.CodeLens => ({ range: monacoRange(range), command: command && monacoCommand(command) });
export const codeLensData = ({ range, command }: monaco.languages.CodeLens): CodeLensData => ({ range: rangeData(range), command: command && commandData(command) });

// ---- Symbols ----

export const monacoSymbol = (data: SymbolData): monaco.languages.DocumentSymbol => ({
  name: data.name,
  detail: data.detail,
  kind: data.kind,
  tags: data.tags ?? [],
  containerName: data.container,
  range: monacoRange(data.range),
  selectionRange: monacoRange(data.selection),
  children: data.children?.map(monacoSymbol),
});
export const symbolData = (symbol: monaco.languages.DocumentSymbol): SymbolData => ({
  name: symbol.name,
  detail: symbol.detail,
  kind: symbol.kind,
  tags: [...(symbol.tags ?? [])],
  container: symbol.containerName,
  range: rangeData(symbol.range),
  selection: rangeData(symbol.selectionRange),
  children: symbol.children?.map(symbolData),
});

/** The API's number for what is outdated. */
const DEPRECATED = 1;
export const hierarchyItem = ({ key, name, detail, kind, tags, uri, range, selection }: HierarchyItemData): HierarchyItem & Kept => ({ kept: key, name, detail, kind, deprecated: !!tags?.includes(DEPRECATED), uri: monacoUri(uri), range: monacoRange(range), selection: monacoRange(selection) });

// ---- The rest ----

/** The bytes may start anywhere, and numbers may not. */
export const tokenNumbers = (bytes: Uint8Array): Uint32Array => new Uint32Array(bytes.slice().buffer);
export const tokenBytes = (numbers: Uint32Array): Uint8Array => new Uint8Array(numbers.buffer, numbers.byteOffset, numbers.byteLength);

export const monacoLink = ({ range, target, tooltip }: LinkData): monaco.languages.ILink => ({ range: monacoRange(range), url: target, tooltip });
export const linkData = ({ range, url, tooltip }: monaco.languages.ILink): LinkData => ({ range: rangeData(range), target: url?.toString(), tooltip });

export const monacoColorPresentation = ({ label, edit, more }: ColorPresentationData): monaco.languages.IColorPresentation => ({ label, textEdit: edit && monacoTextEdits([edit])[0], additionalTextEdits: textEdits(more) });
export const colorPresentationData = ({ label, textEdit, additionalTextEdits }: monaco.languages.IColorPresentation): ColorPresentationData => ({ label, edit: textEdit && textEditData([textEdit])![0], more: textEditData(additionalTextEdits) });

export const monacoInlayHint = (data: InlayHintData): monaco.languages.InlayHint => ({
  position: monacoPosition(data.at),
  label: typeof data.label === "string" ? data.label : data.label.map(({ value, tooltip, location, command }) => ({ label: value, tooltip: monacoText(tooltip), location: location && monacoLocation(location), command: command && monacoCommand(command) })),
  kind: data.kind,
  tooltip: monacoText(data.tooltip),
  textEdits: textEdits(data.edits),
  paddingLeft: data.paddingLeft,
  paddingRight: data.paddingRight,
});
export const inlayHintData = (hint: monaco.languages.InlayHint): InlayHintData => ({
  at: positionData(hint.position),
  label: typeof hint.label === "string" ? hint.label : hint.label.map(({ label, tooltip, location, command }) => ({ value: label, tooltip: textData(tooltip), location: location && locationData(location), command: command && commandData(command) })),
  kind: hint.kind,
  tooltip: textData(hint.tooltip),
  edits: textEditData(hint.textEdits),
  paddingLeft: hint.paddingLeft,
  paddingRight: hint.paddingRight,
});

const { FoldingRangeKind } = languages;
/** In the order of the API's numbers, from 1. */
const FOLDING_KINDS = [FoldingRangeKind.Comment, FoldingRangeKind.Imports, FoldingRangeKind.Region];
export const monacoFolding = ([start, end, kind]: FoldingData): monaco.languages.FoldingRange => ({ start: start + 1, end: end + 1, kind: FOLDING_KINDS[(kind ?? 0) - 1] });
export function foldingData({ start, end, kind }: monaco.languages.FoldingRange): FoldingData {
  const number = FOLDING_KINDS.findIndex((one) => one.value === kind?.value) + 1;
  return [start - 1, end - 1, number || undefined];
}

export function monacoInsertion({ title, kind, text, snippet, yieldTo, edits }: InsertionData): InsertionEdit {
  return {
    title: title ?? "Insert",
    kind: new HierarchicalKind(kind ?? ""),
    insertText: snippet ? { snippet: text } : text,
    additionalEdit: edits && monacoEdit(edits),
    yieldTo: yieldTo?.map((value) => ({ kind: new HierarchicalKind(value) })),
  };
}

export const inlineValueOf = (value: InlineValueData): InlineValue => ({ ...value, range: monacoRange(value.range) });

const regExp = ({ source, flags }: RegExpData): RegExp => new RegExp(source, flags);
const maybe = (data: RegExpData | undefined) => data && regExp(data);

/** Only what an extension says: the rest stays with what is known of the language. */
export function monacoLanguageConfiguration(data: LanguageConfigurationData): monaco.languages.LanguageConfiguration {
  const { comments, brackets, word, indentation, onEnter, pairs } = data;
  const all: monaco.languages.LanguageConfiguration = {
    comments: comments && { lineComment: comments.lineComment, blockComment: comments.blockComment && [...comments.blockComment] },
    brackets: brackets?.map(([open, close]) => [open, close]),
    wordPattern: maybe(word),
    indentationRules: indentation && {
      decreaseIndentPattern: regExp(indentation.decrease),
      increaseIndentPattern: regExp(indentation.increase),
      indentNextLinePattern: maybe(indentation.next),
      unIndentedLinePattern: maybe(indentation.not),
    },
    onEnterRules: onEnter?.map(({ before, after, previous, action }) => ({ beforeText: regExp(before), afterText: maybe(after), previousLineText: maybe(previous), action })),
    autoClosingPairs: pairs,
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

/** The ranges of a whole list, if each is one. */
export const ranges = (data: readonly RangeData[]): monaco.Range[] => data.map(monacoRange);
