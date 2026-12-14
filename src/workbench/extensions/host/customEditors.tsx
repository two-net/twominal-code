// The editors that extensions have for files (custom editors, SRS EXT-9). A
// page shows the file. What is edited is either the text that text editors
// have as well, or a document that only the extension understands: that one
// lives in the extension host, and here is what the window knows of it.

import { computed, effect, signal, untracked } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { Emitter, type Disposable } from "../../../base/event";
import { t } from "../../../base/l10n";
import { basename } from "../../../base/paths";
import { monaco } from "../../../editor-core/monaco";
import { TextFile } from "../../../editor-core/textFile";
import { textFiles } from "../../../editor-core/textFiles";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { CustomDocumentState, CustomEditorOptions, WindowCustomEditors } from "../../../extension-host/protocol/customEditors";
import type { PanelData, WebviewOptionsData } from "../../../extension-host/protocol/webviews";
import { copy } from "../../../platform/ipc";
import { otherDocuments, type DocumentBackup, type OtherDocument, type Unsaved } from "../../editor/documents";
import { editors, OWN_EDITOR, registerEditorType, setEditorChooser, type CustomInput } from "../../editor/editors";
import { NotebookInput } from "../../notebook/notebookInput";
import { notifications } from "../../notifications/notifications";
import type { ItemIcon } from "../../ui/FileIcon";
import { newToken, type Webview } from "../../webviews/webview";
import { contributedEditor, tellOfRivals, usualEditor } from "../editorPoints";
import { monacoUri } from "./documents";
import { iconOf } from "./quickInputs";
import { currentRun, isEnabled, makeWebview, nameOf, PageInput, placeOf } from "./webviews";

/** How long an extension that was started may take until its editor is there. */
const PROVIDER_LIMIT = 10_000;

interface Provider {
  extension: string;
  options: CustomEditorOptions;
}
/** By the editor's type. */
const providers = signal<ReadonlyMap<string, Provider>>(new Map());

const keyOf = (type: string, uri: monaco.Uri) => `custom:${type}:${uri.toString()}`;

/** Starts the extension that has an editor, and waits for it. */
async function providerOf(run: HostRun, type: string): Promise<Provider> {
  await run.host.extensions.activateByEvent(`onCustomEditor:${type}`);
  const known = providers.peek().get(type);
  if (known) return known;
  return new Promise((found, fail) => {
    const done = (end: () => void) => {
      clearTimeout(timer);
      stop();
      end();
    };
    const timer = setTimeout(() => done(() => fail(new Error(t("The extension did not set up its editor '{0}'.", type)))), PROVIDER_LIMIT);
    const stop = providers.subscribe((now) => {
      const provider = now.get(type);
      // The first call comes before `stop` is there.
      if (provider) queueMicrotask(() => done(() => found(provider)));
      else if (currentRun.peek() !== run) queueMicrotask(() => done(() => fail(new Error(t("The extension host ended.")))));
    });
  });
}

// ---- A document of an extension ----

const NOTHING_DONE: CustomDocumentState = { dirty: false, canUndo: false, canRedo: false };

class HostDocument implements OtherDocument {
  private static readonly all = new Map<string, HostDocument>();
  static get(key: string): HostDocument | undefined {
    return HostDocument.all.get(key);
  }
  /** The document for an editor, until that releases it. `backup`: it has the changes that are in there. */
  static hold(type: string, extension: string, resource: monaco.Uri, backup?: string): HostDocument {
    const key = keyOf(type, resource);
    const document = HostDocument.all.get(key) ?? new HostDocument(key, type, extension, resource, backup);
    document.editors++;
    return document;
  }

  readonly name;
  readonly path: string | undefined;
  readonly isUntitled: boolean;
  readonly dirty;
  private readonly state = signal(NOTHING_DONE);
  private readonly changed = new Emitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly care: Disposable;
  private editors = 0;
  /** The run of the host that has it open. */
  private opening: { run: HostRun; done: Promise<void> } | undefined;
  private backupId: string | undefined;

