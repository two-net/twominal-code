// One editor group: its tabs and the editor showing the active tab. The
// group owns one Monaco editor (and a diff editor when needed); switching
// tabs swaps the model and restores that tab's view state.

import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { canPlace, pathsOfDrop } from "../ui/systemDrop";
import { tabContentProps } from "../ui/tabStrip";
import { useDragEnd } from "../ui/useDragEnd";
import { untracked, useSignalEffect } from "@preact/signals";
import { FONT_FEATURES_SETTING } from "../../editor-core/fonts";
import { diffEditorOptions, editorMotionOptions, editorOptions, monaco } from "../../editor-core/monaco";
import { configuration } from "../config/configuration";
import { readFile } from "../../platform/ipc";
import { basename, extname } from "../../base/paths";
import { Welcome } from "../welcome/Welcome";
import { Tabs, EDITOR_DRAG_TYPE, RESOURCES_DRAG_TYPE, type EditorDragData } from "./Tabs";
import { autoSaveOn } from "./documents";
import { executeCommand } from "../commands";
import { diffView, editors, inputFile, inputName, type CustomInput, type EditorEntry, type EditorGroup } from "./editors";
import { vimActive } from "../vim/vimMode";
import { openDropped } from "./openDropped";
import { wordWrapOverrides } from "./wordWrap";
import type { Direction } from "./grid";

/** An editor lower than this is not on screen yet. */
const MEASURED_HEIGHT = 20;

type DropZone = "center" | Direction;

function dropZone(event: DragEvent, element: HTMLElement): DropZone {
  const rect = element.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  const edge = 0.25;
  const candidates: [DropZone, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["up", y],
    ["down", 1 - y],
  ];
  const [zone, distance] = candidates.sort((a, b) => a[1] - b[1])[0];
  return distance < edge ? zone : "center";
}

