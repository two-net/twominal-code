// What language features give back: completions, hovers, symbols and so on.
// Mostly data; the window reads it.

import type * as vscode from "vscode";
import { MarkdownString, Position, Range, SnippetString, Uri, isUri } from "./basics";
import { DiagnosticSeverity, type CodeActionTriggerKind, type CompletionItemKind, type CompletionItemTag, type DiagnosticTag, type DocumentHighlightKind, type FoldingRangeKind, type InlayHintKind, type SymbolKind, type SymbolTag } from "./enums";

/** Kinds with dots in them: "refactor.extract" is one of "refactor". */
class Kind {
  constructor(readonly value: string) {}
  contains(other: { value: string }): boolean {
    return this.value === "" || other.value === this.value || other.value.startsWith(`${this.value}.`);
  }
  intersects(other: { value: string; contains(kind: unknown): boolean }): boolean {
    return this.contains(other) || other.contains(this);
  }
}

export class CodeActionKind extends Kind {
  static readonly Empty = new CodeActionKind("");
  static readonly QuickFix = new CodeActionKind("quickfix");
  static readonly Refactor = new CodeActionKind("refactor");
  static readonly RefactorExtract = new CodeActionKind("refactor.extract");
  static readonly RefactorInline = new CodeActionKind("refactor.inline");
  static readonly RefactorMove = new CodeActionKind("refactor.move");
  static readonly RefactorRewrite = new CodeActionKind("refactor.rewrite");
  static readonly Source = new CodeActionKind("source");
  static readonly SourceOrganizeImports = new CodeActionKind("source.organizeImports");
  static readonly SourceFixAll = new CodeActionKind("source.fixAll");
  static readonly Notebook = new CodeActionKind("notebook");

  append(parts: string): CodeActionKind {
    return new CodeActionKind(this.value ? `${this.value}.${parts}` : parts);
  }
}

export class DocumentDropOrPasteEditKind extends Kind {
  static readonly Empty = new DocumentDropOrPasteEditKind("");
  static readonly Text = new DocumentDropOrPasteEditKind("text");
  static readonly TextUpdateImports = new DocumentDropOrPasteEditKind("text.updateImports");

  append(...parts: string[]): DocumentDropOrPasteEditKind {
    return new DocumentDropOrPasteEditKind([this.value, ...parts].filter(Boolean).join("."));
  }
}

export class CodeAction {
  edit?: vscode.WorkspaceEdit;
  diagnostics?: vscode.Diagnostic[];
  command?: vscode.Command;
  isPreferred?: boolean;
  disabled?: { readonly reason: string };
  constructor(
    public title: string,
    public kind?: CodeActionKind,
  ) {}
}
export type CodeActionTrigger = { kind: CodeActionTriggerKind };

export class CodeLens {
  constructor(
    public range: vscode.Range,
    public command?: vscode.Command,
  ) {}
  get isResolved(): boolean {
    return !!this.command;
  }
}

export class Hover {
  contents: (vscode.MarkdownString | vscode.MarkedString)[];
  constructor(
    contents: vscode.MarkdownString | vscode.MarkedString | (vscode.MarkdownString | vscode.MarkedString)[],
    public range?: vscode.Range,
  ) {
    if (!contents) throw new Error("Illegal argument: contents must be defined");
    this.contents = Array.isArray(contents) ? contents : [contents];
  }
}

export class EvaluatableExpression {
  constructor(
    readonly range: vscode.Range,
    readonly expression?: string,
  ) {}
}
export class InlineValueText {
  constructor(
    readonly range: vscode.Range,
    readonly text: string,
  ) {}
}
export class InlineValueVariableLookup {
  constructor(
    readonly range: vscode.Range,
    readonly variableName?: string,
    readonly caseSensitiveLookup: boolean = true,
  ) {}
}
export class InlineValueEvaluatableExpression {
  constructor(
    readonly range: vscode.Range,
    readonly expression?: string,
  ) {}
}

export class DocumentHighlight {
  constructor(
    public range: vscode.Range,
    public kind: DocumentHighlightKind = 0,
  ) {}
}

export class SymbolInformation {
  tags?: readonly SymbolTag[];
  location: vscode.Location;
  containerName: string;

  constructor(name: string, kind: SymbolKind, containerName: string, location: vscode.Location);
  constructor(name: string, kind: SymbolKind, range: vscode.Range, uri?: Uri, containerName?: string);
  constructor(
    public name: string,
    public kind: SymbolKind,
    rangeOrContainer: string | vscode.Range,
    locationOrUri?: vscode.Location | Uri,
    containerName?: string,
  ) {
    if (Range.is(rangeOrContainer)) {
      this.containerName = containerName ?? "";
      this.location = { uri: locationOrUri as Uri, range: rangeOrContainer };
    } else {
      this.containerName = rangeOrContainer ?? "";
      this.location = locationOrUri as vscode.Location;
    }
  }
}