  private constructor(
    readonly key: string,
    private readonly type: string,
    private readonly extension: string,
    readonly resource: monaco.Uri,
    backup: string | undefined,
  ) {
    this.name = signal(basename(resource.path));
    this.path = resource.scheme === "file" ? resource.fsPath : undefined;
    this.isUntitled = resource.scheme === "untitled";
    this.dirty = computed(() => this.state.value.dirty);
    this.backupId = backup ?? otherDocuments.takeBackup(key)?.id;
    if (this.backupId !== undefined) this.state.value = { ...NOTHING_DONE, dirty: true };
    HostDocument.all.set(key, this);
    this.care = otherDocuments.add(this);
    // It is in a place that only the one before knew.
    if (backup !== undefined) this.changed.fire();
  }

  async open(run: HostRun): Promise<void> {
    if (this.opening?.run !== run) {
      const text = this.isUntitled ? textFiles.byUri(this.resource.toString())?.model.getValue() : undefined;
      const done = run.host.customEditors.open(this.type, this.resource, { backup: this.backupId, untitled: text === undefined ? undefined : new TextEncoder().encode(text) });
      const opening = { run, done };
      this.opening = opening;
      done.catch(() => {
        if (this.opening === opening) this.opening = undefined;
      });
    }
    return this.opening!.done;
  }
  /** Who has it, with the document open: also one that came from a backup and was not looked at yet. */
  private async host(): Promise<{ run: HostRun; provider: Provider }> {
    const run = currentRun.peek();
    if (!run) throw new Error(t("Extensions do not run now."));
    const provider = await providerOf(run, this.type);
    await this.open(run);
    return { run, provider };
  }

  update(state: CustomDocumentState): void {
    if (!state.dirty) this.backupId = undefined;
    this.state.value = state;
    this.changed.fire();
  }

  async save(): Promise<void> {
    const { run } = await this.host();
    await run.host.customEditors.save(this.type, this.resource);
  }
  async saveAs(target: string): Promise<void> {
    const { run, provider } = await this.host();
    if (provider.options.kind === "readonly" && this.path !== undefined) return copy(this.path, target, true);
    await run.host.customEditors.saveAs(this.type, this.resource, monaco.Uri.file(target));
  }
  async revert(): Promise<void> {
    const { run } = await this.host();
    await run.host.customEditors.revert(this.type, this.resource);
  }
  async step(way: "undo" | "redo"): Promise<void> {
    const { canUndo, canRedo } = this.state.peek();
    if (way === "undo" ? canUndo : canRedo) await this.opening?.run.host.customEditors[way](this.type, this.resource);
  }

  async backup(): Promise<DocumentBackup | undefined> {
    const { run } = await this.host();
    let id: string;
    try {
      id = this.backupId = await run.host.customEditors.backup(this.type, this.resource);
    } catch (error) {
      // The host ended meanwhile, and `orphan` says what that means.
      if (this.opening?.run !== run) return undefined;
      throw error;
    }
    const { type, extension, resource } = this;
    return { id, editor: { type: EDITOR_TYPE, data: { type, extension, resource: resource.toString(), text: false, state: undefined } satisfies SavedEditor } };
  }

  hasBackup(): void {
    this.opening?.run.host.customEditors.onBackedUp(this.type, this.resource);
  }

  /** The host ended, and with it all that was not in a backup. */
  private orphan(): void {
    this.opening = undefined;
    const behind = otherDocuments.lost(this);
    if (this.dirty.peek() && (behind || this.backupId === undefined)) notifications.warn(t("The last changes to {0} were lost, as the extension host ended.", this.name.peek()));
    this.state.value = { ...NOTHING_DONE, dirty: this.backupId !== undefined };
  }
  static orphanAll(): void {
    for (const document of HostDocument.all.values()) document.orphan();
  }

  /** An editor has it no more. `moved`: it is another document now, with what is in the backup. */
  release(moved = false): void {
    if (--this.editors > 0) return;
    HostDocument.all.delete(this.key);
    this.care.dispose();
    this.opening?.run.host.customEditors.onClosed(this.type, this.resource, moved);
  }
}

// ---- The editor ----

/** What a saved layout has of one. */
interface SavedEditor {
  type: string;
  extension: string;
  resource: string;
  /** It edits a text. */
  text: boolean;
  state: unknown;
}

