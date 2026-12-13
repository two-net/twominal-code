// Between what language features say in the API's objects and what travels to
// the window (protocol/languages.ts). Extensions are not always exact: what
// cannot be used is left out, so that the rest of a list still gets there.

import type * as vscode from "vscode";
import type {
  CodeActionData,
  CodeLensData,
  ColorData,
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
  LanguageConfigurationData,
  LinkData,
  LocationData,
  PositionData,
  RegExpData,
  SignatureHelpData,
  SymbolData,
  TokensData,
  WorkspaceSymbolData,
} from "../protocol/languages";
import type { EditData, MarkdownData, TextEditData } from "../protocol/services";
import { editEntries, isUri, Location, MarkdownString, Position, Range, SnippetString, SnippetTextEdit, TextEdit, Uri, WorkspaceEdit } from "./api/basics";
import { CompletionItemKind, DiagnosticSeverity, SymbolKind, SyntaxTokenType } from "./api/enums";
import * as types from "./api/languageTypes";
import { fromMarkdown, fromMarkdowns, fromRange, fromTextEdit, fromWorkspaceEdit, toRange } from "./convert";
import { toNotebookEdit } from "./convertNotebooks";
import type { KeptList } from "./kept";

type Text = string | vscode.MarkdownString;

export const fromPosition = ({ line, character }: vscode.Position): PositionData => [line, character];
export const toPosition = ([line, character]: PositionData): Position => new Position(line, character);

const isRange = (value: unknown): value is vscode.Range => Range.is(value);
const list = <T>(value: readonly T[] | null | undefined): T[] => (Array.isArray(value) ? value.filter((one) => one !== null && one !== undefined) : []);
const numbers = (values: readonly number[] | undefined): number[] | undefined => (values?.length ? [...values] : undefined);
const edits = (values: readonly vscode.TextEdit[] | undefined): TextEditData[] | undefined => (values?.length ? list(values).map(fromTextEdit) : undefined);
export const toTextEdits = (values: readonly TextEditData[]): TextEdit[] => values.map(({ range, text }) => new TextEdit(toRange(range), text));
const toEdits = (values: readonly TextEditData[] | undefined): TextEdit[] | undefined => values && toTextEdits(values);

/** A description that is plain text stays so; others are Markdown. */
const fromText = (text: Text | undefined | null): string | MarkdownData | undefined => (typeof text === "string" ? text : text ? fromMarkdown(text) : undefined);
export function toMarkdown(data: MarkdownData): MarkdownString {
  const { value, supportThemeIcons, isTrusted, supportHtml, baseUri } = data;
  return Object.assign(new MarkdownString(value, supportThemeIcons), { isTrusted, supportHtml, baseUri });
}
const toText = (data: string | MarkdownData | undefined): Text | undefined => (typeof data === "object" ? toMarkdown(data) : data);

// ---- Selectors ----

export function fromSelector(selector: vscode.DocumentSelector): FilterData[] {
  const all = (Array.isArray(selector) ? selector : [selector]) as readonly (string | vscode.DocumentFilter)[];
  return all.flatMap((one): FilterData[] => {
    if (typeof one === "string") return [{ language: one }];
    if (!one || typeof one !== "object") return [];
    const { language, scheme, pattern, notebookType } = one;
    const where = pattern && (typeof pattern === "string" ? pattern : { base: isUri(pattern.baseUri) ? pattern.baseUri.fsPath : pattern.base, pattern: pattern.pattern });
    return [{ language, scheme, pattern: where || undefined, notebookType }];
  });
}

// ---- Places ----

export function fromLocations(found: vscode.Definition | vscode.DefinitionLink[] | null | undefined): LocationData[] | undefined {
  if (!found) return undefined;
  return list<vscode.Location | vscode.LocationLink>(Array.isArray(found) ? found : [found]).flatMap((one): LocationData[] => {
    if ("targetUri" in one) {
      if (!isUri(one.targetUri) || !isRange(one.targetRange)) return [];
      return [{ uri: one.targetUri, range: fromRange(one.targetRange), selection: one.targetSelectionRange && fromRange(one.targetSelectionRange), origin: one.originSelectionRange && fromRange(one.originSelectionRange) }];
    }
    return isUri(one.uri) && isRange(one.range) ? [{ uri: one.uri, range: fromRange(one.range) }] : [];
  });
}
/** With more than a place, it is a link. */
export function toLocation(data: LocationData): vscode.Location | vscode.LocationLink {
  const uri = data.uri as Uri;
  if (!data.origin && !data.selection) return new Location(uri, toRange(data.range));
  return { targetUri: uri, targetRange: toRange(data.range), targetSelectionRange: data.selection && toRange(data.selection), originSelectionRange: data.origin && toRange(data.origin) };
}

