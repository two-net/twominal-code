// The commands with which extensions ask what all the providers of a
// language say (SRS EXT-6), as in
// https://code.visualstudio.com/api/references/commands.

import type * as vscode from "vscode";
import type { CommandData, HierarchyDirection, LocationFeature } from "../../protocol/languages";
import { asPosition, asUri, fromRange, toRange } from "../convert";
import * as convert from "../convertLanguages";
import type { Host } from "../host";
import { Range } from "./basics";
import type { BuiltInCommand } from "./commands";
import type { Documents } from "./documents";
import { CallHierarchyIncomingCall, CallHierarchyOutgoingCall, Color, ColorInformation, DocumentHighlight, FoldingRange, SemanticTokensLegend } from "./languageTypes";
import type { Languages } from "./languages";

const FORMATTING: vscode.FormattingOptions = { tabSize: 4, insertSpaces: true };

export function languageCommands(host: Host, documents: Documents, languages: Languages): [string, BuiltInCommand][] {
  const ask = host.window.languages;
  const { fromPosition } = convert;
  const uriOf = (value: unknown) => asUri(value);
  const placeOf = (value: unknown) => fromPosition(asPosition(value as vscode.Position));
  const rangeOf = (value: unknown) => fromRange(Range.of(value as vscode.Range));
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const count = (value: unknown) => (typeof value === "number" ? value : 0);
  const formatting = (value: unknown) => {
    const { tabSize, insertSpaces } = { ...FORMATTING, ...(value as object | undefined) } as vscode.FormattingOptions;
    return { tabSize, insertSpaces };
  };
  /** One of this host's is the very object that its extension gave. */
  const command = ({ id, title, tooltip, kept, args }: CommandData): vscode.Command => (kept && languages.kept.command(kept)?.command) || { command: id, title, tooltip, arguments: args };

  const locations =
    (feature: LocationFeature): BuiltInCommand =>
    async (_extension, [uri, at]) =>
      (await ask.locations(feature, uriOf(uri), placeOf(at))).map(convert.toLocation);
  const edits = (data: Awaited<ReturnType<typeof ask.format>>) => data && convert.toTextEdits(data);

  /** Which provider an item of a hierarchy came from. */
  const origins = new WeakMap<object, number>();
  const remember = <T extends object>(provider: number, items: T[]): T[] => (items.forEach((item) => origins.set(item, provider)), items);
  const prepare =
    (feature: "callHierarchy" | "typeHierarchy"): BuiltInCommand =>
    async (_extension, [uri, at]) => {
      const document = await documents.open(uriOf(uri));
      for (const provider of languages.for(feature, document)) {
        const items = await languages.hierarchyOf(provider, document, asPosition(at as vscode.Position));
        if (items.length) return remember(provider, items);
      }
      return [];
    };
  const links =
    (direction: HierarchyDirection): BuiltInCommand =>
    async (_extension, [item]) => {
      const provider = origins.get(item as object);
      const found = provider === undefined ? undefined : await languages.linksOf(provider, item, direction);
      if (!found) return [];
      remember(provider!, found.map((one) => one.item));
      return found.map(({ item: other, ranges = [] }) => (direction === "incoming" ? new CallHierarchyIncomingCall(other, ranges) : direction === "outgoing" ? new CallHierarchyOutgoingCall(other, ranges) : other));
    };
  const legend =
    (range: boolean): BuiltInCommand =>
    async (_extension, [uri]) => {
      const found = await ask.semanticLegend(uriOf(uri), range);
      return found && new SemanticTokensLegend(found.types, found.modifiers);
    };

  return Object.entries<BuiltInCommand>({
    "vscode.executeDefinitionProvider": locations("definition"),
    "vscode.executeDeclarationProvider": locations("declaration"),
    "vscode.executeTypeDefinitionProvider": locations("typeDefinition"),
    "vscode.executeImplementationProvider": locations("implementation"),
    "vscode.executeReferenceProvider": locations("references"),
    "vscode.executeHoverProvider": async (_extension, [uri, at]) => (await ask.hover(uriOf(uri), placeOf(at))).map(convert.toHover),
    "vscode.executeDocumentHighlights": async (_extension, [uri, at]) => (await ask.highlights(uriOf(uri), placeOf(at)))?.map(({ range, kind }) => new DocumentHighlight(toRange(range), kind)),
    "vscode.executeDocumentSymbolProvider": async (_extension, [uri]) => (await ask.symbols(uriOf(uri)))?.map((symbol) => convert.toSymbol(symbol, uriOf(uri))),
    "vscode.executeWorkspaceSymbolProvider": async (_extension, [query]) => (await ask.workspaceSymbols(text(query) ?? "")).map(convert.toWorkspaceSymbol),
    "vscode.executeCompletionItemProvider": async (_extension, [uri, at, character, resolve]) => {
      const { incomplete, items } = await ask.completion(uriOf(uri), placeOf(at), text(character), count(resolve));
      return { isIncomplete: incomplete, items: items.map((item) => convert.toCompletion(item, command)) } satisfies vscode.CompletionList;
    },
    "vscode.executeSignatureHelpProvider": async (_extension, [uri, at, character]) => {
      const found = await ask.signatureHelp(uriOf(uri), placeOf(at), text(character));
      return found && convert.toSignatureHelp(found);
    },
    "vscode.executeCodeActionProvider": async (_extension, [uri, range, kind, resolve]) => {
      const only = text(kind) ?? text((kind as { value?: unknown } | undefined)?.value);
      // What is only a command has always come back as such.
      return (await ask.codeAction(uriOf(uri), rangeOf(range), only, count(resolve))).map((action) => (action.command && !action.edit && action.kind === undefined ? command(action.command) : convert.toCodeAction(action, command)));
    },
    "vscode.executeCodeLensProvider": async (_extension, [uri, resolve]) => (await ask.codeLens(uriOf(uri), count(resolve))).map((lens) => convert.toCodeLens(lens, command)),
    "vscode.executeDocumentRenameProvider": async (_extension, [uri, at, name]) => convert.toWorkspaceEdit(await ask.rename(uriOf(uri), placeOf(at), text(name) ?? "")),
    "vscode.prepareRename": async (_extension, [uri, at]) => {
      const found = await ask.prepareRename(uriOf(uri), placeOf(at));
      return found && { range: toRange(found.range), placeholder: found.text };
    },
    "vscode.executeFormatDocumentProvider": async (_extension, [uri, options]) => edits(await ask.format(uriOf(uri), formatting(options))),
    "vscode.executeFormatRangeProvider": async (_extension, [uri, range, options]) => edits(await ask.formatRange(uriOf(uri), rangeOf(range), formatting(options))),
    "vscode.executeFormatOnTypeProvider": async (_extension, [uri, at, character, options]) => edits(await ask.formatOnType(uriOf(uri), placeOf(at), text(character) ?? "", formatting(options))),
    "vscode.executeLinkProvider": async (_extension, [uri, resolve]) => (await ask.links(uriOf(uri), count(resolve))).map(convert.toLink),
    "vscode.executeDocumentColorProvider": async (_extension, [uri]) => (await ask.colors(uriOf(uri))).map(({ range, color }) => new ColorInformation(toRange(range), new Color(...color))),
    "vscode.executeColorPresentationProvider": async (_extension, [color, where]) => {
      const { uri, range } = where as { uri: vscode.Uri; range: vscode.Range };
      return (await ask.colorPresentations(uriOf(uri), rangeOf(range), convert.fromColor(color as vscode.Color))).map(convert.toColorPresentation);
    },
    "vscode.executeInlayHintProvider": async (_extension, [uri, range]) => (await ask.inlayHints(uriOf(uri), rangeOf(range))).map((hint) => convert.toInlayHint(hint, command)),
    "vscode.executeFoldingRangeProvider": async (_extension, [uri]) => (await ask.folding(uriOf(uri))).map(([start, end, kind]) => new FoldingRange(start, end, kind)),
    "vscode.executeSelectionRangeProvider": async (_extension, [uri, positions]) => (await ask.selectionRanges(uriOf(uri), (positions as vscode.Position[]).map(placeOf))).map(convert.toSelectionRange),
    "vscode.executeInlineValueProvider": async (_extension, [uri, range, context]) => {
      const document = await documents.open(uriOf(uri));
      const { frameId, stoppedLocation } = context as vscode.InlineValueContext;
      const found = await Promise.all(languages.for("inlineValues", document).map((id) => languages.service.inlineValues(id, document.uri, rangeOf(range), { frameId, stopped: rangeOf(stoppedLocation) })));
      return found.flatMap((values) => (values ?? []).map(convert.toInlineValue));
    },
    "vscode.provideDocumentSemanticTokensLegend": legend(false),
    "vscode.provideDocumentRangeSemanticTokensLegend": legend(true),
    "vscode.provideDocumentSemanticTokens": async (_extension, [uri]) => {
      const found = await ask.semanticTokens(uriOf(uri));
      return found && convert.toTokens(found);
    },
    "vscode.provideDocumentRangeSemanticTokens": async (_extension, [uri, range]) => {
      const found = await ask.semanticTokens(uriOf(uri), rangeOf(range));
      return found && convert.toTokens(found);
    },
    "vscode.prepareCallHierarchy": prepare("callHierarchy"),
    "vscode.provideIncomingCalls": links("incoming"),
    "vscode.provideOutgoingCalls": links("outgoing"),
    "vscode.prepareTypeHierarchy": prepare("typeHierarchy"),
    "vscode.provideSupertypes": links("supertypes"),
    "vscode.provideSubtypes": links("subtypes"),
  });
}