const EDITOR_TYPE = "customEditor";
/** The extension says what its page may do when it fills it. */
const NO_OPTIONS: WebviewOptionsData = { scripts: false, forms: false, commands: false };

class CustomEditorInput extends PageInput {
  readonly id: string;
  readonly context: Readonly<Record<string, unknown>>;
  private readonly page = signal<Webview | undefined>(undefined);
  private readonly held = signal<{ document: Unsaved; release: (moved: boolean) => void } | undefined>(undefined);
  private readonly ownIcon = signal<ItemIcon | undefined>(undefined);
  private hasMoved = false;

  constructor(
    readonly viewType: string,
    extension: string,
    readonly resource: monaco.Uri,
    private readonly kept?: unknown,
  ) {
    super(newToken(), extension, undefined);
    this.id = keyOf(viewType, resource);
    this.context = { activeCustomEditorId: viewType };
    this.follow();
    // With changes, it is not only a preview.
    this.store.add({
      dispose: effect(() => {
        if (!this.document?.dirty.value) return;
        const place = untracked(() => placeOf(this));
        if (place) untracked(() => editors.pin(place.group, place.entry));
      }),
    });
  }

  get editorType(): string {
    return this.viewType;
  }
  get webview(): Webview | undefined {
    return this.page.value;
  }
  get document(): Unsaved | undefined {
    return this.held.value?.document;
  }
  get title(): string {
    return basename(this.resource.path);
  }
  get icon(): ItemIcon {
    return this.ownIcon.value ?? { path: this.resource.path };
  }
  /** Most extensions can have a file in one editor only. */
  get single(): boolean {
    return !providers.peek().get(this.viewType)?.options.multiple;
  }
  private get name(): string {
    return contributedEditor(this.viewType)?.name ?? this.viewType;
  }
  protected get failure(): string {
    return t("{0} cannot be shown in the editor “{1}” of the extension {2}.", this.title, this.name, nameOf(this.extension));
  }
  protected override instead(): ComponentChildren {
    return (
      <button type="button" class="button" onClick={() => void this.useOwnEditor()}>
        {t("Open with the Usual Editor")}
      </button>
    );
  }

  // ---- What it edits ----

  private hold(document: Unsaved, release: (moved: boolean) => void, history: Webview["history"]): void {
    const before = this.held.peek();
    this.held.value = { document, release };
    before?.release(false);
    const webview = this.page.peek();
    if (webview) webview.history = history;
  }
  holdText(file: TextFile): void {
    const { model } = file;
    const history = { undo: () => model.undo(), redo: () => model.redo() };
    const webview = this.page.peek();
    if (this.held.peek()?.document === file) return void (webview && (webview.history = history));
    textFiles.acquire(file);
    this.hold(file, () => textFiles.release(file), history);
  }
  holdDocument(backup?: string): HostDocument {
    const before = this.held.peek()?.document;
    const document = before instanceof HostDocument ? before : HostDocument.hold(this.viewType, this.extension, this.resource, backup);
    const history = { undo: () => document.step("undo"), redo: () => document.step("redo") };
    const webview = this.page.peek();
    if (document === before) {
      if (webview) webview.history = history;
    } else this.hold(document, (moved) => document.release(moved), history);
    return document;
  }

  // ---- Filling it ----

  protected async fill(run: HostRun): Promise<void> {
    const { viewType, resource, token } = this;
    const { options } = await providerOf(run, viewType);
    if (this.disposed || this.run !== run) return;
    if (!this.page.peek()) {
      const webview = makeWebview(token, this.extension, viewType, NO_OPTIONS, { retain: options.retain, find: options.find }, this.kept);
      this.page.value = webview;
      this.connect(webview);
    }
    if (options.kind === "text") {
      const file = await textFiles.openResource(resource, { forceText: true });
      if (this.disposed) return;
      this.holdText(file);
    } else {
      const document = this.holdDocument();
      await document.open(run);
      if (options.kind === "readonly") this.page.peek()!.history = undefined;
    }
    if (this.disposed || this.run !== run) return;
    const data: PanelData = { viewType, title: this.title, retain: options.retain, find: options.find };
    await run.host.customEditors.resolve(viewType, resource, token, data, NO_OPTIONS, untracked(() => this.where()));
  }

