// vscode.languages: what extensions know about languages (SRS EXT-6). The
// window asks for it when an editor needs it. One provider that fails, or
// that has nothing to say, leaves the others as they are.

import type * as vscode from "vscode";
import { matchGlob } from "../../../base/glob";
import { relative } from "../../../base/paths";
import type { Feature, HierarchyDirection, HostLanguages, KeptData, LanguageStatusData, ProviderOptions } from "../../protocol/languages";
import { isCancelled, type Token } from "../../protocol/rpc";
import type { UriLike } from "../../protocol/services";
import { fromRange, fromTextEdit, fromWorkspaceEdit, tokenFor, toRange, toSelection } from "../convert";
import * as convert from "../convertLanguages";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { KeptLists, type KeptList } from "../kept";
import { toTransfer } from "../transfers";
import { isUri, Range, TextEdit } from "./basics";
import type { Commands } from "./commands";
import { Diagnostics } from "./diagnostics";
import type { Documents } from "./documents";
import { LanguageStatusSeverity } from "./enums";
import { Disposable, reportError } from "./events";
import { Color, DocumentDropOrPasteEditKind, CodeActionKind } from "./languageTypes";
import { observed, soon } from "./observed";
import { VerboseHover } from "./verboseHover";

type Api = typeof vscode.languages;
type Result<T> = vscode.ProviderResult<T>;

interface Provider {
  id: number;
  feature: Feature;
  extension: Extension;
  selector: vscode.DocumentSelector;
  /** Which of the API's interfaces it is, its feature says. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  provider: any;
  /** Commands that the window got with its options. */
  kept?: KeptList;
}

const { fromPosition, toPosition } = convert;
const strings = (values: Iterable<unknown> | undefined): string[] => [...(values ?? [])].filter((value): value is string => typeof value === "string" && value !== "");

/** How well a document is what a selector asks for: 10 if by name, 5 if it takes any, 0 if it is another. */
export function matchSelector(selector: vscode.DocumentSelector, document: { uri: vscode.Uri; languageId: string }, notebook?: { uri: vscode.Uri; type: string }): number {
  if (Array.isArray(selector)) return Math.max(0, ...(selector as readonly (vscode.DocumentFilter | string)[]).map((one) => matchSelector(one, document, notebook)));
  const { languageId } = document;
  if (typeof selector === "string") return selector === "*" ? 5 : selector === languageId ? 10 : 0;
  const { language, scheme, pattern, notebookType } = (selector ?? {}) as vscode.DocumentFilter;
  const scores: number[] = [];
  // With a type of notebook, the rest is about the notebook's address.
  const { uri } = (notebookType && notebook) || document;
  for (const [wanted, is] of [[scheme, uri.scheme], [language, languageId], [notebookType, notebook?.type]] as const) {
    if (wanted) scores.push(wanted === is ? 10 : wanted === "*" && is !== undefined ? 5 : 0);
  }
  if (pattern) {
    const path = uri.fsPath.replace(/\\/g, "/");
    const inside = typeof pattern === "string" ? undefined : relative(isUri(pattern.baseUri) ? pattern.baseUri.fsPath : pattern.base, uri.fsPath)?.replace(/\\/g, "/");
    const matches = typeof pattern === "string" ? pattern === path || matchGlob(pattern, path) : inside !== undefined && matchGlob(pattern.pattern, inside);
    scores.push(matches ? 10 : 0);
  }
  return scores.includes(0) ? 0 : Math.max(0, ...scores);
}

export class Languages {
  /** The last that can say more. */
  private lastHover: { id: number; hover: vscode.Hover } | undefined;
  readonly diagnostics: Diagnostics;
  readonly kept = new KeptLists();
  /** The notebook that a document is a cell of. */
  notebookOf: (uri: vscode.Uri) => { uri: vscode.Uri; type: string } | undefined = () => undefined;
  private readonly providers = new Map<number, Provider>();
  private last = 0;
  private lastStatus = 0;

  constructor(
    private readonly host: Host,
    private readonly documents: Documents,
    private readonly commands: Commands,
  ) {
    this.diagnostics = new Diagnostics(host);
  }

  // ---- Asking providers ----

  /** Undefined if the provider is gone, fails, or is too late. */
  private async ask<T>(id: number, what: (provider: Provider["provider"], extension: Extension) => Result<T> | Promise<Result<T>>, token?: Token): Promise<T | undefined> {
    const entry = this.providers.get(id);
    if (!entry) return undefined;
    try {
      const found = await entry.extension.run(() => what(entry.provider, entry.extension));
      return token?.isCancellationRequested ? undefined : (found ?? undefined);
    } catch (error) {
      if (!isCancelled(error) && !token?.isCancellationRequested) entry.extension.run(() => reportError(error));
      return undefined;
    }
  }

