// What everyone knows about a text together, for the extension that asks
// with `vscode.executeHoverProvider` and the like (SRS EXT-6). Monaco has
// commands that ask all of its providers and put the answers in order.

import { t } from "../../../base/l10n";
import { languageFeatures } from "../../../editor-core/languageFeatures";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import type { WindowLanguages } from "../../../extension-host/protocol/languages";
import type { UriLike } from "../../../extension-host/protocol/services";
import { workspaceSymbols } from "../../quickinput/editorQuickAccess";
import { commandService } from "../../services";
import { keepForAWhile, monacoRange, monacoUri, rangeData } from "./documents";
import * as data from "./languageData";

type Queries = Omit<WindowLanguages, `on${string}` | "transferred">;
const { monacoPosition } = data;

/** The text at an address. One that is not open is opened, for the host to know it. */
async function modelOf(given: UriLike): Promise<monaco.editor.ITextModel> {
  const uri = monacoUri(given);
  const shown = monaco.editor.getModel(uri);
  if (shown) return shown;
  const file = await textFiles.openResource(uri);
  keepForAWhile(file);
  return file.model;
}

async function query<T>(command: string, given: UriLike, ...args: unknown[]): Promise<T | undefined> {
  const { uri } = await modelOf(given);
  return (await commandService().executeCommand<T>(command, uri, ...args)) ?? undefined;
}

const LOCATIONS = {
  definition: "_executeDefinitionProvider",
  declaration: "_executeDeclarationProvider",
  typeDefinition: "_executeTypeDefinitionProvider",
  implementation: "_executeImplementationProvider",
  references: "_executeReferenceProvider",
} as const;

export function languageQueries(): Queries {
  type Edits = monaco.languages.TextEdit[];
  const never = () => new monaco.CancellationTokenSource().token;
  return {
    completion: async (uri, at, character, resolve) => {
      const found = await query<monaco.languages.CompletionList>("_executeCompletionItemProvider", uri, monacoPosition(at), character, resolve);
      return { incomplete: found?.incomplete ?? false, items: (found?.suggestions ?? []).map(data.completionData) };
    },
    codeAction: async (uri, range, only, resolve) => ((await query<monaco.languages.CodeAction[]>("_executeCodeActionProvider", uri, monacoRange(range), only, resolve)) ?? []).map(data.codeActionData),
    // Without a number, those that are not ready are given as well.
    codeLens: async (uri, resolve) => ((await query<monaco.languages.CodeLens[]>("_executeCodeLensProvider", uri, resolve || undefined)) ?? []).map(data.codeLensData),
    locations: async (feature, uri, at) => ((await query<monaco.languages.LocationLink[]>(LOCATIONS[feature], uri, monacoPosition(at))) ?? []).map(data.locationData),
    hover: async (uri, at) => ((await query<monaco.languages.Hover[]>(t("_executeHoverProvider"), uri, monacoPosition(at))) ?? []).map(data.hoverData),
    highlights: async (uri, at) => (await query<monaco.languages.DocumentHighlight[]>("_executeDocumentHighlights", uri, monacoPosition(at)))?.map(({ range, kind }) => ({ range: rangeData(range), kind })),
    symbols: async (uri) => {
      // Undefined tells that nobody knows, which is not the same as none.
      if (!languageFeatures().documentSymbolProvider.has(await modelOf(uri))) return undefined;
      return (await query<monaco.languages.DocumentSymbol[]>("_executeDocumentSymbolProvider", uri))?.map(data.symbolData);
    },
    workspaceSymbols: async (text) => (await workspaceSymbols(text)).map(({ name, kind, container, uri, range }) => ({ name, kind, container, uri, range: rangeData(range) })),
    rename: async (uri, at, name) => {
      const found = await query<monaco.languages.WorkspaceEdit & monaco.languages.Rejection>("_executeDocumentRenameProvider", uri, monacoPosition(at), name);
      if (found?.rejectReason) throw new Error(found.rejectReason);
      return data.editData(found?.edits ?? []);
    },
    prepareRename: async (uri, at) => {
      const found = await query<monaco.languages.RenameLocation>("_executePrepareRename", uri, monacoPosition(at));
      return found && { range: rangeData(found.range), text: found.text };
    },
    semanticLegend: async (uri, range) => {
      const model = await modelOf(uri);
      const { documentSemanticTokensProvider: whole, documentRangeSemanticTokensProvider: part } = languageFeatures();
      const legend = ((range ? undefined : whole.ordered(model)[0]) ?? part.ordered(model)[0])?.getLegend();
      return legend && { types: legend.tokenTypes, modifiers: legend.tokenModifiers };
    },
    semanticTokens: async (uri, range) => {
      const model = await modelOf(uri);
      const { documentSemanticTokensProvider: whole, documentRangeSemanticTokensProvider: part } = languageFeatures();
      const provider = range ? undefined : whole.ordered(model)[0];
      const found = provider ? await provider.provideDocumentSemanticTokens(model, null, never()) : await part.ordered(model)[0]?.provideDocumentRangeSemanticTokens(model, range ? monacoRange(range) : model.getFullModelRange(), never());
      return found && "data" in found ? { id: found.resultId, data: data.tokenBytes(found.data) } : undefined;
    },
    format: async (uri, options) => data.textEditData(await query<Edits>("_executeFormatDocumentProvider", uri, options)),
    formatRange: async (uri, range, options) => data.textEditData(await query<Edits>("_executeFormatRangeProvider", uri, monacoRange(range), options)),
    formatOnType: async (uri, at, character, options) => data.textEditData(await query<Edits>("_executeFormatOnTypeProvider", uri, monacoPosition(at), character, options)),
    signatureHelp: async (uri, at, character) => {
      const found = await query<monaco.languages.SignatureHelp>("_executeSignatureHelpProvider", uri, monacoPosition(at), character);
      return found && data.signatureHelpData(found);
    },
    links: async (uri, resolve) => ((await query<monaco.languages.ILink[]>("_executeLinkProvider", uri, resolve)) ?? []).map(data.linkData),
    colors: async (uri) => ((await query<{ range: monaco.IRange; color: [number, number, number, number] }[]>("_executeDocumentColorProvider", uri)) ?? []).map(({ range, color }) => ({ range: rangeData(range), color })),
    colorPresentations: async (uri, range, color) => {
      const { uri: own } = await modelOf(uri);
      const found = await commandService().executeCommand<monaco.languages.IColorPresentation[]>("_executeColorPresentationProvider", color, { uri: own, range: monacoRange(range) });
      return (found ?? []).map(data.colorPresentationData);
    },
    inlayHints: async (uri, range) => ((await query<monaco.languages.InlayHint[]>("_executeInlayHintProvider", uri, monacoRange(range))) ?? []).map(data.inlayHintData),
    folding: async (uri) => ((await query<monaco.languages.FoldingRange[]>("_executeFoldingRangeProvider", uri)) ?? []).map(data.foldingData),
    selectionRanges: async (uri, at) => ((await query<monaco.IRange[][]>("_executeSelectionRangeProvider", uri, at.map(monacoPosition))) ?? []).map((around) => around.map(rangeData)),
  };
}