export function EditorGroupView({ group }: { group: EditorGroup }) {
  const host = useRef<HTMLDivElement>(null);
  const diffHost = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | undefined>(undefined);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | undefined>(undefined);
  const shown = useRef<EditorEntry | undefined>(undefined);
  const [zone, setZone] = useState<DropZone | undefined>();
  useDragEnd(useCallback(() => setZone(undefined), []));

  const saveViewState = () => {
    const entry = shown.current;
    if (!entry) return;
    if (entry.input.kind === "text" && editorRef.current?.getModel()) entry.viewState = editorRef.current.saveViewState();
    if (entry.input.kind === "diff" && diffRef.current) entry.viewState = diffRef.current.saveViewState();
  };

  const scopeFor = (entry: EditorEntry | undefined) => {
    const file = entry && inputFile(entry.input);
    return { resource: file?.path, language: file?.model.getLanguageId() };
  };

  const optionsFor = (entry: EditorEntry | undefined, from: typeof editorOptions = editorOptions): monaco.editor.IEditorOptions => {
    const file = entry && inputFile(entry.input);
    const options: monaco.editor.IEditorOptions = {
      ...from(scopeFor(entry)),
      readOnly: (entry?.input.kind === "diff" && !!entry.input.modifiedModel) || (file?.readonly.value ?? false),
    };
    const wrap = file && wordWrapOverrides.get(file.model);
    if (wrap) options.wordWrap = wrap;
    return options;
  };

  useEffect(() => {
    const editor = monaco.editor.create(host.current!, {
      model: null,
      automaticLayout: true,
      fixedOverflowWidgets: true,
      ...editorOptions(),
    });
    editorRef.current = editor;
    const disposables = [
      editor.onDidFocusEditorWidget(() => editors.setActiveGroup(group)),
      editor.onDidBlurEditorWidget(() => autoSaveOn("focusChange")),
      // Editing a preview makes it a normal tab, as in VS Code.
      editor.onDidChangeModelContent(() => {
        const entry = shown.current;
        if (entry?.preview && entry.input.kind === "text" && entry.input.file.dirty.value) editors.pin(group, entry);
      }),
      configuration.onDidChange((e) => {
        if (e.affects("editor") || e.affects("diffEditor") || e.affects("workbench") || e.affects(FONT_FEATURES_SETTING)) {
          editor.updateOptions(optionsFor(shown.current));
          diffRef.current?.updateOptions(optionsFor(shown.current, diffEditorOptions));
        }
      }),
    ];
    group.view = {
      focus: () => {
        const entry = group.active.value;
        if (entry?.input.kind === "text") editor.focus();
        else if (entry?.input.kind === "diff") diffRef.current?.getModifiedEditor().focus();
        else if (entry?.input.kind === "custom" && entry.input.focus) entry.input.focus();
        else if (entry?.input.kind === "custom") {
          // A custom editor focuses its own first control, once it has rendered.
          const focusOwn = () => {
            const target = body.current?.querySelector<HTMLElement>(".custom-editor [data-autofocus]");
            (target ?? body.current)?.focus();
            return !!target;
          };
          if (!focusOwn()) requestAnimationFrame(focusOwn);
        } else body.current?.focus();
      },
      hasFocus: () => !!body.current?.closest(".editor-group")?.contains(document.activeElement),
      codeEditor: () => {
        const kind = shown.current?.input.kind;
        if (kind === "text") return editor;
        if (kind === "diff") return diffRef.current?.getModifiedEditor();
        return customOf(shown.current)?.codeEditor?.();
      },
      codeEditors: () => {
        const kind = shown.current?.input.kind;
        if (kind === "text") return [editor];
        if (kind === "diff") return diffRef.current ? [diffRef.current.getOriginalEditor(), diffRef.current.getModifiedEditor()] : [];
        return customOf(shown.current)?.codeEditors?.() ?? [];
      },
      saveViewState,
      letGo: (input) => {
        if (diffRef.current?.getModel()?.original === input.original) diffRef.current.setModel(null);
      },
      applyPendingSelection: () => applyPendingSelection(shown.current, true),
    };
    group.viewVersion.value++;
    // Asked to take focus before it was on screen.
    requestAnimationFrame(() => editors.applyFocus(group));
    return () => {
      saveViewState();
      for (const d of disposables) d.dispose();
      editor.dispose();
      diffRef.current?.dispose();
      group.view = undefined;
      group.viewVersion.value++;
    };
  }, [group]);

  // Show the active tab.
  useSignalEffect(() => {
    const entry = group.active.value;
    // The read-only state is the only other thing the editor options follow.
    void (entry && inputFile(entry.input))?.readonly.value;
    // Monaco calls below run listeners that update other signals.
    untracked(() => show(entry));
  });

  // What the text is of, for those who cannot see the tab above it.
  useSignalEffect(() => {
    const input = group.active.value?.input;
    if (!input || (input.kind !== "text" && input.kind !== "diff")) return;
    const { value: all } = editors.groups;
    const name = all.length > 1 ? t("{0}, group {1}", inputName(input), all.indexOf(group) + 1) : inputName(input);
    untracked(() => {
      if (input.kind === "text") return editorRef.current?.updateOptions({ ariaLabel: name });
      const names: monaco.editor.IDiffEditorConstructionOptions = { originalAriaLabel: t("{0}, before", name), modifiedAriaLabel: t("{0}, after", name) };
      diffRef.current?.updateOptions(names);
    });
  });

  // The motion level, or the caret coming to rest, changes only these.
  useSignalEffect(() => {
    const options = editorMotionOptions(scopeFor(shown.current));
    untracked(() => {
      editorRef.current?.updateOptions(options);
      diffRef.current?.updateOptions(options);
    });
  });

  function applyPendingSelection(entry: EditorEntry | undefined, smooth = false) {
    const selection = entry?.pendingSelection;
    if (!entry || !selection || shown.current !== entry) return;
    let target: monaco.editor.ICodeEditor | undefined;
    if (entry.input.kind === "text") target = editorRef.current;
    // A preview's selection is in the file, which is on the left.
    else if (entry.input.kind === "diff") target = entry.input.modifiedModel ? diffRef.current?.getOriginalEditor() : diffRef.current?.getModifiedEditor();
    if (!target?.getModel()) return;
    entry.pendingSelection = undefined;
    // Text selected is Visual mode, where the next key would act on it. Vim goes to its start.
    if (vimActive.peek()) target.setPosition(monaco.Range.getStartPosition(selection));
    else target.setSelection(selection);
    const reveal = (type: monaco.editor.ScrollType) => target.revealRangeInCenterIfOutsideViewport(selection, type);
    if (target.getLayoutInfo().height >= MEASURED_HEIGHT) return reveal(smooth ? monaco.editor.ScrollType.Smooth : monaco.editor.ScrollType.Immediate);
    // The editor was hidden until now: what is in view is known once it has its size.
    requestAnimationFrame(() => {
      if (shown.current !== entry) return;
      target.layout();
      reveal(monaco.editor.ScrollType.Immediate);
    });
  }

  function show(entry: EditorEntry | undefined) {
    const editor = editorRef.current;
    if (!editor) return;
    if (shown.current === entry && entry?.input.kind === "text" && editor.getModel() === entry.input.file.model) {
      // Same tab, a signal it reads changed (read-only state): only options.
      editor.updateOptions(optionsFor(entry));
      return;
    }
    if (shown.current && shown.current !== entry) saveViewState();
    shown.current = entry;
    if (entry?.input.kind === "text") {
      const model = entry.input.file.model;
      if (model.isDisposed()) return;
      if (editor.getModel() !== model) editor.setModel(model);
      editor.updateOptions(optionsFor(entry));
      if (entry.viewState) editor.restoreViewState(entry.viewState as monaco.editor.ICodeEditorViewState);
      applyPendingSelection(entry);
      // The container may just have become visible.
      requestAnimationFrame(() => editor.layout());
    } else {
      editor.setModel(null);
    }
    if (entry?.input.kind === "diff") {
      if (!diffRef.current) {
        diffRef.current = monaco.editor.createDiffEditor(diffHost.current!, {
          automaticLayout: true,
          fixedOverflowWidgets: true,
          ...optionsFor(entry, diffEditorOptions),
        });
        diffRef.current.getModifiedEditor().onDidFocusEditorWidget(() => editors.setActiveGroup(group));
      }
      diffRef.current.setModel({ original: entry.input.original, modified: entry.input.modifiedModel ?? entry.input.modified.model });
      diffRef.current.updateOptions(optionsFor(entry, diffEditorOptions));
      if (entry.viewState) diffRef.current.restoreViewState(entry.viewState as monaco.editor.IDiffEditorViewState);
      applyPendingSelection(entry);
      requestAnimationFrame(() => diffRef.current?.layout());
    } else if (diffRef.current) {
      diffRef.current.setModel(null);
    }
    // What codeEditor() returns follows the tab shown. The active-editor
    // tracking may have looked before this ran (a file opened from the
    // Welcome page or a Settings tab): have it look again.
    group.viewVersion.value++;
  }

  // A custom editor can have texts in it, which come and go.
  useSignalEffect(() => {
    const input = customOf(group.active.value);
    void [input?.codeEditor?.(), input?.codeEditors?.()];
    untracked(() => group.viewVersion.value++);
  });

  const entry = group.active.value;
  const kind = entry?.input.kind;
  const ownDiff = entry?.input.kind === "diff" ? diffView.value(entry.input) : undefined;
  const isActive = editors.activeGroup.value === group;
  const onlyGroup = editors.groups.value.length === 1;

  const onDragOver = (e: DragEvent) => {
    const types = e.dataTransfer?.types ?? [];
    const placed = canPlace(e.dataTransfer);
    if (!types.includes(EDITOR_DRAG_TYPE) && !types.includes(RESOURCES_DRAG_TYPE) && !placed) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey || placed ? "copy" : "move";
    setZone(dropZone(e, body.current!));
  };

  const onDrop = async (e: DragEvent) => {
    const where = zone ?? "center";
    setZone(undefined);
    const editorData = e.dataTransfer?.getData(EDITOR_DRAG_TYPE);
    const resources = e.dataTransfer?.getData(RESOURCES_DRAG_TYPE);
    if (!editorData && !resources && canPlace(e.dataTransfer)) {
      e.preventDefault();
      const paths = await pathsOfDrop(e.dataTransfer);
      if (paths.length) await openDropped(paths, where === "center" ? group : editors.splitGroup(group, where, false));
      return;
    }
    if (!editorData && !resources) return;
    e.preventDefault();
    const target = where === "center" ? group : editors.splitGroup(group, where, false);
    if (editorData) {
      const data = JSON.parse(editorData) as EditorDragData;
      const from = editors.groups.value.find((g) => g.id === data.groupId);
      const dragged = from?.find(data.inputId);
      if (from && dragged) editors.moveEditor(from, dragged, target, { copy: e.altKey && where === "center" });
    } else if (resources) {
      for (const path of JSON.parse(resources) as string[]) {
        await editors.openFile(path, { group: target, preview: false });
      }
    }
  };

  return (
    <section
      class={`editor-group${isActive ? " active" : ""}`}
      data-group={group.id}
      onMouseDown={() => editors.setActiveGroup(group)}
      onFocusIn={() => editors.setActiveGroup(group)}
      aria-label={onlyGroup ? t("Editor group") : t("Editor group {0}", editors.groups.value.indexOf(group) + 1)}
    >
      {entry && <Tabs group={group} />}
      <div
        class="editor-group-body"
        ref={body}
        tabIndex={-1}
        {...(entry ? tabContentProps(`editors-${group.id}`, entry.input.id) : {})}
        onDragOver={onDragOver}
        onDragLeave={(e) => {
          if (!body.current?.contains(e.relatedTarget as Node)) setZone(undefined);
        }}
        onDrop={onDrop}
      >
        <div ref={host} class="editor-host" style={{ display: kind === "text" ? undefined : "none" }} />
        <div ref={diffHost} class="editor-host" style={{ display: kind === "diff" && !ownDiff ? undefined : "none" }} />
        {ownDiff && (
          <div key={entry!.input.id} class="custom-editor">
            {ownDiff}
          </div>
        )}
        {kind === "image" && <ImageView path={(entry!.input as { path: string }).path} />}
        {kind === "binary" && <BinaryView group={group} entry={entry!} />}
        {customOf(entry) && !customOf(entry)!.keepMounted && (
          <div key={entry!.input.id} class="custom-editor">
            {customOf(entry)!.render()}
          </div>
        )}
        <KeptEditors group={group} />
        {!entry && (onlyGroup ? <Welcome /> : <div class="editor-group-empty" />)}
        {zone && <div class={`editor-drop-overlay drop-${zone}`} />}
      </div>
    </section>
  );
}