export function fromHover(hover: vscode.Hover | null | undefined): HoverData | undefined {
  const contents = fromMarkdowns(hover?.contents)?.filter(({ value }) => value);
  return contents?.length ? { contents, range: isRange(hover!.range) ? fromRange(hover!.range) : undefined } : undefined;
}
export const toHover = ({ contents, range }: HoverData): types.Hover => new types.Hover(contents.map(toMarkdown), range && toRange(range));

// ---- Completions ----

/** What an item inserts, and how. */
function insertion(item: vscode.CompletionItem): Pick<CompletionData, "insertText" | "snippet"> {
  const own = item as vscode.CompletionItem & { textEdit?: vscode.TextEdit };
  const text = own.textEdit?.newText ?? item.insertText;
  if (SnippetString.is(text)) return { insertText: text.value, snippet: true };
  return { insertText: text };
}

export function fromCompletion(item: vscode.CompletionItem, kept: KeptList<unknown>): CompletionData | undefined {
  const { label } = item;
  if (typeof label !== "string" && typeof label?.label !== "string") return undefined;
  const range = (item as { textEdit?: vscode.TextEdit }).textEdit?.range ?? item.range;
  const ranges = isRange(range) ? ([range, range] as const) : range && isRange(range.inserting) && isRange(range.replacing) ? ([range.inserting, range.replacing] as const) : undefined;
  return {
    label: typeof label === "string" ? label : { label: label.label, detail: label.detail, description: label.description },
    kind: item.kind,
    tags: numbers(item.tags),
    detail: item.detail,
    documentation: fromText(item.documentation),
    sortText: item.sortText,
    filterText: item.filterText,
    preselect: item.preselect || undefined,
    ...insertion(item),
    keepWhitespace: item.keepWhitespace || undefined,
    ranges: ranges && [fromRange(ranges[0]), fromRange(ranges[1])],
    commitCharacters: item.commitCharacters?.length ? [...item.commitCharacters] : undefined,
    edits: edits(item.additionalTextEdits),
    command: kept.command(item.command),
  };
}
export function toCompletion(data: CompletionData, command: (data: CommandData) => vscode.Command): types.CompletionItem {
  const item = new types.CompletionItem(data.label, data.kind as CompletionItemKind | undefined);
  item.tags = data.tags;
  item.detail = data.detail;
  item.documentation = toText(data.documentation);
  item.sortText = data.sortText;
  item.filterText = data.filterText;
  item.preselect = data.preselect;
  item.insertText = data.snippet ? new SnippetString(data.insertText) : data.insertText;
  item.keepWhitespace = data.keepWhitespace;
  if (data.ranges) {
    const [inserting, replacing] = [toRange(data.ranges[0]), toRange(data.ranges[1])];
    item.range = inserting.isEqual(replacing) ? inserting : { inserting, replacing };
  }
  item.commitCharacters = data.commitCharacters;
  item.additionalTextEdits = toEdits(data.edits);
  item.command = data.command && command(data.command);
  return item;
}

export function fromInlineCompletion(item: vscode.InlineCompletionItem, kept: KeptList<unknown>): InlineCompletionData | undefined {
  const { insertText, filterText, range, command } = item ?? {};
  const snippet = SnippetString.is(insertText);
  if (!snippet && typeof insertText !== "string") return undefined;
  return { text: snippet ? insertText.value : insertText, snippet, filterText, range: isRange(range) ? fromRange(range) : undefined, command: kept.command(command) };
}

