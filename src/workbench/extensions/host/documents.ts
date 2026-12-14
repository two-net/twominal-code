// Tells the extension host of every open text, and does for extensions what
// they ask of one (SRS EXT-6).

import { batch, effect, type ReadonlySignal } from "@preact/signals";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { ILanguageConfigurationService } from "monaco-editor/editor/common/languages/languageConfigurationRegistry";
import { DisposableStore, type Disposable } from "../../../base/event";
import { t } from "../../../base/l10n";
import { decode, encode, encodingFromBOM, isEncoding, sniff } from "../../../editor-core/encoding";
import { monaco } from "../../../editor-core/monaco";
import { resources } from "../../../editor-core/resources";
import { registerSaveParticipant } from "../../../editor-core/saveFlow";
import { textFiles } from "../../../editor-core/textFiles";
import { TextFile } from "../../../editor-core/textFile";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { DocumentData, RangeData, UriLike, WindowServices } from "../../../extension-host/protocol/services";
import { settingValue } from "../../config/settingValue";
import { unsaved } from "../../editor/documents";
import { saveAs, saveFile } from "../../editor/editorActions";
import { agentEdits } from "../../agents/agentEdits";
import { editors } from "../../editor/editors";
import { CELL_SCHEME, type Cell } from "../../notebook/notebookModel";
import { notebooks } from "../../notebook/notebooks";
import { tryEditData } from "./edits";

/** Extensions do not get to see texts that are longer. */
const MAX_LENGTH = 50 * 1024 * 1024;
/** How long a document that only an extension opened stays. */
const KEEP_TIME = 3 * 60_000;

export const rangeData = (range: monaco.IRange): RangeData => [range.startLineNumber - 1, range.startColumn - 1, range.endLineNumber - 1, range.endColumn - 1];
export const monacoRange = ([startLine, start, endLine, end]: RangeData): monaco.Range => new monaco.Range(startLine + 1, start + 1, endLine + 1, end + 1);
export const monacoUri = (uri: UriLike): monaco.Uri => monaco.Uri.from(uri);

interface Followed extends Disposable {
  model: monaco.editor.ITextModel;
  /** Tells now whether it has unsaved changes, if the host thinks otherwise. */
  sendState(): void;
}

/** What else there is to know about a text. */
interface State {
  dirty: ReadonlySignal<boolean>;
  encoding?: ReadonlySignal<string>;
  /** If the text itself may not know it. */
  language?: ReadonlySignal<string>;
}
/** Untitled files that an extension made. */
const made = new WeakSet<object>();
/** For extensions, these have unsaved changes from the start, also without a text, as does what is meant to become a certain file. */
const isNew = (state: object) => made.has(state) || (state instanceof TextFile && state.plannedPath !== undefined);
const stateOf = (state: State | undefined) => ({ dirty: !!state && (state.dirty.peek() || isNew(state)), encoding: state?.encoding?.peek() ?? "utf8" });
const dataOf = (model: monaco.editor.ITextModel, state: ReturnType<typeof stateOf>, language = model.getLanguageId()): DocumentData => ({ uri: model.uri, language, version: model.getVersionId(), eol: model.getEOL(), lines: model.getLinesContent(), ...state });

/** The open texts as the host knows them. */
export class HostDocuments {
  private readonly followed = new Map<string, Followed>();
  private readonly languages = new Set<string>();
  /** Texts without a file of their own, such as the left side of a diff. */
  private shown: readonly monaco.editor.ITextModel[] = [];
  private files: readonly TextFile[] = [];
  /** Cells of notebooks, which the host opens and closes with their notebooks. */
  private readonly cells = new Map<string, Followed>();

  constructor(private readonly run: HostRun) {}