  /** The same, about a document that is open. */
  private async askOf<T>(id: number, uri: UriLike, what: (provider: Provider["provider"], document: vscode.TextDocument, extension: Extension) => Result<T>, token?: Token): Promise<T | undefined> {
    const document = this.documents.get(uri)?.api;
    return document && this.ask(id, (provider, extension) => what(provider, document, extension), token);
  }

  /** Turns items into data, and keeps them for as long as the window shows them. */
  private async keep<T, D>(id: number, items: Iterable<T> | undefined, toData: (item: T, list: KeptList<T>) => D | undefined | Promise<D | undefined>): Promise<{ list: number; items: D[] } | undefined> {
    const extension = this.providers.get(id)?.extension;
    if (!extension || !items || typeof items !== "object" || !(Symbol.iterator in items)) return undefined;
    const list = this.kept.make<T>(extension);
    const found: D[] = [];
    for (const item of items) {
      try {
        const data = await extension.run(() => toData(item, list));
        if (data === undefined) continue;
        found.push(data);
        list.items.push(item);
      } catch (error) {
        extension.run(() => reportError(error));
      }
    }
    return { list: list.id, items: found };
  }

  /** Has a provider say more about something that it gave before. */
  private async resolve<T, D>(id: number, [listId, index]: KeptData, how: (provider: Provider["provider"], item: T, extension: Extension) => Result<T>, toData: (item: T, list: KeptList<T>) => D | undefined | Promise<D | undefined>, token?: Token): Promise<D | undefined> {
    const found = this.kept.item([listId, index]);
    if (!found) return undefined;
    const resolved = await this.ask(id, (provider, extension) => how(provider, found.item as T, extension), token);
    return resolved && toData(resolved, found.list as KeptList<T>);
  }

  private runKept = async (kept: KeptData, args: readonly unknown[]): Promise<unknown> => {
    const found = this.kept.command(kept);
    if (!found) throw new Error("The list that this command belongs to is gone.");
    return this.commands.execute(found.extension, found.command.command, [...(found.command.arguments ?? []), ...args]);
  };

