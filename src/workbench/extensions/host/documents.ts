// Tells the extension host of every open text, and does for extensions what
// they ask of one (SRS EXT-6).

import { effect } from "@preact/signals";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { ILanguageConfigurationService } from "monaco-editor/editor/common/languages/languageConfigurationRegistry";
import { DisposableStore, type Disposable } from "../../../base/event";
import { decode, encode } from "../../../editor-core/encoding";
import { monaco } from "../../../editor-core/monaco";
import { resources } from "../../../editor-core/resources";
import { registerSaveParticipant } from "../../../editor-core/saveFlow";
import { textFiles } from "../../../editor-core/textFiles";
import type { TextFile } from "../../../editor-core/textFile";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { RangeData, UriLike, WindowServices } from "../../../extension-host/protocol/services";
import { settingValue } from "../../config/settingValue";
import { unsaved } from "../../editor/documents";
import { saveAs, saveFile } from "../../editor/editorActions";
import { editors } from "../../editor/editors";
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

/** The open texts as the host knows them. */
export class HostDocuments {
  private readonly followed = new Map<string, Followed>();
  private readonly languages = new Set<string>();
  /** Texts without a file of their own, such as the left side of a diff. */
  private shown: readonly monaco.editor.ITextModel[] = [];
  private files: readonly TextFile[] = [];

  constructor(private readonly run: HostRun) {}

  start(): void {
    const { host, store } = this.run;
    store.add({
      dispose: effect(() => {
        this.files = textFiles.files.value;
        this.sync();
      }),
    });
    store.add({ dispose: () => this.followed.forEach((one) => one.dispose()) });
    store.add(
      StandaloneServices.get(ILanguageConfigurationService).onDidChange((event) => {
        for (const language of this.languages) if (event.affects(language)) this.sendWords(language);
      }),
    );
    store.add(
      registerSaveParticipant(async (model, reason) => {
        if (!this.followed.has(model.uri.toString())) return [];
        const edits = await host.documents.willSave(model.uri, { explicit: 1, delay: 2, focus: 3 }[reason]);
        return edits.map(({ range, text }) => ({ range: monacoRange(range), text }));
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
    return !!model && this.followed.get(model.uri.toString())?.model === model;
  }

  /** The texts that editors show now, with and without files. */
  show(models: readonly monaco.editor.ITextModel[]): void {
    this.shown = models;
    this.sync();
  }

  private sync(): void {
    const wanted = new Map<string, [monaco.editor.ITextModel, TextFile | undefined]>();
    for (const file of this.files) wanted.set(file.resource.toString(), [file.model, file]);
    for (const model of this.shown) if (!model.isDisposed() && !wanted.has(model.uri.toString())) wanted.set(model.uri.toString(), [model, undefined]);
    for (const [key, one] of [...this.followed]) {
      if (wanted.get(key)?.[0] === one.model) continue;
      this.followed.delete(key);
      one.dispose();
      this.run.host.documents.onClosed(one.model.uri);
    }
    for (const [key, [model, file]] of wanted) if (!this.followed.has(key) && model.getValueLength() <= MAX_LENGTH) this.followed.set(key, this.follow(model, file));
  }

  private sendWords(language: string): void {
    const { source, flags } = StandaloneServices.get(ILanguageConfigurationService).getLanguageConfiguration(language).getWordDefinition();
    this.run.host.documents.onWords(language, source, flags);
  }

  private follow(model: monaco.editor.ITextModel, file: TextFile | undefined): Followed {
    const { documents } = this.run.host;
    const { uri } = model;
    const words = (language: string) => {
      if (this.languages.has(language)) return;
      this.languages.add(language);
      this.sendWords(language);
    };
    const store = new DisposableStore();
    const stateNow = () => ({ dirty: file?.dirty.peek() ?? false, encoding: file?.encoding.peek() ?? "utf8" });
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
    documents.onOpened({ uri, language: model.getLanguageId(), version: model.getVersionId(), eol: model.getEOL(), lines: model.getLinesContent(), ...state });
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
        documents.onLanguage(uri, newLanguage);
      }),
    );
    if (file) {
      store.add({
        dispose: effect(() => {
          void [file.dirty.value, file.encoding.value];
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
    if (file.dirty.peek()) setTimeout(release, KEEP_TIME);
    else textFiles.release(file);
  };
  setTimeout(release, KEEP_TIME);
}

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
    if (!file) throw new Error(`${uri.toString()} is not open.`);
    return file;
  };
  /** The encoding for a text: the one that is asked for, or the one of a file. */
  const encodingOf = ({ encoding, uri }: { encoding?: string; uri?: UriLike }): string =>
    encoding ?? (uri && textFiles.byUri(monacoUri(uri).toString())?.encoding.peek()) ?? settingValue<string>("files.encoding", "utf8", uri?.scheme === "file" ? { resource: uri.fsPath } : undefined);

  return {
    open: async (given, encoding) => {
      const uri = monacoUri(given);
      const known = textFiles.byUri(uri.toString());
      const file = known ?? (await textFiles.openResource(uri, { encoding }));
      if (known && encoding && known.encoding.peek() !== encoding) {
        if (known.dirty.peek()) throw new Error(`${known.name.peek()} has unsaved changes, so it cannot be read again as ${encoding}.`);
        await known.reopenWithEncoding(encoding);
      }
      if (file.model.getValueLength() > MAX_LENGTH) throw new Error("Files above 50MB cannot be synchronized with extensions.");
      keepForAWhile(file);
      return file.resource;
    },
    create: async ({ language, content, encoding }) => {
      const file = textFiles.newUntitled(content, language);
      if (encoding) file.setEncodingForSave(encoding);
      keepForAWhile(file);
      return file.resource;
    },
    save: (uri) => saveFile(fileOf(uri)),
    saveAs: async (uri) => (await saveAs(fileOf(uri)))?.resource,
    saveAll: async (untitledToo) => {
      const results: boolean[] = [];
      for (const file of unsaved.peek()) if (untitledToo || !file.isUntitled) results.push(await saveFile(file));
      return results.every(Boolean);
    },
    setLanguage: async (uri, language) => {
      if (!monaco.languages.getLanguages().some(({ id }) => id === language)) throw new Error(`Unknown language id: ${language}`);
      monaco.editor.setModelLanguage(fileOf(uri).model, language);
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
          write: () => Promise.reject(new Error("This document is read-only.")),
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
    applyEdit: (edits, options) => tryEditData(edits, { ...options, editor: editors.activeCodeEditor() }),
    encode: async (text, options) => encode(text, encodingOf(options)),
    decode: async (content, options) => decode(content, encodingOf(options)).text,
  };
}