  start(): void {
    const { host, store } = this.run;
    store.add({
      dispose: effect(() => {
        this.files = textFiles.files.value;
        this.sync();
      }),
    });
    store.add({ dispose: () => [...this.followed.values(), ...this.cells.values()].forEach((one) => one.dispose()) });
    store.add(
      StandaloneServices.get(ILanguageConfigurationService).onDidChange((event) => {
        for (const language of this.languages) if (event.affects(language)) this.sendWords(language);
      }),
    );
    store.add(
      registerSaveParticipant(async (model, reason) => {
        if (!this.followed.has(model.uri.toString())) return { edits: [] };
        const edits = await host.documents.willSave(model.uri, { explicit: 1, delay: 2, focus: 3 }[reason]);
        const eol = edits.findLast((edit) => edit.eol)?.eol;
        return {
          edits: edits.filter((edit) => !edit.eol || edit.text).map(({ range, text }) => ({ range: monacoRange(range), text })),
          eol: eol === "\n" || eol === "\r\n" ? eol : undefined,
        };
      }),
    );
    store.add(
      textFiles.onDidSave(({ file }) => {
        if (!this.has(file.model)) return;
        // Who hears that it is saved finds no unsaved changes.
        this.followed.get(file.resource.toString())!.sendState();
        host.documents.onSaved(file.resource);
      }),
    );
  }

  has(model: monaco.editor.ITextModel | null | undefined): boolean {
    if (!model) return false;
    const address = model.uri.toString();
    return (this.followed.get(address) ?? this.cells.get(address))?.model === model;
  }

  /** The text of a cell, as the host has to have it, which then hears of changes. `dirty` is that of the notebook. */
  followCell(cell: Cell, dirty: ReadonlySignal<boolean>): DocumentData {
    const address = cell.uri.toString();
    if (!this.cells.has(address)) this.cells.set(address, this.follow(cell.model, { dirty, language: cell.language }));
    return dataOf(cell.model, { dirty: dirty.peek(), encoding: "utf8" }, cell.language.peek());
  }
  letGo(cell: Cell): void {
    this.cells.get(cell.uri.toString())?.dispose();
    this.cells.delete(cell.uri.toString());
  }

  /** The texts that editors show now, with and without files. */
  show(models: readonly monaco.editor.ITextModel[]): void {
    this.shown = models;
    this.sync();
  }

  private sync(): void {
    const wanted = new Map<string, [monaco.editor.ITextModel, TextFile | undefined]>();
    for (const file of this.files) wanted.set(file.resource.toString(), [file.model, file]);
    for (const model of this.shown) if (!model.isDisposed() && model.uri.scheme !== CELL_SCHEME && !wanted.has(model.uri.toString())) wanted.set(model.uri.toString(), [model, undefined]);
    for (const [key, one] of [...this.followed]) {
      if (wanted.get(key)?.[0] === one.model) continue;
      this.followed.delete(key);
      one.dispose();
      this.run.host.documents.onClosed(one.model.uri);
    }
    for (const [key, [model, file]] of wanted) {
      if (this.followed.has(key) || model.getValueLength() > MAX_LENGTH) continue;
      this.run.host.documents.onOpened(dataOf(model, stateOf(file)));
      this.followed.set(key, this.follow(model, file));
    }
  }

  private sendWords(language: string): void {
    const { source, flags } = StandaloneServices.get(ILanguageConfigurationService).getLanguageConfiguration(language).getWordDefinition();
    this.run.host.documents.onWords(language, source, flags);
  }