  readonly service: HostLanguages = {
    onMarkers: (files) => this.diagnostics.onMarkers(files),
    onRelease: (list) => this.kept.release(list),
    runKept: this.runKept,

    completion: async (id, uri, at, { trigger, character }, token) => {
      const document = this.documents.get(uri);
      if (!document) return undefined;
      const position = document.validPosition(toPosition(at));
      const word = document.wordAt(position) ?? new Range(position, position);
      const found = await this.ask<vscode.CompletionItem[] | vscode.CompletionList>(id, (provider: vscode.CompletionItemProvider) => provider.provideCompletionItems(document.api, position, tokenFor(token), { triggerKind: trigger, triggerCharacter: character }), token);
      const all = Array.isArray(found) ? found : found?.items;
      // What has no range of its own goes where the word is.
      const list = await this.keep(id, all, (item, kept) => convert.fromCompletion(item, kept));
      return list && { ...list, incomplete: !Array.isArray(found) && !!found?.isIncomplete, ranges: [fromRange(word.with({ end: position })), fromRange(word)] };
    },
    resolveCompletion: (id, item, token) =>
      this.resolve<vscode.CompletionItem, ReturnType<typeof convert.fromCompletion>>(id, item, (provider: vscode.CompletionItemProvider, one) => provider.resolveCompletionItem?.(one, tokenFor(token)), convert.fromCompletion, token),

    inlineCompletion: async (id, uri, at, { trigger, selected }, token) => {
      const context: vscode.InlineCompletionContext = { triggerKind: trigger, selectedCompletionInfo: selected && { range: toRange(selected.range), text: selected.text } };
      const found = await this.askOf<vscode.InlineCompletionItem[] | vscode.InlineCompletionList>(id, uri, (provider: vscode.InlineCompletionItemProvider, document) => provider.provideInlineCompletionItems(document, toPosition(at), context, tokenFor(token)), token);
      return this.keep(id, Array.isArray(found) ? found : found?.items, (item, kept) => convert.fromInlineCompletion(item, kept));
    },

    codeAction: async (id, uri, range, { trigger, only, selection }, token) => {
      const place = selection ? toSelection(range) : toRange(range);
      const diagnostics = this.diagnostics.of(uri as vscode.Uri).filter((one) => place.intersection(one.range));
      const context: vscode.CodeActionContext = { triggerKind: trigger, diagnostics, only: only === undefined ? undefined : new CodeActionKind(only) };
      const found = await this.askOf<(vscode.Command | vscode.CodeAction)[]>(id, uri, (provider: vscode.CodeActionProvider, document) => provider.provideCodeActions(document, place, context, tokenFor(token)), token);
      return this.keep(id, found, convert.fromCodeAction);
    },
    resolveCodeAction: (id, item, token) =>
      this.resolve<vscode.CodeAction, Awaited<ReturnType<typeof convert.fromCodeAction>>>(id, item, (provider: vscode.CodeActionProvider, one) => provider.resolveCodeAction?.(one, tokenFor(token)), convert.fromCodeAction, token),

    codeLens: async (id, uri, token) => this.keep(id, await this.askOf<vscode.CodeLens[]>(id, uri, (provider: vscode.CodeLensProvider, document) => provider.provideCodeLenses(document, tokenFor(token)), token), convert.fromCodeLens),
    resolveCodeLens: (id, item, token) => this.resolve<vscode.CodeLens, ReturnType<typeof convert.fromCodeLens>>(id, item, (provider: vscode.CodeLensProvider, one) => provider.resolveCodeLens?.(one, tokenFor(token)), convert.fromCodeLens, token),

    locations: async (id, uri, at, context, token) => {
      const method = LOCATION_METHODS[this.providers.get(id)?.feature ?? "hover"];
      if (!method) return undefined;
      const more = context ? [{ includeDeclaration: context.declaration }] : [];
      return convert.fromLocations(await this.askOf(id, uri, (provider, document) => provider[method](document, toPosition(at), ...more, tokenFor(token)) as Result<vscode.Definition>, token));
    },
    hover: async (id, uri, at, step, token) => {
      type Ask = (document: vscode.TextDocument, at: vscode.Position, token: vscode.CancellationToken, context?: object) => Result<vscode.Hover>;
      // Only the last one is asked for again.
      const previousHover = step && this.lastHover?.id === step.from ? this.lastHover.hover : undefined;
      if (step && !previousHover) return undefined;
      const context = step && { verbosityDelta: step.delta, previousHover };
      const found = await this.askOf<vscode.Hover>(id, uri, (provider: vscode.HoverProvider, document) => (provider.provideHover as Ask)(document, toPosition(at), tokenFor(token), context), token);
      const data = convert.fromHover(found);
      if (!data || !(found instanceof VerboseHover)) return data;
      this.lastHover = { id: (this.lastHover?.id ?? 0) + 1, hover: found };
      return { ...data, levels: { id: this.lastHover.id, more: !!found.canIncreaseVerbosity, less: !!found.canDecreaseVerbosity } };
    },
    evaluatableExpression: async (id, uri, at, token) => {
      const found = await this.askOf(id, uri, (provider: vscode.EvaluatableExpressionProvider, document) => provider.provideEvaluatableExpression(document, toPosition(at), tokenFor(token)), token);
      return found && { range: fromRange(found.range), expression: found.expression };
    },
    inlineValues: async (id, uri, range, { frameId, stopped }, token) => {
      const context: vscode.InlineValueContext = { frameId, stoppedLocation: toRange(stopped) };
      const found = await this.askOf(id, uri, (provider: vscode.InlineValuesProvider, document) => provider.provideInlineValues(document, toRange(range), context, tokenFor(token)), token);
      return found?.flatMap((value) => convert.fromInlineValue(value) ?? []);
    },
    highlights: async (id, uri, at, token) => {
      const found = await this.askOf(id, uri, (provider: vscode.DocumentHighlightProvider, document) => provider.provideDocumentHighlights(document, toPosition(at), tokenFor(token)), token);
      return found?.map(({ range, kind }) => ({ range: fromRange(range), kind }));
    },

    symbols: async (id, uri, token) => convert.fromSymbols(await this.askOf<(vscode.SymbolInformation | vscode.DocumentSymbol)[]>(id, uri, (provider: vscode.DocumentSymbolProvider, document) => provider.provideDocumentSymbols(document, tokenFor(token)) as Result<(vscode.SymbolInformation | vscode.DocumentSymbol)[]>, token)),
    workspaceSymbols: async (id, query, token) => this.keep(id, await this.ask<vscode.SymbolInformation[]>(id, (provider: vscode.WorkspaceSymbolProvider) => provider.provideWorkspaceSymbols(query, tokenFor(token)), token), convert.fromWorkspaceSymbol),
    resolveWorkspaceSymbol: (id, item, token) => this.resolve<vscode.SymbolInformation, ReturnType<typeof convert.fromWorkspaceSymbol>>(id, item, (provider: vscode.WorkspaceSymbolProvider, one) => provider.resolveWorkspaceSymbol?.(one, tokenFor(token)), convert.fromWorkspaceSymbol, token),

    // Why a rename is not possible is for the user, not for the log.
    rename: async (id, uri, at, name, token) => {
      const document = this.documents.get(uri)?.api;
      const entry = this.providers.get(id);
      if (!document || !entry) return undefined;
      try {
        const edit = await entry.extension.run(() => (entry.provider as vscode.RenameProvider).provideRenameEdits(document, toPosition(at), name, tokenFor(token)));
        return edit ? { edits: await fromWorkspaceEdit(edit) } : undefined;
      } catch (error) {
        return { reason: reasonOf(error) };
      }
    },
    prepareRename: async (id, uri, at, token) => {
      const document = this.documents.get(uri)?.api;
      const entry = this.providers.get(id);
      if (!document || !entry) return undefined;
      try {
        const found = await entry.extension.run(() => (entry.provider as vscode.RenameProvider).prepareRename?.(document, toPosition(at), tokenFor(token)));
        if (!found) return undefined;
        const { range, placeholder } = Range.is(found) ? { range: found, placeholder: undefined } : found;
        if (range.start.line > at[0] || range.end.line < at[0]) return { reason: "Invalid rename location. The range must be on the line of the cursor." };
        return { range: fromRange(range), text: placeholder ?? document.getText(range) };
      } catch (error) {
        return { reason: reasonOf(error) };
      }
    },

    semanticTokens: async (id, uri, previous, token) =>
      convert.fromTokens(
        await this.askOf<vscode.SemanticTokens | vscode.SemanticTokensEdits>(
          id,
          uri,
          (provider: vscode.DocumentSemanticTokensProvider, document) =>
            previous !== undefined && provider.provideDocumentSemanticTokensEdits ? provider.provideDocumentSemanticTokensEdits(document, previous, tokenFor(token)) : provider.provideDocumentSemanticTokens(document, tokenFor(token)),
          token,
        ),
      ),
    rangeSemanticTokens: async (id, uri, range, token) => convert.fromTokens(await this.askOf(id, uri, (provider: vscode.DocumentRangeSemanticTokensProvider, document) => provider.provideDocumentRangeSemanticTokens(document, toRange(range), tokenFor(token)), token)),

    format: async (id, uri, options, token) => editsOf(await this.askOf(id, uri, (provider: vscode.DocumentFormattingEditProvider, document) => provider.provideDocumentFormattingEdits(document, { ...options }, tokenFor(token)), token)),
    formatRange: async (id, uri, ranges, options, token) =>
      editsOf(
        await this.askOf(
          id,
          uri,
          (provider: vscode.DocumentRangeFormattingEditProvider, document) =>
            ranges.length > 1 && provider.provideDocumentRangesFormattingEdits ? provider.provideDocumentRangesFormattingEdits(document, ranges.map(toRange), { ...options }, tokenFor(token)) : provider.provideDocumentRangeFormattingEdits(document, toRange(ranges[0]!), { ...options }, tokenFor(token)),
          token,
        ),
      ),
    formatOnType: async (id, uri, at, character, options, token) => editsOf(await this.askOf(id, uri, (provider: vscode.OnTypeFormattingEditProvider, document) => provider.provideOnTypeFormattingEdits(document, toPosition(at), character, { ...options }, tokenFor(token)), token)),

    signatureHelp: async (id, uri, at, { trigger, character, again, active }, token) => {
      const context: vscode.SignatureHelpContext = { triggerKind: trigger, triggerCharacter: character, isRetrigger: again, activeSignatureHelp: active && convert.toSignatureHelp(active) };
      return convert.fromSignatureHelp(await this.askOf(id, uri, (provider: vscode.SignatureHelpProvider, document) => provider.provideSignatureHelp(document, toPosition(at), tokenFor(token), context), token));
    },

    links: async (id, uri, token) => this.keep(id, await this.askOf<vscode.DocumentLink[]>(id, uri, (provider: vscode.DocumentLinkProvider, document) => provider.provideDocumentLinks(document, tokenFor(token)), token), (link) => convert.fromLink(link)),
    resolveLink: (id, item, token) => this.resolve<vscode.DocumentLink, ReturnType<typeof convert.fromLink>>(id, item, (provider: vscode.DocumentLinkProvider, one) => provider.resolveDocumentLink?.(one, tokenFor(token)), (link) => convert.fromLink(link), token),

    colors: async (id, uri, token) => (await this.askOf(id, uri, (provider: vscode.DocumentColorProvider, document) => provider.provideDocumentColors(document, tokenFor(token)), token))?.map(({ range, color }) => ({ range: fromRange(range), color: convert.fromColor(color) })),
    colorPresentations: async (id, uri, range, color, token) =>
      (await this.askOf(id, uri, (provider: vscode.DocumentColorProvider, document) => provider.provideColorPresentations(new Color(...color), { document, range: toRange(range) }, tokenFor(token)), token))?.map(convert.fromColorPresentation),

    inlayHints: async (id, uri, range, token) => this.keep(id, await this.askOf<vscode.InlayHint[]>(id, uri, (provider: vscode.InlayHintsProvider, document) => provider.provideInlayHints(document, toRange(range), tokenFor(token)), token), convert.fromInlayHint),
    resolveInlayHint: (id, item, token) => this.resolve<vscode.InlayHint, ReturnType<typeof convert.fromInlayHint>>(id, item, (provider: vscode.InlayHintsProvider, one) => provider.resolveInlayHint?.(one, tokenFor(token)), convert.fromInlayHint, token),

    folding: async (id, uri, token) => (await this.askOf(id, uri, (provider: vscode.FoldingRangeProvider, document) => provider.provideFoldingRanges(document, {}, tokenFor(token)), token))?.map(convert.fromFolding),
    selectionRanges: async (id, uri, at, token) => {
      const found = await this.askOf(id, uri, (provider: vscode.SelectionRangeProvider, document) => provider.provideSelectionRanges(document, at.map(toPosition), tokenFor(token)), token);
      // One for each place, in their order, or it cannot be told which is whose.
      return found?.length === at.length ? found.map(convert.fromSelectionRange) : undefined;
    },
    linkedEditing: async (id, uri, at, token) => {
      const found = await this.askOf(id, uri, (provider: vscode.LinkedEditingRangeProvider, document) => provider.provideLinkedEditingRanges(document, toPosition(at), tokenFor(token)), token);
      return found?.ranges && { ranges: found.ranges.map(fromRange), word: found.wordPattern && { source: found.wordPattern.source, flags: found.wordPattern.flags } };
    },

    hierarchy: async (id, uri, at, token) => {
      const types = this.providers.get(id)?.feature === "typeHierarchy";
      const found = await this.askOf<vscode.CallHierarchyItem | vscode.CallHierarchyItem[]>(id, uri, (provider, document) => (provider as vscode.CallHierarchyProvider & vscode.TypeHierarchyProvider)[types ? "prepareTypeHierarchy" : "prepareCallHierarchy"](document, toPosition(at), tokenFor(token)), token);
      return found && this.hierarchyItems(id, Array.isArray(found) ? found : [found]);
    },
    hierarchyLinks: async (id, key, direction, token) => {
      const from = this.kept.item(key)?.item;
      if (!from) return undefined;
      const found = await this.linksOf(id, from, direction, token);
      const extension = this.providers.get(id)?.extension;
      if (!found || !extension) return undefined;
      const list = this.kept.make<vscode.CallHierarchyItem>(extension);
      return { list: list.id, items: found.map(({ item, ranges }) => ({ item: convert.fromHierarchyItem(item, list), calls: ranges?.map(fromRange) })) };
    },

    drop: async (id, uri, at, data, token) => {
      const found = await this.askOf<vscode.DocumentDropEdit | vscode.DocumentDropEdit[]>(id, uri, (provider: vscode.DocumentDropEditProvider, document) => provider.provideDocumentDropEdits(document, toPosition(at), toTransfer(this.host, data), tokenFor(token)), token);
      return found && this.keep(id, Array.isArray(found) ? found : [found], convert.fromInsertion);
    },
    resolveInsertion: (id, item, token) =>
      this.resolve<vscode.DocumentPasteEdit, Awaited<ReturnType<typeof convert.fromInsertion>>>(
        id,
        item,
        (provider: vscode.DocumentPasteEditProvider & vscode.DocumentDropEditProvider, one) => (provider.resolveDocumentPasteEdit ?? provider.resolveDocumentDropEdit)?.call(provider, one, tokenFor(token)) as Result<vscode.DocumentPasteEdit>,
        convert.fromInsertion,
        token,
      ),
    preparePaste: async (id, uri, ranges, data, token) => {
      const transfer = toTransfer(this.host, data);
      const before = new Map(transfer);
      await this.askOf(id, uri, (provider: vscode.DocumentPasteEditProvider, document) => provider.prepareDocumentPaste?.(document, ranges.map(toRange), transfer, tokenFor(token)) as Result<undefined>, token);
      const added: { type: string; text: string }[] = [];
      for (const [type, item] of transfer) if (before.get(type) !== item) added.push({ type, text: await item.asString() });
      return added;
    },
    paste: async (id, uri, ranges, data, { trigger, only }, token) => {
      const context: vscode.DocumentPasteEditContext = { triggerKind: trigger, only: only === undefined ? undefined : new DocumentDropOrPasteEditKind(only) };
      return this.keep(id, await this.askOf<vscode.DocumentPasteEdit[]>(id, uri, (provider: vscode.DocumentPasteEditProvider, document) => provider.provideDocumentPasteEdits?.(document, ranges.map(toRange), toTransfer(this.host, data), context, tokenFor(token)), token), convert.fromInsertion);
    },
  };