export class DocumentSymbol {
  tags?: readonly SymbolTag[];
  children: vscode.DocumentSymbol[] = [];
  constructor(
    public name: string,
    public detail: string,
    public kind: SymbolKind,
    public range: vscode.Range,
    public selectionRange: vscode.Range,
  ) {
    if (!range.contains(selectionRange)) throw new Error("selectionRange must be contained in fullRange");
  }
}

export class SemanticTokensLegend {
  constructor(
    readonly tokenTypes: string[],
    readonly tokenModifiers: string[] = [],
  ) {}
}
export class SemanticTokens {
  constructor(
    readonly data: Uint32Array,
    readonly resultId: string | undefined = undefined,
  ) {}
}
export class SemanticTokensEdit {
  constructor(
    readonly start: number,
    readonly deleteCount: number,
    readonly data: Uint32Array | undefined = undefined,
  ) {}
}
export class SemanticTokensEdits {
  constructor(
    readonly edits: SemanticTokensEdit[],
    readonly resultId: string | undefined = undefined,
  ) {}
}

/** Puts tokens into the numbers that editors read: each place relative to the one before. */
export class SemanticTokensBuilder {
  readonly #tokens: [line: number, char: number, length: number, type: number, modifiers: number][] = [];
  readonly #types = new Map<string, number>();
  readonly #modifiers = new Map<string, number>();
  readonly #hasLegend: boolean;

