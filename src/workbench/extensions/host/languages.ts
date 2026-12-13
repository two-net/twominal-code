// Language features of extensions in Monaco's editors (SRS EXT-6, EXT-8).
// Each provider of an extension becomes one of Monaco's, which asks the host.
// Nothing waits for an answer: Monaco asks while the user goes on, and takes
// back what it needs no more.

import { HierarchicalKind } from "monaco-editor/base/common/hierarchicalKind";
import { createStringDataTransferItem, VSDataTransfer } from "monaco-editor/base/common/dataTransfer";
import { ILanguageConfigurationService } from "monaco-editor/editor/common/languages/languageConfigurationRegistry";
import type { CodeActionProvider, InsertionEdit, InsertionSession } from "monaco-editor/editor/common/services/languageFeatures";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { ExtensionIdentifier } from "monaco-editor/platform/extensions/common/extensions";
import { Emitter, type Disposable } from "../../../base/event";
import { callHierarchy, evaluatableExpressions, inlineValues, languageFeatures, typeHierarchy, type HierarchyItem, type HierarchyProvider } from "../../../editor-core/languageFeatures";
import { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { Feature, FilterData, InsertionData, Kept as KeptList, KeptData, ProviderOptions, TransferData, WindowLanguages } from "../../../extension-host/protocol/languages";
import { isCancelled } from "../../../extension-host/protocol/rpc";
import { errorMessage } from "../../../platform/ipc";
import { languageStatus } from "../../editor/languageStatus";
import { mainLog } from "../../output/output";
import { registerWorkspaceSymbolProvider, type WorkspaceSymbol } from "../../quickinput/editorQuickAccess";
import { extensionCatalog } from "../extensionsService";
import { diagnosticServices } from "./diagnostics";
import { monacoRange, monacoUri, rangeData, type HostDocuments } from "./documents";
import * as data from "./languageData";
import type { Kept } from "./languageData";
import { languageQueries } from "./languageQueries";

type Model = monaco.editor.ITextModel;
type Token = monaco.CancellationToken;
type Add<F extends Feature> = (selector: monaco.languages.LanguageSelector, options: ProviderOptions[F], changes: Emitter<void>) => Disposable;

/** How long the editor takes an answer for. What changes many files can need longer than what is shown while typing. */
const LIMIT = 30_000;
const LONG = 5 * 60_000;

/** One object for each extension: Monaco compares them. */
const identifiers = new Map<string, ExtensionIdentifier>();
function identifierOf(extension: string): ExtensionIdentifier {
  const key = extension.toLowerCase();
  if (!identifiers.has(key)) identifiers.set(key, new ExtensionIdentifier(extension));
  return identifiers.get(key)!;
}

/** What is being pasted or dropped, as long as an extension may ask for its files. */
class Transfers {
  private readonly open = new Map<number, (() => Promise<Uint8Array>)[]>();
  private last = 0;

  async add(transfer: VSDataTransfer): Promise<TransferData> {
    const id = ++this.last;
    const files: (() => Promise<Uint8Array>)[] = [];
    const items: TransferData["items"] = [];
    for (const [type, item] of transfer) {
      const file = item.asFile();
      files.push(() => (file ? file.data() : Promise.reject(new Error("This is not a file."))));
      items.push(file ? { type, file: { name: file.name, uri: file.uri } } : { type, text: await item.asString() });
    }
    this.open.set(id, files);
    return { id, items };
  }
  read(id: number, index: number): Promise<Uint8Array> {
    return this.open.get(id)?.[index]?.() ?? Promise.reject(new Error("What was pasted or dropped is gone."));
  }
  release(id: number): void {
    this.open.delete(id);
  }
}

export function languageServices({ host, store }: HostRun, documents: HostDocuments): WindowLanguages {
  const remote = host.languages;
  const providers = new Map<number, { changes: Emitter<void>; registration: Disposable }>();
  const configurations = new Map<number, Disposable>();
  const transfers = new Transfers();
  const service = languageFeatures();
  store.add({
    dispose: () => {
      for (const { registration } of providers.values()) registration.dispose();
      for (const one of configurations.values()) one.dispose();
    },
  });
  store.add(CommandsRegistry.registerCommand(data.KEPT_COMMAND, (_accessor, list, index, ...args) => remote.runKept([list as number, index as number], args)));

  /** Waits for an answer only so long. None comes if the host has ended, which is said elsewhere. */
  async function within<T>(limit: number, token: Token | undefined, ask: (token: Token) => Promise<T>): Promise<T | undefined> {
    const source = new monaco.CancellationTokenSource(token);
    const timer = setTimeout(() => source.cancel(), limit);
    try {
      return await ask(source.token);
    } catch (error) {
      if (!isCancelled(error) && !ended) mainLog.warn(`An extension's answer could not be used: ${errorMessage(error)}`);
      return undefined;
    } finally {
      clearTimeout(timer);
      source.dispose();
    }
  }
  let ended = false;
  store.add({ dispose: () => void (ended = true) });
  /** The same about a text, if the host knows it. */
  const about = async <T>(model: Model, token: Token | undefined, ask: (token: Token) => Promise<T>, limit = LIMIT): Promise<T | undefined> => (documents.has(model) ? within(limit, token, ask) : undefined);

  const release = (list: number) => () => remote.onRelease(list);
  const keyed = <D, M extends object>({ list, items }: KeptList<D>, convert: (item: D) => M): (M & Kept)[] => items.map((item, index) => ({ ...convert(item), kept: [list, index] as const }));
  const keyOf = (item: object): KeptData | undefined => (item as Kept).kept;
  /** Puts in what the host has to add to an item, which else stays as it is. */
  async function resolved<M extends object, D>(item: M, token: Token, ask: (key: KeptData, token: Token) => Promise<D | undefined>, convert: (data: D) => Partial<M>): Promise<M> {
    const key = keyOf(item);
    const more = key && (await within(LIMIT, token, (inner) => ask(key, inner)));
    return more ? { ...item, ...convert(more), kept: key } : item;
  }

  function locations(id: number, references = false) {
    return async (model: Model, position: monaco.Position, contextOrToken: Token | monaco.languages.ReferenceContext, token?: Token) => {
      const context = references ? { declaration: (contextOrToken as monaco.languages.ReferenceContext).includeDeclaration } : undefined;
      const found = await about(model, references ? token : (contextOrToken as Token), (inner) => remote.locations(id, model.uri, data.positionData(position), context, inner), references ? LONG : LIMIT);
      return found?.map(data.monacoLocation);
    };
  }

  function hierarchy(id: number): HierarchyProvider {
    const items = new WeakMap<HierarchyItem, KeptData>();
    const keep = (found: HierarchyItem & Kept): HierarchyItem => (items.set(found, found.kept!), found);
    return {
      prepare: async (model, position, token) => ((await about(model, token, (inner) => remote.hierarchy(id, model.uri, data.positionData(position), inner)))?.items ?? []).map((item) => keep(data.hierarchyItem(item))),
      links: async (item, direction, token) => {
        const found = await within(LONG, token, (inner) => remote.hierarchyLinks(id, items.get(item)!, direction, inner));
        return (found?.items ?? []).map(({ item: other, calls }) => ({ item: keep(data.hierarchyItem(other)), calls: calls?.map(monacoRange) }));
      },
    };
  }

  /** Edits for what is pasted or dropped, which end when the editor has chosen one. */
  const session = (found: KeptList<InsertionData> | undefined, transfer: TransferData): InsertionSession<InsertionEdit & Kept> | undefined => {
    const done = () => {
      transfers.release(transfer.id);
      if (found) remote.onRelease(found.list);
    };
    if (found?.items.length) return { edits: keyed(found, data.monacoInsertion), dispose: done };
    done();
    return undefined;
  };
  const kinds = (values: readonly string[] | undefined) => values?.map((value) => new HierarchicalKind(value));

  async function symbolsOf(id: number, resolves: boolean, query: string): Promise<WorkspaceSymbol[]> {
    const found = await within(LIMIT, undefined, (token) => remote.workspaceSymbols(id, query, token));
    if (!found) return [];
    return found.items.map(({ name, kind, container, uri, range }, index) => ({
      name,
      kind,
      container,
      uri: monacoUri(uri),
      range: monacoRange(range ?? [0, 0, 0, 0]),
      // Some know where a symbol is only when it is asked for.
      locate: range || !resolves ? undefined : async () => {
        const place = (await within(LIMIT, undefined, (token) => remote.resolveWorkspaceSymbol(id, [found.list, index], token)))?.range;
        return place && monacoRange(place);
      },
    }));
  }

  /** How each feature gets to whoever asks for it. */
  const features = (id: number, extension: string): { [F in Feature]: Add<F> } => {
    const extensionId = identifierOf(extension);
    const displayName = extensionCatalog.entry(extension)?.name ?? extension;
    const { uris, at } = { uris: (model: Model) => model.uri, at: data.positionData };
    return {
      completion: (selector, { triggers, resolves }) =>
        service.completionProvider.register(selector, {
          triggerCharacters: triggers,
          provideCompletionItems: async (model, position, context, token) => {
            const found = await about(model, token, (inner) => remote.completion(id, uris(model), at(position), { trigger: context.triggerKind, character: context.triggerCharacter }, inner));
            if (!found) return undefined;
            const places = [monacoRange(found.ranges[0]), monacoRange(found.ranges[1])] as const;
            return { suggestions: keyed(found, (item) => data.monacoCompletion(item, places)), incomplete: found.incomplete, dispose: release(found.list) };
          },
          resolveCompletionItem: resolves
            ? (item, token) =>
                resolved(
                  item,
                  token,
                  (key, inner) => remote.resolveCompletion(id, key, inner),
                  (more) => {
                    // Where it goes was settled when the list was made.
                    const { range: _range, sortText: _sort, filterText: _filter, ...rest } = data.monacoCompletion(more, [new monaco.Range(1, 1, 1, 1), new monaco.Range(1, 1, 1, 1)]);
                    return rest;
                  },
                )
            : undefined,
        }),
      inlineCompletion: (selector) =>
        service.inlineCompletionsProvider.register(selector, {
          displayName,
          provideInlineCompletions: async (model, position, context, token) => {
            const selected = context.selectedSuggestionInfo;
            const trigger = context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Automatic ? 1 : 0;
            const found = await about(model, token, (inner) => remote.inlineCompletion(id, uris(model), at(position), { trigger, selected: selected && { range: rangeData(selected.range), text: selected.text } }, inner));
            return found && Object.assign({ items: found.items.map(data.monacoInlineCompletion) }, { kept: [found.list, 0] as const });
          },
          disposeInlineCompletions: (completions) => {
            const key = keyOf(completions);
            if (key) remote.onRelease(key[0]);
          },
        }),
      codeAction: (selector, { kinds: own, resolves, documentation }) =>
        service.codeActionProvider.register(selector, {
          extensionId,
          displayName,
          providedCodeActionKinds: own,
          documentation: documentation?.map(({ kind, command }) => ({ kind, command: data.monacoCommand(command) })),
          provideCodeActions: async (model, range, context, token) => {
            const found = await about(model, token, (inner) => remote.codeAction(id, uris(model), selectionOrRange(range), { trigger: context.trigger, only: context.only, selection: range instanceof monaco.Selection }, inner));
            return found && { actions: keyed(found, data.monacoCodeAction), dispose: release(found.list) };
          },
          resolveCodeAction: resolves ? (action, token) => resolved(action, token, (key, inner) => remote.resolveCodeAction(id, key, inner), data.monacoCodeAction) : undefined,
        } satisfies CodeActionProvider),
      codeLens: (selector, { resolves }, changes) =>
        service.codeLensProvider.register(selector, {
          onDidChange: changes.event as unknown as monaco.IEvent<monaco.languages.CodeLensProvider>,
          provideCodeLenses: async (model, token) => {
            const found = await about(model, token, (inner) => remote.codeLens(id, uris(model), inner));
            return found && { lenses: keyed(found, data.monacoCodeLens), dispose: release(found.list) };
          },
          resolveCodeLens: resolves ? (_model, lens, token) => resolved(lens, token, (key, inner) => remote.resolveCodeLens(id, key, inner), data.monacoCodeLens) : undefined,
        }),
      definition: (selector) => service.definitionProvider.register(selector, { provideDefinition: locations(id) }),
      declaration: (selector) => service.declarationProvider.register(selector, { provideDeclaration: locations(id) }),
      typeDefinition: (selector) => service.typeDefinitionProvider.register(selector, { provideTypeDefinition: locations(id) }),
      implementation: (selector) => service.implementationProvider.register(selector, { provideImplementation: locations(id) }),
      references: (selector) => service.referenceProvider.register(selector, { provideReferences: locations(id, true) }),
      hover: (selector) =>
        service.hoverProvider.register(selector, {
          provideHover: async (model, position, token) => {
            const found = await about(model, token, (inner) => remote.hover(id, uris(model), at(position), inner));
            if (!found) return undefined;
            // Without a place, it is about the word there. Monaco shows none that has no place.
            const word = model.getWordAtPosition(position);
            const [start, end] = word ? [word.startColumn, word.endColumn] : [position.column, position.column];
            return { range: new monaco.Range(position.lineNumber, start, position.lineNumber, end), ...data.monacoHover(found) };
          },
        }),
      evaluatableExpression: (selector) =>
        evaluatableExpressions.register(selector, {
          provideExpression: async (model, position, token) => {
            const found = await about(model, token, (inner) => remote.evaluatableExpression(id, uris(model), data.positionData(position), inner));
            return found && { range: monacoRange(found.range), expression: found.expression };
          },
        }),
      inlineValues: (selector, _options, changes) =>
        inlineValues.register(selector, {
          onDidChange: changes.event,
          provideValues: async (model, range, { frameId, stopped }, token) => (await about(model, token, (inner) => remote.inlineValues(id, uris(model), rangeData(range), { frameId, stopped: rangeData(stopped) }, inner)))?.map(data.inlineValueOf),
        }),
      highlights: (selector) =>
        service.documentHighlightProvider.register(selector, {
          provideDocumentHighlights: async (model, position, token) => (await about(model, token, (inner) => remote.highlights(id, uris(model), at(position), inner)))?.map(({ range, kind }) => ({ range: monacoRange(range), kind })),
        }),
      symbols: (selector, { label }) =>
        service.documentSymbolProvider.register(selector, {
          displayName: label ?? displayName,
          provideDocumentSymbols: async (model, token) => (await about(model, token, (inner) => remote.symbols(id, uris(model), inner)))?.map(data.monacoSymbol),
        }),
      workspaceSymbols: (_selector, { resolves }) => ({ dispose: registerWorkspaceSymbolProvider({ provideWorkspaceSymbols: (query) => symbolsOf(id, resolves, query) }) }),
      rename: (selector, { prepares }) =>
        service.renameProvider.register(selector, {
          provideRenameEdits: async (model, position, name, token) => {
            const found = await about(model, token, (inner) => remote.rename(id, uris(model), at(position), name, inner), LONG);
            if (!found) return undefined;
            return "edits" in found ? data.monacoEdit(found.edits) : { edits: [], rejectReason: found.reason };
          },
          resolveRenameLocation: prepares
            ? async (model, position, token) => {
                const found = await about(model, token, (inner) => remote.prepareRename(id, uris(model), at(position), inner));
                if (!found) return undefined;
                return "range" in found ? { range: monacoRange(found.range), text: found.text } : { range: monaco.Range.fromPositions(position), text: "", rejectReason: found.reason };
              }
            : undefined,
        }),
      semanticTokens: (selector, { types, modifiers }, changes) =>
        service.documentSemanticTokensProvider.register(selector, {
          onDidChange: changes.event,
          getLegend: () => ({ tokenTypes: types, tokenModifiers: modifiers }),
          provideDocumentSemanticTokens: async (model, last, token) => {
            const found = await about(model, token, (inner) => remote.semanticTokens(id, uris(model), last ?? undefined, inner));
            if (!found) return undefined;
            if ("data" in found) return { resultId: found.id, data: data.tokenNumbers(found.data) };
            return { resultId: found.id, edits: found.edits.map(({ start, deleteCount, data: numbers }) => ({ start, deleteCount, data: numbers && data.tokenNumbers(numbers) })) };
          },
          // The extension knows its last result itself.
          releaseDocumentSemanticTokens: () => undefined,
        }),
      rangeSemanticTokens: (selector, { types, modifiers }, changes) =>
        service.documentRangeSemanticTokensProvider.register(selector, {
          onDidChange: changes.event,
          getLegend: () => ({ tokenTypes: types, tokenModifiers: modifiers }),
          provideDocumentRangeSemanticTokens: async (model, range, token) => {
            const found = await about(model, token, (inner) => remote.rangeSemanticTokens(id, uris(model), rangeData(range), inner));
            return found && "data" in found ? { resultId: found.id, data: data.tokenNumbers(found.data) } : undefined;
          },
        }),
      format: (selector) =>
        service.documentFormattingEditProvider.register(selector, {
          extensionId,
          displayName,
          provideDocumentFormattingEdits: async (model, { tabSize, insertSpaces }, token) => {
            const found = await about(model, token, (inner) => remote.format(id, uris(model), { tabSize, insertSpaces }, inner));
            return found && data.monacoTextEdits(found);
          },
        }),
      formatRange: (selector, { many }) => {
        const format = async (model: Model, ranges: readonly monaco.Range[], { tabSize, insertSpaces }: monaco.languages.FormattingOptions, token: Token) => {
          const found = await about(model, token, (inner) => remote.formatRange(id, uris(model), ranges.map(rangeData), { tabSize, insertSpaces }, inner));
          return found && data.monacoTextEdits(found);
        };
        return service.documentRangeFormattingEditProvider.register(selector, {
          extensionId,
          displayName,
          provideDocumentRangeFormattingEdits: (model, range, options, token) => format(model, [range], options, token),
          provideDocumentRangesFormattingEdits: many ? format : undefined,
        });
      },
      formatOnType: (selector, { triggers }) =>
        service.onTypeFormattingEditProvider.register(selector, {
          autoFormatTriggerCharacters: triggers,
          provideOnTypeFormattingEdits: async (model, position, character, { tabSize, insertSpaces }, token) => {
            const found = await about(model, token, (inner) => remote.formatOnType(id, uris(model), at(position), character, { tabSize, insertSpaces }, inner));
            return found && data.monacoTextEdits(found);
          },
        }),
      signatureHelp: (selector, { triggers, retriggers }) =>
        service.signatureHelpProvider.register(selector, {
          signatureHelpTriggerCharacters: triggers,
          signatureHelpRetriggerCharacters: retriggers,
          provideSignatureHelp: async (model, position, token, { triggerKind, triggerCharacter, isRetrigger, activeSignatureHelp }) => {
            const context = { trigger: triggerKind, character: triggerCharacter, again: isRetrigger, active: activeSignatureHelp && data.signatureHelpData(activeSignatureHelp) };
            const found = await about(model, token, (inner) => remote.signatureHelp(id, uris(model), at(position), context, inner));
            return found && { value: data.monacoSignatureHelp(found), dispose: () => undefined };
          },
        }),
      links: (selector, { resolves }) =>
        service.linkProvider.register(selector, {
          provideLinks: async (model, token) => {
            const found = await about(model, token, (inner) => remote.links(id, uris(model), inner));
            return found && { links: keyed(found, data.monacoLink), dispose: release(found.list) };
          },
          resolveLink: resolves ? (link, token) => resolved(link, token, (key, inner) => remote.resolveLink(id, key, inner), data.monacoLink) : undefined,
        }),
      colors: (selector) =>
        service.colorProvider.register(selector, {
          provideDocumentColors: async (model, token) => ((await about(model, token, (inner) => remote.colors(id, uris(model), inner))) ?? []).map(({ range, color: [red, green, blue, alpha] }) => ({ range: monacoRange(range), color: { red, green, blue, alpha } })),
          provideColorPresentations: async (model, { range, color: { red, green, blue, alpha } }, token) => (await about(model, token, (inner) => remote.colorPresentations(id, uris(model), rangeData(range), [red, green, blue, alpha], inner)))?.map(data.monacoColorPresentation),
        }),
      inlayHints: (selector, { resolves }, changes) =>
        service.inlayHintsProvider.register(selector, {
          displayName,
          onDidChangeInlayHints: changes.event,
          provideInlayHints: async (model, range, token) => {
            const found = await about(model, token, (inner) => remote.inlayHints(id, uris(model), rangeData(range), inner));
            return found && { hints: keyed(found, data.monacoInlayHint), dispose: release(found.list) };
          },
          resolveInlayHint: resolves ? (hint, token) => resolved(hint, token, (key, inner) => remote.resolveInlayHint(id, key, inner), data.monacoInlayHint) : undefined,
        }),
      folding: (selector, _options, changes) =>
        service.foldingRangeProvider.register(selector, {
          onDidChange: changes.event as unknown as monaco.IEvent<monaco.languages.FoldingRangeProvider>,
          provideFoldingRanges: async (model, _context, token) => (await about(model, token, (inner) => remote.folding(id, uris(model), inner)))?.map(data.monacoFolding),
        }),
      selectionRanges: (selector) =>
        service.selectionRangeProvider.register(selector, {
          provideSelectionRanges: async (model, positions, token) => (await about(model, token, (inner) => remote.selectionRanges(id, uris(model), positions.map(at), inner)))?.map((around) => around.map((range) => ({ range: monacoRange(range) }))),
        }),
      callHierarchy: (selector) => callHierarchy.register(selector, hierarchy(id)),
      typeHierarchy: (selector) => typeHierarchy.register(selector, hierarchy(id)),
      linkedEditing: (selector) =>
        service.linkedEditingRangeProvider.register(selector, {
          provideLinkedEditingRanges: async (model, position, token) => {
            const found = await about(model, token, (inner) => remote.linkedEditing(id, uris(model), at(position), inner));
            return found && { ranges: found.ranges.map(monacoRange), wordPattern: found.word && new RegExp(found.word.source, found.word.flags) };
          },
        }),
      drop: (selector, { kinds: own, types, resolves }) =>
        service.documentDropEditProvider.register(selector, {
          id: `${extension}.${id}`,
          dropMimeTypes: types,
          providedDropEditKinds: kinds(own),
          provideDocumentDropEdits: async (model, position, dropped, token) => {
            const transfer = await transfers.add(dropped);
            return session(await about(model, token, (inner) => remote.drop(id, uris(model), at(position), transfer, inner)), transfer);
          },
          resolveDocumentDropEdit: resolves ? (edit, token) => resolved(edit, token, (key, inner) => remote.resolveInsertion(id, key, inner), data.monacoInsertion) : undefined,
        }),
      paste: (selector, { kinds: own, copyTypes = [], pasteTypes = [], prepares, provides, resolves }) =>
        service.documentPasteEditProvider.register(selector, {
          id: `${extension}.${id}`,
          copyMimeTypes: copyTypes,
          pasteMimeTypes: pasteTypes,
          providedPasteEditKinds: kinds(own)!,
          prepareDocumentPaste: prepares
            ? async (model, ranges, copied, token) => {
                const transfer = await transfers.add(copied);
                const added = await about(model, token, (inner) => remote.preparePaste(id, uris(model), ranges.map(rangeData), transfer, inner));
                transfers.release(transfer.id);
                if (!added?.length) return undefined;
                const more = new VSDataTransfer();
                for (const { type, text } of added) more.replace(type, createStringDataTransferItem(text));
                return more;
              }
            : undefined,
          provideDocumentPasteEdits: provides
            ? async (model, ranges, pasted, context, token) => {
                const transfer = await transfers.add(pasted);
                return session(await about(model, token, (inner) => remote.paste(id, uris(model), ranges.map(rangeData), transfer, { trigger: context.triggerKind, only: context.only?.value }, inner)), transfer);
              }
            : undefined,
          resolveDocumentPasteEdit: resolves ? (edit, token) => resolved(edit, token, (key, inner) => remote.resolveInsertion(id, key, inner), data.monacoInsertion) : undefined,
        }),
    };
  };

  return {
    onProvider: <F extends Feature>(id: number, feature: F, extension: string, selector: FilterData[], options: ProviderOptions[F]) => {
      const changes = new Emitter<void>();
      const registration = (features(id, extension)[feature] as Add<F>)(data.monacoSelector(selector), options, changes);
      providers.set(id, { changes, registration });
    },
    onProviderGone: (id) => {
      providers.get(id)?.registration.dispose();
      providers.delete(id);
    },
    onProviderChanged: (id) => providers.get(id)?.changes.fire(),
    onConfiguration: (id, language, configuration) => {
      // Over what the language's own extension says.
      configurations.set(id, StandaloneServices.get(ILanguageConfigurationService).register(language, data.monacoLanguageConfiguration(configuration), 100));
    },
    onConfigurationGone: (id) => {
      configurations.get(id)?.dispose();
      configurations.delete(id);
    },
    onStatus: (id, status) => languageStatus.set(id, status && { ...status, selector: data.monacoSelector(status.selector), command: status.command && data.monacoCommand(status.command) }),
    transferred: (id, index) => transfers.read(id, index),
    ...diagnosticServices({ host, store }),
    ...languageQueries(),
  };
}

/** A selection keeps its direction. */
function selectionOrRange(range: monaco.Range | monaco.Selection): ReturnType<typeof rangeData> {
  if (!(range instanceof monaco.Selection)) return rangeData(range);
  return [range.selectionStartLineNumber - 1, range.selectionStartColumn - 1, range.positionLineNumber - 1, range.positionColumn - 1];
}