export function fromSignatureHelp(help: vscode.SignatureHelp | null | undefined): SignatureHelpData | undefined {
  if (!help || !Array.isArray(help.signatures) || !help.signatures.length) return undefined;
  return {
    signatures: help.signatures.map((signature) => ({
      label: signature.label,
      documentation: fromText(signature.documentation),
      parameters: list(signature.parameters).map(({ label, documentation }) => ({ label, documentation: fromText(documentation) })),
      activeParameter: signature.activeParameter,
    })),
    activeSignature: help.activeSignature ?? 0,
    activeParameter: help.activeParameter ?? 0,
  };
}
export function toSignatureHelp(data: SignatureHelpData): types.SignatureHelp {
  const help = new types.SignatureHelp();
  help.activeSignature = data.activeSignature;
  help.activeParameter = data.activeParameter;
  help.signatures = data.signatures.map((one) => {
    const signature = new types.SignatureInformation(one.label, toText(one.documentation));
    signature.parameters = one.parameters.map(({ label, documentation }) => new types.ParameterInformation(label as string | [number, number], toText(documentation)));
    signature.activeParameter = one.activeParameter;
    return signature;
  });
  return help;
}

// ---- Problems and what to do about them ----

export function fromDiagnostic(diagnostic: vscode.Diagnostic): DiagnosticData | undefined {
  const { range, message, severity, source, code, tags, relatedInformation } = diagnostic ?? {};
  if (!isRange(range) || !message) return undefined;
  const link = typeof code === "object" && code !== null && isUri(code.target) ? { value: String(code.value), target: code.target } : undefined;
  const plain = typeof code === "object" ? code?.value : code;
  return {
    range: fromRange(range),
    message: String(message),
    severity: severity ?? DiagnosticSeverity.Error,
    source,
    code: link ?? (plain === undefined || plain === null ? undefined : String(plain)),
    tags: numbers(tags),
    related: relatedInformation?.length ? list(relatedInformation).flatMap((one) => (Location.is(one.location) ? [{ uri: one.location.uri, range: fromRange(one.location.range), message: one.message }] : [])) : undefined,
  };
}
export function toDiagnostic(data: DiagnosticData): types.Diagnostic {
  const diagnostic = new types.Diagnostic(toRange(data.range), data.message, data.severity);
  diagnostic.source = data.source;
  diagnostic.code = typeof data.code === "object" ? { value: data.code.value, target: data.code.target as Uri } : data.code;
  if (data.tags) diagnostic.tags = data.tags;
  if (data.related) diagnostic.relatedInformation = data.related.map(({ uri, range, message }) => new types.DiagnosticRelatedInformation(new Location(uri as Uri, toRange(range)), message));
  return diagnostic;
}

export async function fromCodeAction(action: vscode.Command | vscode.CodeAction, kept: KeptList<unknown>): Promise<CodeActionData | undefined> {
  if (!action || typeof action.title !== "string") return undefined;
  if (typeof action.command === "string") return { title: action.title, command: kept.command(action as vscode.Command) };
  const { title, kind, edit, command, diagnostics, isPreferred, disabled } = action as vscode.CodeAction;
  return {
    title,
    kind: kind?.value,
    edit: edit && (await fromWorkspaceEdit(edit)),
    command: kept.command(command),
    diagnostics: diagnostics?.length ? list(diagnostics).flatMap((one) => fromDiagnostic(one) ?? []) : undefined,
    isPreferred: isPreferred || undefined,
    disabled: disabled?.reason,
  };
}
export function toCodeAction(data: CodeActionData, command: (data: CommandData) => vscode.Command): types.CodeAction {
  const action = new types.CodeAction(data.title, data.kind === undefined ? undefined : new types.CodeActionKind(data.kind));
  action.edit = data.edit && toWorkspaceEdit(data.edit);
  action.command = data.command && command(data.command);
  if (data.diagnostics) action.diagnostics = data.diagnostics.map(toDiagnostic);
  action.isPreferred = data.isPreferred;
  if (data.disabled !== undefined) action.disabled = { reason: data.disabled };
  return action;
}