const customOf = (entry: EditorEntry | undefined): CustomInput | undefined => (entry?.input.kind === "custom" ? entry.input : undefined);

/**
 * Editors that stay on the page while another tab is shown. They keep the
 * order in which they came, as one that is moved on the page would load its
 * frames again. Out of sight they keep their size, so nothing is laid out
 * anew when they come back.
 */
function KeptEditors({ group }: { group: EditorGroup }) {
  const order = useRef<CustomInput[]>([]);
  const now = group.editors.value.flatMap((entry) => (customOf(entry)?.keepMounted ? [customOf(entry)!] : []));
  const active = customOf(group.active.value);
  // One that was never shown has nothing to keep yet.
  order.current = [...order.current.filter((input) => now.includes(input)), ...(active?.keepMounted && !order.current.includes(active) ? [active] : [])];
  return (
    <>
      {order.current.map((input) => (
        <div key={keyOf(input)} class={`custom-editor kept${input === active ? "" : " out-of-sight"}`} inert={input !== active}>
          {input.render()}
        </div>
      ))}
    </>
  );
}
const keys = new WeakMap<CustomInput, number>();
let lastKey = 0;
/** The same editor can be opened anew with the same id. */
function keyOf(input: CustomInput): number {
  let key = keys.get(input);
  if (key === undefined) keys.set(input, (key = ++lastKey));
  return key;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

function ImageView({ path }: { path: string }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [actual, setActual] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number; bytes: number }>();
  useEffect(() => {
    let objectUrl: string | undefined;
    let cancelled = false;
    readFile(path).then(
      (bytes) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[extname(path).toLowerCase()] ?? "application/octet-stream" }));
        setUrl(objectUrl);
        setSize((s) => ({ w: s?.w ?? 0, h: s?.h ?? 0, bytes: bytes.length }));
      },
      (err) => setError(String(err?.message ?? err)),
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);
  if (error) return <div class="editor-placeholder">{error}</div>;
  return (
    <div
      class={`image-view${actual ? " actual" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={`${basename(path)}: ${actual ? t("Fit to window") : t("Show actual size")}`}
      onClick={() => setActual(!actual)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        setActual(!actual);
      }}
      title={actual ? t("Fit to window") : t("Show actual size")}
    >
      {url && (
        <img
          src={url}
          alt={basename(path)}
          onLoad={(e) => {
            const img = e.currentTarget as HTMLImageElement;
            setSize((s) => ({ w: img.naturalWidth, h: img.naturalHeight, bytes: s?.bytes ?? 0 }));
          }}
        />
      )}
      {size && size.w > 0 && (
        <div class="image-info">
          {size.w}×{size.h} · {formatBytes(size.bytes)}
        </div>
      )}
    </div>
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return t("{0} KB", (bytes / 1024).toFixed(1));
  return t("{0} MB", (bytes / 1024 / 1024).toFixed(1));
}

function BinaryView({ group, entry }: { group: EditorGroup; entry: EditorEntry }) {
  return (
    <div class="editor-placeholder">
      <p>{t("The file is not displayed in the text editor because it is either binary or uses an unsupported text encoding.")}</p>
      <button
        class="link-button"
        onClick={() => void executeCommand("twominal.editor.openBinaryAsText", { groupId: editors.groups.peek().indexOf(group), editorIndex: group.indexOf(entry) })}
      >
        {t("Open Anyway")}
      </button>
    </div>
  );
}