  // ---- Hierarchies ----

  private hierarchyItems(id: number, found: readonly vscode.CallHierarchyItem[]) {
    const extension = this.providers.get(id)!.extension;
    const list = this.kept.make<vscode.CallHierarchyItem>(extension);
    return { list: list.id, items: found.filter((item) => item && isUri(item.uri) && Range.is(item.range)).map((item) => convert.fromHierarchyItem(item, list)) };
  }

  /** What calls an item and what it calls, or the types above it and below. */
  async linksOf(id: number, item: unknown, direction: HierarchyDirection, token?: Token): Promise<{ item: vscode.CallHierarchyItem; ranges?: vscode.Range[] }[] | undefined> {
    const cancel = tokenFor(token);
    switch (direction) {
      case "incoming":
        return (await this.ask(id, (provider: vscode.CallHierarchyProvider) => provider.provideCallHierarchyIncomingCalls(item as vscode.CallHierarchyItem, cancel), token))?.map(({ from, fromRanges }) => ({ item: from, ranges: fromRanges }));
      case "outgoing":
        return (await this.ask(id, (provider: vscode.CallHierarchyProvider) => provider.provideCallHierarchyOutgoingCalls(item as vscode.CallHierarchyItem, cancel), token))?.map(({ to, fromRanges }) => ({ item: to, ranges: fromRanges }));
      case "supertypes":
        return (await this.ask(id, (provider: vscode.TypeHierarchyProvider) => provider.provideTypeHierarchySupertypes(item as vscode.TypeHierarchyItem, cancel), token))?.map((item) => ({ item }));
      case "subtypes":
        return (await this.ask(id, (provider: vscode.TypeHierarchyProvider) => provider.provideTypeHierarchySubtypes(item as vscode.TypeHierarchyItem, cancel), token))?.map((item) => ({ item }));
    }
  }