export function toWorkspaceEdit(data: readonly EditData[]): WorkspaceEdit {
  const edit = new WorkspaceEdit();
  for (const one of data) {
    if (one.kind === "text") edit.replace(one.uri as Uri, toRange(one.range), one.text, one.metadata);
    else if (one.kind === "snippet") editEntries.get(edit)!.push({ kind: "snippet", uri: one.uri as Uri, edit: new SnippetTextEdit(toRange(one.range), new SnippetString(one.snippet)), metadata: one.metadata });
    else if (one.kind === "notebook") editEntries.get(edit)!.push({ kind: "notebook", uri: one.uri as Uri, edit: toNotebookEdit(one.edit), metadata: one.metadata });
    else {
      const [from, to] = [one.from as Uri | undefined, one.to as Uri | undefined];
      if (from && to) edit.renameFile(from, to, one.options, one.metadata);
      else if (to) edit.createFile(to, one.options, one.metadata);
      else if (from) edit.deleteFile(from, one.options, one.metadata);
    }
  }
  return edit;
}

export function fromCodeLens(lens: vscode.CodeLens, kept: KeptList<unknown>): CodeLensData | undefined {
  return isRange(lens?.range) ? { range: fromRange(lens.range), command: kept.command(lens.command) } : undefined;
}

export function toCodeLens({ range, command: own }: CodeLensData, command: (data: CommandData) => vscode.Command): types.CodeLens {
  return new types.CodeLens(toRange(range), own && command(own));
}

// ---- Symbols ----

const symbolName = (name: unknown): string => String(name || "<unnamed>");

function fromDocumentSymbol(symbol: vscode.DocumentSymbol): SymbolData {
  const { name, detail, kind, tags, range, selectionRange, children } = symbol;
  return { name: symbolName(name), detail: detail ?? "", kind, tags: numbers(tags), range: fromRange(range), selection: fromRange(selectionRange ?? range), children: children?.length ? list(children).map(fromDocumentSymbol) : undefined };
}

/** Symbols with places only: one inside another's place is a part of it. */
function nest(symbols: readonly vscode.SymbolInformation[]): SymbolData[] {
  const all = symbols
    .filter(({ location }) => isRange(location?.range))
    .map((symbol) => ({ symbol, range: Range.of(symbol.location.range) }))
    .sort((a, b) => a.range.start.compareTo(b.range.start) || b.range.end.compareTo(a.range.end));
  const roots: SymbolData[] = [];
  const open: { range: Range; data: SymbolData }[] = [];
  for (const { symbol, range } of all) {
    const place = fromRange(range);
    const data: SymbolData = { name: symbolName(symbol.name), detail: "", kind: symbol.kind, tags: numbers(symbol.tags), container: symbol.containerName || undefined, range: place, selection: place };
    while (open.length && (!open.at(-1)!.range.contains(range) || open.at(-1)!.range.isEqual(range))) open.pop();
    const parent = open.at(-1)?.data;
    if (parent) (parent.children ??= []).push(data);
    else roots.push(data);
    open.push({ range, data });
  }
  return roots;
}

export function fromSymbols(found: readonly (vscode.SymbolInformation | vscode.DocumentSymbol)[] | null | undefined): SymbolData[] | undefined {
  const symbols = list(found ?? undefined);
  if (!found) return undefined;
  return symbols.length && "range" in symbols[0]! ? (symbols as vscode.DocumentSymbol[]).filter(({ range }) => isRange(range)).map(fromDocumentSymbol) : nest(symbols as vscode.SymbolInformation[]);
}
/** Both of the API's kinds of symbol in one, as extensions look for either. */
export function toSymbol(data: SymbolData, uri: Uri): types.DocumentSymbol {
  const [range, selection] = [toRange(data.range), toRange(data.selection)];
  const symbol = new types.DocumentSymbol(data.name, data.detail, data.kind, range, range.contains(selection) ? selection : range);
  symbol.tags = data.tags;
  symbol.children = (data.children ?? []).map((child) => toSymbol(child, uri));
  return Object.assign(symbol, { containerName: data.container ?? "", location: new Location(uri, range) });
}

export function fromWorkspaceSymbol({ name, kind, tags, containerName, location }: vscode.SymbolInformation): WorkspaceSymbolData | undefined {
  if (!isUri(location?.uri)) return undefined;
  return { name: symbolName(name), kind: kind ?? SymbolKind.Property, tags: numbers(tags), container: containerName || undefined, uri: location.uri, range: isRange(location.range) ? fromRange(location.range) : undefined };
}
export function toWorkspaceSymbol(data: WorkspaceSymbolData): types.SymbolInformation {
  const symbol = new types.SymbolInformation(data.name, data.kind, data.container ?? "", new Location(data.uri as Uri, toRange(data.range ?? [0, 0, 0, 0])));
  symbol.tags = data.tags;
  return symbol;
}