  private follow(model: monaco.editor.ITextModel, file: State | undefined): Followed {
    const { documents } = this.run.host;
    const { uri } = model;
    const words = (language: string) => {
      if (this.languages.has(language)) return;
      this.languages.add(language);
      this.sendWords(language);
    };
    const store = new DisposableStore();
    const stateNow = () => stateOf(file);
    let state = stateNow();
    let disposed = false;
    store.add({ dispose: () => void (disposed = true) });
    const sendState = () => {
      const now = stateNow();
      if (disposed || (now.dirty === state.dirty && now.encoding === state.encoding)) return;
      state = now;
      documents.onState(uri, now);
    };
    words(model.getLanguageId());
    store.add(
      model.onDidChangeContent(({ versionId, eol, changes, isUndoing, isRedoing }) => {
        state = { ...state, dirty: stateNow().dirty };
        documents.onChanged(uri, {
          version: versionId,
          eol,
          dirty: state.dirty,
          reason: isUndoing ? "undo" : isRedoing ? "redo" : undefined,
          changes: changes.map(({ range, rangeOffset, rangeLength, text }) => ({ range: rangeData(range), offset: rangeOffset, length: rangeLength, text })),
        });
      }),
    );
    store.add(
      model.onDidChangeLanguage(({ newLanguage }) => {
        words(newLanguage);
        if (!file?.language) documents.onLanguage(uri, newLanguage);
      }),
    );
    // That of a cell can be one that the window does not know.
    let language = file?.language?.peek();
    store.add({
      dispose: effect(() => {
        const next = file?.language?.value;
        if (next !== undefined && next !== language) documents.onLanguage(uri, next);
        language = next;
      }),
    });
    if (file) {
      store.add({
        dispose: effect(() => {
          void [file.dirty.value, file.encoding?.value];
          // A change of the text says itself whether the document is dirty, and it comes after this.
          queueMicrotask(sendState);
        }),
      });
    }
    return { model, sendState, dispose: () => store.dispose() };
  }
}

/** Keeps a document that nothing shows for a while; one with unsaved changes stays until something does. */
export function keepForAWhile(file: TextFile): void {
  textFiles.acquire(file);
  const release = () => {
    if (file.dirty.peek() && !file.model.isDisposed()) setTimeout(release, KEEP_TIME);
    else textFiles.release(file);
  };
  setTimeout(release, KEEP_TIME);
}

/** Extensions hear of it only when it is known that one of them made it. */
const makeUntitled = (make: () => TextFile): TextFile =>
  batch(() => {
    const file = make();
    made.add(file);
    return file;
  });

/** The mark at the start of the file says it, whatever else is asked for. */
const hasBOM = (encoding: string) => ["utf8bom", "utf16le", "utf16be"].includes(encoding);

const utf8 = new TextEncoder();