  /** The providers of a feature for a document, the closest match first. */
  for(feature: Feature, document: vscode.TextDocument): number[] {
    return [...this.providers.values()]
      .filter((entry) => entry.feature === feature)
      .map((entry) => ({ id: entry.id, score: matchSelector(entry.selector, document, this.notebookOf(document.uri)) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || b.id - a.id)
      .map(({ id }) => id);
  }
  /** Asks one provider for where a hierarchy starts. */
  async hierarchyOf(id: number, document: vscode.TextDocument, position: vscode.Position): Promise<vscode.CallHierarchyItem[]> {
    const found = await this.service.hierarchy(id, document.uri, fromPosition(position));
    return (found?.items ?? []).map(({ key }) => this.kept.item(key)!.item as vscode.CallHierarchyItem);
  }

  // ---- The namespace ----

  private register<F extends Feature>(extension: Extension, feature: F, selector: vscode.DocumentSelector, provider: unknown, options: ProviderOptions[F], changes?: vscode.Event<unknown>, kept?: KeptList): Disposable {
    if (typeof provider !== "object" && typeof provider !== "function") throw new Error("Illegal argument: provider");
    const id = ++this.last;
    const { languages } = this.host.window;
    this.providers.set(id, { id, feature, extension, selector, provider, kept });
    languages.onProvider(id, feature, extension.id, convert.fromSelector(selector), options);
    const listening = changes && extension.event(changes)(() => languages.onProviderChanged(id));
    return new Disposable(() => {
      listening?.dispose();
      if (kept) this.kept.drop(kept);
      if (this.providers.delete(id)) languages.onProviderGone(id);
    });
  }

  private status(extension: Extension, id: string, selector: vscode.DocumentSelector): vscode.LanguageStatusItem {
    const key = `${extension.id}/${id}/${++this.lastStatus}`;
    const { languages } = this.host.window;
    let disposed = false;
    const fields = {
      name: undefined as string | undefined,
      selector,
      severity: LanguageStatusSeverity.Information as vscode.LanguageStatusSeverity,
      text: "",
      detail: undefined as string | undefined,
      busy: false,
      command: undefined as vscode.Command | undefined,
      accessibilityInformation: undefined as vscode.AccessibilityInformation | undefined,
    };
    let kept: KeptList | undefined;
    const send = soon(() => {
      if (disposed) return;
      if (kept) this.kept.release(kept.id);
      kept = this.kept.make(extension);
      const { selector: where, command, accessibilityInformation, ...rest } = fields;
      const data: LanguageStatusData = { ...rest, extension: extension.id, selector: convert.fromSelector(where), command: kept.command(command), label: accessibilityInformation?.label };
      languages.onStatus(key, data);
    });
    send();
    const item = observed(fields, send) as unknown as vscode.LanguageStatusItem;
    Object.defineProperty(item, "id", { value: id, enumerable: true });
    item.dispose = () => {
      if (disposed) return;
      disposed = true;
      languages.onStatus(key, undefined);
    };
    return item;
  }

  api(extension: Extension): Api {
    const { diagnostics, documents, host } = this;
    const add = <F extends Feature>(feature: F, selector: vscode.DocumentSelector, provider: unknown, options: ProviderOptions[F], changes?: vscode.Event<unknown>, kept?: KeptList) => this.register(extension, feature, selector, provider, options, changes, kept);
    const legend = ({ tokenTypes, tokenModifiers }: vscode.SemanticTokensLegend) => ({ types: [...tokenTypes], modifiers: [...tokenModifiers] });
    const kinds = (values: readonly { value: string }[] | undefined) => values?.map(({ value }) => value);
    return {
      getLanguages: () => host.window.documents.languages(),
      setTextDocumentLanguage: async (document, language) => {
        await host.window.documents.setLanguage(document.uri, language);
        return documents.get(document.uri)?.api ?? document;
      },
      match: (selector, document) => matchSelector(selector, document, this.notebookOf(document.uri)),
      onDidChangeDiagnostics: extension.event(diagnostics.onDidChange),
      getDiagnostics: ((uri?: vscode.Uri) => diagnostics.get(uri)) as Api["getDiagnostics"],
      createDiagnosticCollection: (name) => diagnostics.create(extension, name),
      createLanguageStatusItem: (id, selector) => this.status(extension, id, selector),
      registerCompletionItemProvider: (selector, provider, ...triggers) => add("completion", selector, provider, { triggers: strings(triggers.flat()), resolves: !!provider.resolveCompletionItem }),
      registerInlineCompletionItemProvider: (selector, provider) => add("inlineCompletion", selector, provider, {}),
      registerCodeActionsProvider: (selector, provider, metadata) => {
        const kept = this.kept.make(extension);
        const documentation = metadata?.documentation?.flatMap(({ kind, command }) => {
          const data = kept.command(command);
          return data ? [{ kind: kind.value, command: data }] : [];
        });
        return add("codeAction", selector, provider, { kinds: kinds(metadata?.providedCodeActionKinds), resolves: !!provider.resolveCodeAction, documentation }, undefined, kept);
      },
      registerCodeLensProvider: (selector, provider) => add("codeLens", selector, provider, { resolves: !!provider.resolveCodeLens }, provider.onDidChangeCodeLenses),
      registerDefinitionProvider: (selector, provider) => add("definition", selector, provider, {}),
      registerImplementationProvider: (selector, provider) => add("implementation", selector, provider, {}),
      registerTypeDefinitionProvider: (selector, provider) => add("typeDefinition", selector, provider, {}),
      registerDeclarationProvider: (selector, provider) => add("declaration", selector, provider, {}),
      registerHoverProvider: (selector, provider) => add("hover", selector, provider, {}),
      registerEvaluatableExpressionProvider: (selector, provider) => add("evaluatableExpression", selector, provider, {}),
      registerInlineValuesProvider: (selector, provider) => add("inlineValues", selector, provider, {}, provider.onDidChangeInlineValues),
      registerDocumentHighlightProvider: (selector, provider) => add("highlights", selector, provider, {}),
      registerDocumentSymbolProvider: (selector, provider, metadata) => add("symbols", selector, provider, { label: metadata?.label }),
      registerWorkspaceSymbolProvider: (provider) => add("workspaceSymbols", [], provider, { resolves: !!provider.resolveWorkspaceSymbol }),
      registerReferenceProvider: (selector, provider) => add("references", selector, provider, {}),
      registerRenameProvider: (selector, provider) => add("rename", selector, provider, { prepares: !!provider.prepareRename }),
      registerDocumentSemanticTokensProvider: (selector, provider, own) => add("semanticTokens", selector, provider, legend(own), provider.onDidChangeSemanticTokens),
      registerDocumentRangeSemanticTokensProvider: (selector, provider, own) => add("rangeSemanticTokens", selector, provider, legend(own), provider.onDidChangeSemanticTokens),
      registerDocumentFormattingEditProvider: (selector, provider) => add("format", selector, provider, {}),
      registerDocumentRangeFormattingEditProvider: (selector, provider) => add("formatRange", selector, provider, { many: !!provider.provideDocumentRangesFormattingEdits }),
      registerOnTypeFormattingEditProvider: (selector, provider, first, ...more) => add("formatOnType", selector, provider, { triggers: strings([first, ...more]) }),
      registerSignatureHelpProvider: ((selector: vscode.DocumentSelector, provider: vscode.SignatureHelpProvider, first?: string | vscode.SignatureHelpProviderMetadata, ...more: string[]) => {
        const { triggerCharacters, retriggerCharacters } = typeof first === "object" ? first : { triggerCharacters: [first, ...more], retriggerCharacters: [] };
        return add("signatureHelp", selector, provider, { triggers: strings(triggerCharacters), retriggers: strings(retriggerCharacters) });
      }) as Api["registerSignatureHelpProvider"],
      registerDocumentLinkProvider: (selector, provider) => add("links", selector, provider, { resolves: !!provider.resolveDocumentLink }),
      registerColorProvider: (selector, provider) => add("colors", selector, provider, {}),
      registerInlayHintsProvider: (selector, provider) => add("inlayHints", selector, provider, { resolves: !!provider.resolveInlayHint }, provider.onDidChangeInlayHints),
      registerFoldingRangeProvider: (selector, provider) => add("folding", selector, provider, {}, provider.onDidChangeFoldingRanges),
      registerSelectionRangeProvider: (selector, provider) => add("selectionRanges", selector, provider, {}),
      registerCallHierarchyProvider: (selector, provider) => add("callHierarchy", selector, provider, {}),
      registerTypeHierarchyProvider: (selector, provider) => add("typeHierarchy", selector, provider, {}),
      registerLinkedEditingRangeProvider: (selector, provider) => add("linkedEditing", selector, provider, {}),
      registerDocumentDropEditProvider: (selector, provider, metadata) => add("drop", selector, provider, { kinds: kinds(metadata?.providedDropEditKinds), types: [...(metadata?.dropMimeTypes ?? ["*/*"])], resolves: !!provider.resolveDocumentDropEdit }),
      registerDocumentPasteEditProvider: (selector, provider, metadata) =>
        add("paste", selector, provider, {
          kinds: kinds(metadata.providedPasteEditKinds) ?? [],
          copyTypes: metadata.copyMimeTypes && [...metadata.copyMimeTypes],
          pasteTypes: metadata.pasteMimeTypes && [...metadata.pasteMimeTypes],
          prepares: !!provider.prepareDocumentPaste,
          provides: !!provider.provideDocumentPasteEdits,
          resolves: !!provider.resolveDocumentPasteEdit,
        }),
      setLanguageConfiguration: (language, configuration) => {
        const { wordPattern } = configuration;
        if (wordPattern && wordPattern.source !== "^" && wordPattern.test("")) throw new Error(`Invalid language configuration: wordPattern '${wordPattern}' is not allowed to match the empty string.`);
        const id = ++this.last;
        host.window.languages.onConfiguration(id, language, convert.fromLanguageConfiguration(configuration));
        return new Disposable(() => host.window.languages.onConfigurationGone(id));
      },
    };
  }
}

const LOCATION_METHODS: Partial<Record<Feature, string>> = {
  definition: "provideDefinition",
  declaration: "provideDeclaration",
  typeDefinition: "provideTypeDefinition",
  implementation: "provideImplementation",
  references: "provideReferences",
};

const editsOf = (edits: readonly vscode.TextEdit[] | undefined) => (Array.isArray(edits) ? (edits as vscode.TextEdit[]).filter((edit) => TextEdit.is(edit)).map(fromTextEdit) : undefined);
const reasonOf = (error: unknown): string => (typeof error === "string" ? error : error instanceof Error && error.message ? error.message : "Internal error.");