  /** Its file in the app's own editor, in its place. */
  async useOwnEditor(): Promise<void> {
    const place = placeOf(this);
    if (!place) return this.dispose();
    const { fsPath, scheme } = this.resource;
    if (scheme !== "file") return this.close();
    editors.replace(place.group, place.entry, await editors.inputFor(fsPath, { type: OWN_EDITOR }));
  }
  abandon(): void {
    // Only the extension can do something with the changes.
    if (this.held.peek()?.document instanceof HostDocument && this.document!.dirty.peek()) this.problem.value = t("The extension is not there any more. The file has changes that were not saved.");
    else void this.useOwnEditor();
  }

  // ---- For the editor area ----

  change({ icon }: Pick<PanelData, "title" | "icon">): void {
    // Its title is the file's name, whatever the extension says.
    this.ownIcon.value = icon && iconOf(icon);
  }
  copy(): CustomInput {
    return new CustomEditorInput(this.viewType, this.extension, this.resource, this.page.peek()?.state ?? this.kept);
  }
  async moved(to: monaco.Uri, saved: boolean): Promise<CustomInput> {
    const next = new CustomEditorInput(this.viewType, this.extension, to, this.page.peek()?.state ?? this.kept);
    const document = this.held.peek()?.document;
    if (document instanceof TextFile) {
      const file = textFiles.byUri(to.toString());
      if (file) next.holdText(file);
    } else if (document instanceof HostDocument && document.dirty.peek() && !saved) {
      // Another of its editors may have moved before.
      if (!HostDocument.get(next.id)) {
        next.holdDocument((await document.backup())?.id);
        this.hasMoved = true;
      } else next.holdDocument();
    }
    return next;
  }
  override dispose(): void {
    if (this.disposed) return;
    super.dispose();
    this.held.peek()?.release(this.hasMoved);
    this.held.value = undefined;
  }
  save(): { type: string; data: unknown } {
    const text = this.held.peek()?.document instanceof TextFile;
    return { type: EDITOR_TYPE, data: { type: this.viewType, extension: this.extension, resource: this.resource.toString(), text, state: this.page.peek()?.state ?? this.kept } satisfies SavedEditor };
  }
}

// ---- Which files it opens ----

setEditorChooser((uri, wanted) => {
  const found = wanted === undefined ? usualEditor(uri) : contributedEditor(wanted);
  if (wanted !== undefined && !found) throw new Error(t("There is no editor '{0}'.", wanted));
  if (wanted === undefined && found) tellOfRivals(uri, found);
  return found && (found.notebook ? new NotebookInput(found.type, found.extension, uri) : new CustomEditorInput(found.type, found.extension, uri));
});

registerEditorType(EDITOR_TYPE, async (saved) => {
  const { type, extension, resource, text, state } = saved as SavedEditor;
  const uri = monaco.Uri.parse(resource);
  const file = text ? textFiles.byUri(resource) : undefined;
  if (!isEnabled(extension)) return uri.scheme === "file" ? editors.inputFor(uri.fsPath, { type: OWN_EDITOR }) : undefined;
  const unsaved = !text && otherDocuments.hasBackup(keyOf(type, uri));
  // One whose file is gone is left out, as with text editors.
  if (uri.scheme === "file" && !file && !unsaved) await editors.check(uri.fsPath);
  const input = new CustomEditorInput(type, extension, uri, state);
  // What was not saved is known at once, so that nobody closes it by mistake.
  if (file) input.holdText(file);
  else if (unsaved) input.holdDocument();
  return input;
});

// ---- For the host ----

export function customEditorServices(run: HostRun): WindowCustomEditors {
  run.store.add({
    dispose: () => {
      providers.value = new Map();
      HostDocument.orphanAll();
    },
  });
  return {
    onProvider: (viewType, extension, options) => void (providers.value = new Map(providers.peek()).set(viewType, { extension, options })),
    onProviderGone: (viewType) => void (providers.value = new Map([...providers.peek()].filter(([type]) => type !== viewType))),
    onDocument: (viewType, uri, state) => HostDocument.get(keyOf(viewType, monacoUri(uri)))?.update(state),
  };
}