export function documentServices({ host, store }: HostRun): WindowServices["documents"] {
  /** Who makes up texts, by number. Several can do so for one scheme, which is registered once. */
  const providers = new Map<number, string>();
  const schemes = new Map<string, Disposable>();
  /** Counts the changes of each made-up text, which stands for the time of its last one. */
  const versions = new Map<string, number>();
  store.add({ dispose: () => schemes.forEach((scheme) => scheme.dispose()) });

  const fileOf = (uri: UriLike): TextFile => {
    const file = textFiles.byUri(monacoUri(uri).toString());
    if (!file) throw new Error(t("{0} is not open.", uri.toString()));
    return file;
  };
  /** The encoding for a text: the one that is asked for, or the one of a file. */
  const encodingOf = ({ encoding, uri }: { encoding?: string; uri?: UriLike }): string =>
    (encoding !== undefined && isEncoding(encoding) ? encoding : undefined) ?? (uri && textFiles.byUri(monacoUri(uri).toString())?.encoding.peek()) ?? settingValue<string>("files.encoding", "utf8", uri?.scheme === "file" ? { resource: uri.fsPath } : undefined);

  return {
    open: async (given, encoding) => {
      const uri = monacoUri(given);
      if (notebooks.withCell(monaco.editor.getModel(uri))) return uri;
      const known = textFiles.byUri(uri.toString());
      const file = known ?? (uri.scheme === "untitled" ? makeUntitled(() => textFiles.restoreUntitled(uri.path, "")) : await textFiles.openResource(uri, { encoding }));
      // Somebody may have opened it with another one, also just now.
      if (encoding && isEncoding(encoding) && file.encoding.peek() !== encoding) {
        if (file.isUntitled) file.setEncodingForSave(encoding);
        else if (file.dirty.peek()) throw new Error(t("{0} has unsaved changes, so it cannot be read again as {1}.", file.name.peek(), encoding));
        else if (!(known === undefined && hasBOM(file.encoding.peek()))) await file.reopenWithEncoding(encoding);
      }
      if (file.model.getValueLength() > MAX_LENGTH) throw new Error(t("Files above 50MB cannot be synchronized with extensions."));
      keepForAWhile(file);
      return file.resource;
    },
    create: async ({ language, content, encoding }) => {
      const file = makeUntitled(() => textFiles.newUntitled(content, language));
      if (encoding && isEncoding(encoding)) file.setEncodingForSave(encoding);
      keepForAWhile(file);
      return file.resource;
    },
    // A cell is saved with its notebook.
    save: (uri) => saveFile(notebooks.withCell(monaco.editor.getModel(monacoUri(uri)))?.notebook ?? fileOf(uri)),
    saveAs: async (uri) => (await saveAs(fileOf(uri)))?.resource,
    saveAll: async (untitledToo) => {
      const results: boolean[] = [];
      for (const file of unsaved.peek()) if (untitledToo || !file.isUntitled) results.push(await saveFile(file));
      return results.every(Boolean);
    },
    setLanguage: async (uri, language) => {
      if (!monaco.languages.getLanguages().some(({ id }) => id === language)) throw new Error(t("Unknown language id: {0}", language));
      const cell = notebooks.withCell(monaco.editor.getModel(monacoUri(uri)));
      if (cell) cell.notebook.setLanguage(cell.cell, language);
      else monaco.editor.setModelLanguage(fileOf(uri).model, language);
    },
    languages: async () => [...new Set(monaco.languages.getLanguages().map(({ id }) => id))],
    onContentProvider: (id, scheme) => {
      providers.set(id, scheme);
      if (schemes.has(scheme)) return;
      const registration = resources.register(scheme, (uri) => {
        const version = (size: number) => ({ mtime: versions.get(uri.toString()) ?? 0, size });
        const read = async () => {
          // The newest provider that has something to say.
          for (const [other] of [...providers].filter(([, own]) => own === scheme).reverse()) {
            const text = await host.documents.content(other, uri);
            if (text !== undefined) return utf8.encode(text);
          }
          throw new Error(`cannot open ${uri.toString(true)}. Detail: Unable to resolve text model content for resource`);
        };
        return {
          read: async () => {
            const bytes = await read();
            return { bytes, version: version(bytes.length), readonly: true };
          },
          // It is another one if its number is; the size is not known without reading.
          stat: async () => version(-1),
          write: () => Promise.reject(new Error(t("This document is read-only."))),
        };
      });
      schemes.set(scheme, registration);
    },
    onContentProviderGone: (id) => {
      const scheme = providers.get(id);
      providers.delete(id);
      if (scheme === undefined || [...providers.values()].includes(scheme)) return;
      schemes.get(scheme)?.dispose();
      schemes.delete(scheme);
    },
    onContentChanged: (_id, given) => {
      const uri = monacoUri(given);
      versions.set(uri.toString(), (versions.get(uri.toString()) ?? 0) + 1);
      resources.changed([uri]);
    },
    applyEdit: (edits, { work, ...options }) => tryEditData(edits, { ...options, forAgent: agentEdits(work), editor: editors.activeCodeEditor() }),
    // UTF-16 has a mark in front, as without it nobody could tell.
    encode: async (text, options) => encode(text, encodingOf(options), true),
    decode: async (content, options) => {
      if (!encodingFromBOM(content) && sniff(content).binary) throw new Error(t("The content is binary and cannot be decoded as text."));
      return decode(content, encodingOf(options)).text;
    },
  };
}