export function fromHierarchyItem(item: vscode.CallHierarchyItem | vscode.TypeHierarchyItem, kept: KeptList<unknown>): HierarchyItemData {
  const { kind, tags, name, detail, uri, range, selectionRange } = item;
  return { key: kept.add(item), kind, tags: numbers(tags), name: symbolName(name), detail: detail || undefined, uri, range: fromRange(range), selection: fromRange(selectionRange ?? range) };
}

// ---- Tokens ----

/** The numbers as bytes, whichever kind of list an extension made. */
const bytes = (data: Uint32Array | readonly number[]): Uint8Array => {
  const all = data instanceof Uint32Array ? data : Uint32Array.from(data);
  return new Uint8Array(all.buffer, all.byteOffset, all.byteLength);
};
export function fromTokens(tokens: vscode.SemanticTokens | vscode.SemanticTokensEdits | null | undefined): TokensData | undefined {
  if (!tokens) return undefined;
  if ("edits" in tokens) return { id: tokens.resultId, edits: tokens.edits.map(({ start, deleteCount, data }) => ({ start, deleteCount, data: data && bytes(data) })) };
  return tokens.data ? { id: tokens.resultId, data: bytes(tokens.data) } : undefined;
}
export const toTokens = ({ id, data }: { id?: string; data: Uint8Array }): types.SemanticTokens => new types.SemanticTokens(new Uint32Array(data.slice().buffer), id);

// ---- The rest ----

export function fromLink(link: vscode.DocumentLink): LinkData | undefined {
  return isRange(link?.range) ? { range: fromRange(link.range), target: link.target?.toString(), tooltip: link.tooltip } : undefined;
}
export function toLink({ range, target, tooltip }: LinkData): types.DocumentLink {
  const link = new types.DocumentLink(toRange(range), target === undefined ? undefined : Uri.parse(target));
  link.tooltip = tooltip;
  return link;
}

export const fromColor = ({ red, green, blue, alpha }: vscode.Color): ColorData => [red, green, blue, alpha];
export function fromColorPresentation({ label, textEdit, additionalTextEdits }: vscode.ColorPresentation): ColorPresentationData {
  return { label, edit: textEdit && fromTextEdit(textEdit), more: edits(additionalTextEdits) };
}
export function toColorPresentation({ label, edit, more }: ColorPresentationData): types.ColorPresentation {
  const presentation = new types.ColorPresentation(label);
  presentation.textEdit = edit && toEdits([edit])![0];
  presentation.additionalTextEdits = toEdits(more);
  return presentation;
}

export function fromInlayHint(hint: vscode.InlayHint, kept: KeptList<unknown>): InlayHintData | undefined {
  if (!Position.is(hint?.position) || (typeof hint.label !== "string" && !Array.isArray(hint.label)) || !hint.label.length) return undefined;
  return {
    at: fromPosition(hint.position),
    label:
      typeof hint.label === "string"
        ? hint.label
        : hint.label.map(({ value, tooltip, location, command }) => ({ value: String(value), tooltip: fromText(tooltip), location: location && fromLocations(location)?.[0], command: kept.command(command) })),
    kind: hint.kind,
    tooltip: fromText(hint.tooltip),
    edits: edits(hint.textEdits),
    paddingLeft: hint.paddingLeft || undefined,
    paddingRight: hint.paddingRight || undefined,
  };
}
export function toInlayHint(data: InlayHintData, command: (data: CommandData) => vscode.Command): types.InlayHint {
  const label =
    typeof data.label === "string"
      ? data.label
      : data.label.map((one) => Object.assign(new types.InlayHintLabelPart(one.value), { tooltip: toText(one.tooltip), location: one.location && toLocation(one.location), command: one.command && command(one.command) }));
  const hint = new types.InlayHint(toPosition(data.at), label as string | vscode.InlayHintLabelPart[], data.kind);
  return Object.assign(hint, { tooltip: toText(data.tooltip), textEdits: toEdits(data.edits), paddingLeft: data.paddingLeft, paddingRight: data.paddingRight });
}

export const fromFolding = ({ start, end, kind }: vscode.FoldingRange): FoldingData => [start, end, kind];