  constructor(legend?: vscode.SemanticTokensLegend) {
    this.#hasLegend = !!legend;
    legend?.tokenTypes.forEach((type, i) => this.#types.set(type, i));
    legend?.tokenModifiers.forEach((modifier, i) => this.#modifiers.set(modifier, i));
  }

  push(line: number, char: number, length: number, tokenType: number, tokenModifiers?: number): void;
  push(range: vscode.Range, tokenType: string, tokenModifiers?: readonly string[]): void;
  push(a: number | vscode.Range, b: number | string, c?: number | readonly string[], type?: number, modifiers = 0): void {
    if (typeof a === "number") {
      this.#tokens.push([a, b as number, c as number, type!, modifiers]);
      return;
    }
    if (!this.#hasLegend) throw new Error("Legend must be provided in constructor");
    if (a.start.line !== a.end.line) throw new Error("`range` cannot span multiple lines");
    const typeId = this.#types.get(b as string);
    if (typeId === undefined) throw new Error("`tokenType` is not in the provided legend");
    let bits = 0;
    for (const modifier of (c as readonly string[] | undefined) ?? []) {
      const bit = this.#modifiers.get(modifier);
      if (bit === undefined) throw new Error("`tokenModifier` is not in the provided legend");
      bits = (bits | (1 << bit)) >>> 0;
    }
    this.#tokens.push([a.start.line, a.start.character, a.end.character - a.start.character, typeId, bits]);
  }

  build(resultId?: string): SemanticTokens {
    const tokens = this.#tokens;
    const before = (a: (typeof tokens)[number], b: (typeof tokens)[number]) => a[0] - b[0] || a[1] - b[1];
    if (tokens.some((token, i) => i > 0 && before(tokens[i - 1]!, token) > 0)) tokens.sort(before);
    const data = new Uint32Array(tokens.length * 5);
    let line = 0;
    let char = 0;
    tokens.forEach((token, i) => {
      if (token[0] !== line) char = 0;
      data.set([token[0] - line, token[1] - char, token[2], token[3], token[4]], i * 5);
      [line, char] = token;
    });
    return new SemanticTokens(data, resultId);
  }
}

export class ParameterInformation {
  constructor(
    public label: string | [number, number],
    public documentation?: string | vscode.MarkdownString,
  ) {}
}
export class SignatureInformation {
  parameters: ParameterInformation[] = [];
  activeParameter?: number;
  constructor(
    public label: string,
    public documentation?: string | vscode.MarkdownString,
  ) {}
}
export class SignatureHelp {
  signatures: SignatureInformation[] = [];
  activeSignature = 0;
  activeParameter = 0;
}

export class CompletionItem {
  tags?: readonly CompletionItemTag[];
  detail?: string;
  documentation?: string | vscode.MarkdownString;
  sortText?: string;
  filterText?: string;
  preselect?: boolean;
  insertText?: string | vscode.SnippetString;
  range?: vscode.Range | { inserting: vscode.Range; replacing: vscode.Range };
  commitCharacters?: string[];
  keepWhitespace?: boolean;
  textEdit?: vscode.TextEdit;
  additionalTextEdits?: vscode.TextEdit[];
  command?: vscode.Command;
  constructor(
    public label: string | vscode.CompletionItemLabel,
    public kind?: CompletionItemKind,
  ) {}
}
export class CompletionList<T extends vscode.CompletionItem = vscode.CompletionItem> {
  constructor(
    public items: T[] = [],
    public isIncomplete: boolean = false,
  ) {}
}

export class InlineCompletionItem {
  filterText?: string;
  constructor(
    public insertText: string | vscode.SnippetString,
    public range?: vscode.Range,
    public command?: vscode.Command,
  ) {}
}
export class InlineCompletionList {
  constructor(public items: vscode.InlineCompletionItem[]) {}
}

export class DocumentLink {
  tooltip?: string;
  constructor(
    public range: vscode.Range,
    public target?: Uri,
  ) {
    if (target && !isUri(target)) throw new Error("Illegal argument: target");
    if (!Range.is(range) || range.isEmpty) throw new Error("Illegal argument: range");
  }
}

export class Color {
  constructor(
    readonly red: number,
    readonly green: number,
    readonly blue: number,
    readonly alpha: number,
  ) {}
}
export class ColorInformation {
  constructor(
    public range: vscode.Range,
    public color: Color,
  ) {}
}
export class ColorPresentation {
  textEdit?: vscode.TextEdit;
  additionalTextEdits?: vscode.TextEdit[];
  constructor(public label: string) {
    if (!label || typeof label !== "string") throw new Error("Illegal argument: label");
  }
}

export class InlayHintLabelPart {
  tooltip?: string | vscode.MarkdownString;
  location?: vscode.Location;
  command?: vscode.Command;
  constructor(public value: string) {}
}
export class InlayHint {
  tooltip?: string | vscode.MarkdownString;
  textEdits?: vscode.TextEdit[];
  paddingLeft?: boolean;
  paddingRight?: boolean;
  constructor(
    public position: vscode.Position,
    public label: string | vscode.InlayHintLabelPart[],
    public kind?: InlayHintKind,
  ) {}
}

export class FoldingRange {
  declare kind?: FoldingRangeKind;
  constructor(
    public start: number,
    public end: number,
    kind?: FoldingRangeKind,
  ) {
    // Extensions compare ranges, so one without a kind has no such field.
    if (kind !== undefined) this.kind = kind;
  }
}
export class SelectionRange {
  constructor(
    public range: vscode.Range,
    public parent?: SelectionRange,
  ) {
    if (parent && !parent.range.contains(range)) throw new Error("Invalid argument: parent must contain this range");
  }
}

class HierarchyItem {
  tags?: readonly SymbolTag[];
  detail?: string;
  constructor(
    public kind: SymbolKind,
    public name: string,
    detail: string,
    public uri: Uri,
    public range: vscode.Range,
    public selectionRange: vscode.Range,
  ) {
    this.detail = detail;
  }
}
export class CallHierarchyItem extends HierarchyItem {}
export class TypeHierarchyItem extends HierarchyItem {}
export class CallHierarchyIncomingCall {
  constructor(
    public from: vscode.CallHierarchyItem,
    public fromRanges: vscode.Range[],
  ) {}
}
export class CallHierarchyOutgoingCall {
  constructor(
    public to: vscode.CallHierarchyItem,
    public fromRanges: vscode.Range[],
  ) {}
}

export class LinkedEditingRanges {
  constructor(
    readonly ranges: vscode.Range[],
    readonly wordPattern: RegExp | undefined = undefined,
  ) {}
}

export class DocumentDropEdit {
  additionalEdit?: vscode.WorkspaceEdit;
  yieldTo?: readonly vscode.DocumentDropOrPasteEditKind[];
  constructor(
    public insertText: string | vscode.SnippetString,
    public title?: string,
    public kind?: vscode.DocumentDropOrPasteEditKind,
  ) {}
}
export class DocumentPasteEdit {
  additionalEdit?: vscode.WorkspaceEdit;
  yieldTo?: readonly vscode.DocumentDropOrPasteEditKind[];
  constructor(
    public insertText: string | vscode.SnippetString,
    public title: string,
    public kind: vscode.DocumentDropOrPasteEditKind,
  ) {}
}

export class DiagnosticRelatedInformation {
  static is(value: unknown): value is vscode.DiagnosticRelatedInformation {
    const { message, location } = (value ?? {}) as Partial<vscode.DiagnosticRelatedInformation>;
    return typeof message === "string" && !!location && Range.is(location.range) && isUri(location.uri);
  }
  constructor(
    public location: vscode.Location,
    public message: string,
  ) {}
}
export class Diagnostic {
  source?: string;
  code?: string | number | { value: string | number; target: Uri };
  relatedInformation?: vscode.DiagnosticRelatedInformation[];
  tags?: DiagnosticTag[];
  constructor(
    public range: vscode.Range,
    public message: string,
    public severity: DiagnosticSeverity = DiagnosticSeverity.Error,
  ) {
    if (!Range.is(range)) throw new TypeError("range must be set");
    if (!message) throw new TypeError("message must be set");
  }
  toJSON(): unknown {
    return { severity: DiagnosticSeverity[this.severity], message: this.message, range: this.range, source: this.source, code: this.code };
  }
}

// Kept here so that a file that needs texts of either form has one place to look.
export type Text = string | vscode.MarkdownString;
export const isMarkdown = MarkdownString.is;
export const isSnippet = SnippetString.is;
export const isPosition = Position.is;