/** The ranges around a place, from the inside out. */
export function fromSelectionRange(range: vscode.SelectionRange): ReturnType<typeof fromRange>[] {
  const found: ReturnType<typeof fromRange>[] = [];
  for (let one: vscode.SelectionRange | undefined = range; one && found.length < 1000; one = one.parent) if (isRange(one.range)) found.push(fromRange(one.range));
  return found;
}
export function toSelectionRange(ranges: readonly ReturnType<typeof fromRange>[]): types.SelectionRange | undefined {
  let last: types.SelectionRange | undefined;
  for (const range of [...ranges].reverse()) last = new types.SelectionRange(toRange(range), last);
  return last;
}

export async function fromInsertion(edit: vscode.DocumentDropEdit | vscode.DocumentPasteEdit): Promise<InsertionData | undefined> {
  const snippet = SnippetString.is(edit?.insertText);
  if (!edit || (!snippet && typeof edit.insertText !== "string")) return undefined;
  return {
    title: edit.title,
    kind: edit.kind?.value,
    text: snippet ? (edit.insertText as vscode.SnippetString).value : (edit.insertText as string),
    snippet,
    yieldTo: edit.yieldTo?.map(({ value }) => value),
    edits: edit.additionalEdit && (await fromWorkspaceEdit(edit.additionalEdit)),
  };
}

export function fromInlineValue(value: vscode.InlineValue): InlineValueData | undefined {
  if (!isRange(value?.range)) return undefined;
  const range = fromRange(value.range);
  if ("text" in value) return { kind: "text", range, text: value.text };
  if ("caseSensitiveLookup" in value) return { kind: "variable", range, name: value.variableName, caseSensitive: value.caseSensitiveLookup };
  return { kind: "expression", range, expression: (value as vscode.InlineValueEvaluatableExpression).expression };
}

export function toInlineValue(data: InlineValueData): vscode.InlineValue {
  const range = toRange(data.range);
  if (data.kind === "text") return new types.InlineValueText(range, data.text);
  return data.kind === "variable" ? new types.InlineValueVariableLookup(range, data.name, data.caseSensitive) : new types.InlineValueEvaluatableExpression(range, data.expression);
}

// ---- How a language is typed ----

const fromRegExp = ({ source, flags }: RegExp): RegExpData => ({ source, flags });
const maybe = (pattern: RegExp | undefined): RegExpData | undefined => (pattern ? fromRegExp(pattern) : undefined);
const TOKENS: Partial<Record<SyntaxTokenType, string>> = { [SyntaxTokenType.Comment]: "comment", [SyntaxTokenType.String]: "string", [SyntaxTokenType.RegEx]: "regex" };

export function fromLanguageConfiguration(configuration: vscode.LanguageConfiguration): LanguageConfigurationData {
  const { comments, brackets, wordPattern, indentationRules: indentation, onEnterRules, autoClosingPairs, __characterPairSupport: old } = configuration;
  const pairs = autoClosingPairs?.map(({ open, close, notIn }) => ({ open, close, notIn: notIn?.flatMap((token) => TOKENS[token] ?? []) })) ?? old?.autoClosingPairs.map(({ open, close, notIn }) => ({ open, close, notIn }));
  return {
    comments: comments && {
      lineComment: typeof comments.lineComment === "object" && comments.lineComment ? { comment: comments.lineComment.comment, noIndent: comments.lineComment.noIndent } : (comments.lineComment ?? undefined),
      blockComment: comments.blockComment ?? undefined,
    },
    brackets: brackets?.map(([open, close]) => [open, close] as const),
    word: maybe(wordPattern),
    indentation: indentation && {
      decrease: fromRegExp(indentation.decreaseIndentPattern),
      increase: fromRegExp(indentation.increaseIndentPattern),
      next: maybe(indentation.indentNextLinePattern),
      not: maybe(indentation.unIndentedLinePattern),
    },
    onEnter: onEnterRules?.map(({ beforeText, afterText, previousLineText, action }) => ({
      before: fromRegExp(beforeText),
      after: maybe(afterText),
      previous: maybe(previousLineText),
      action: { indentAction: action.indentAction, appendText: action.appendText, removeText: action.removeText },
    })),
    pairs,
  };
}
