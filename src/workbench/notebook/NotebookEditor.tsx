// The editor of a notebook (SRS EXT-15): a toolbar, and the cells one below
// the other. Behind the cells is the page with their outputs, as high as
// all of them, so that both scroll as one.

import { effect, untracked } from "@preact/signals";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { CODE, MARKUP } from "../../extension-host/protocol/notebooks";
import { announce } from "../accessibility/announce";
import { executeCommand } from "../commands";
import { MenuActions } from "../ui/MenuActions";
import { Codicon } from "../ui/labels";
import { scrollSideways } from "../ui/tabStrip";
import { CellLayout } from "./cellLayout";
import { Between, CellView, newCell, spokenCell } from "./CellView";
import { kernelsFor, likelyKernel, lookingForKernels, pickKernel } from "./kernels";
import type { NotebookInput } from "./notebookInput";
import type { Cell } from "./notebookModel";
import type { NotebookView } from "./notebookView";
import { NotebookFindBar } from "./NotebookFindBar";
import { OutputPage } from "./outputPage";

/** Cells this far from what is in view have their editors already. */
const AHEAD = 800;

export function NotebookEditor({ input }: { input: NotebookInput }) {
  useLayoutEffect(() => void input.open(), [input]);
  const view = input.view.value;
  const problem = input.problem.value;
  if (view) return <NotebookBody key={view.id} view={view} />;
  if (problem === undefined) return <div class="notebook-message" role="status"><Codicon name="loading~spin" /> {t("Opening the notebook...")}</div>;
  return (
    <div class="notebook-message" role="alert">
      <p>{t("The notebook cannot be shown: {0}", problem)}</p>
      <div class="notebook-message-actions">
        <button type="button" class="button" data-autofocus onClick={() => void input.open()}>{t("Try Again")}</button>
        {input.resource.scheme === "file" && <button type="button" class="button secondary" onClick={() => void input.useOwnEditor()}>{t("Open as Text")}</button>}
      </div>
    </div>
  );
}

function Toolbar({ view }: { view: NotebookView }) {
  const { notebook } = view;
  const running = notebook.cells.value.some((cell) => cell.run.value);
  const outputs = notebook.cells.value.some((cell) => cell.outputs.value.length > 0);
  const kernel = likelyKernel(notebook);
  const looking = lookingForKernels.value.has(notebook);
  const at = () => {
    const cells = notebook.cells.peek();
    const focused = view.focused.peek();
    return focused ? cells.indexOf(focused) + 1 : cells.length;
  };
  return (
    <div class="notebook-toolbar" role="toolbar" aria-label={t("Notebook")} onWheel={scrollSideways}>
      <button type="button" class="action-button labelled" title={t("Add a code cell below the one that is selected")} onClick={() => newCell(view, CODE, at())}><Codicon name="add" /> {t("Code")}</button>
      <button type="button" class="action-button labelled" title={t("Add a Markdown cell below the one that is selected")} onClick={() => newCell(view, MARKUP, at())}><Codicon name="add" /> {t("Markdown")}</button>
      <span class="notebook-toolbar-line" />
      {running ? (
        <button type="button" class="action-button labelled" onClick={() => void executeCommand("notebook.cancelExecution")}><Codicon name="debug-stop" /> {t("Interrupt")}</button>
      ) : (
        <button type="button" class="action-button labelled" onClick={() => void executeCommand("notebook.execute")}><Codicon name="run-all" /> {t("Run All")}</button>
      )}
      <button type="button" class="action-button labelled" disabled={!outputs} onClick={() => void executeCommand("notebook.clearAllCellsOutputs")}><Codicon name="clear-all" /> {t("Clear All Outputs")}</button>
      <MenuActions menu="notebook/toolbar" args={[{ notebookEditor: { notebookUri: notebook.resource } }]} />
      <span class="notebook-toolbar-space" />
      <button type="button" class="action-button labelled" title={t("Select Notebook Kernel")} onClick={() => void pickKernel(notebook)}>
        {looking ? <Codicon name="loading~spin" /> : <Codicon name="server-environment" />} {kernel ? kernel.data.label : looking ? t("Looking for Kernels") : kernelsFor(notebook).length ? t("Select Kernel") : t("No Kernel")}
      </button>
    </div>
  );
}

function NotebookBody({ view }: { view: NotebookView }) {
  const { notebook } = view;
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const behind = useRef<HTMLDivElement>(null);
  const page = useMemo(() => new OutputPage(view), [view]);
  const layout = useMemo(() => {
    const visible = () => {
      const next = layout.visible(notebook.cells.peek().map(({ handle }) => handle));
      const now = view.visible.peek();
      if (next[0] !== now[0] || next[1] !== now[1]) view.visible.value = next;
    };
    const layout: CellLayout = new CellLayout((tops) => page.place(tops), visible);
    return layout;
  }, [view]);

  // ---- Which cells have editors ----

  const [near, setNear] = useState<ReadonlySet<Cell>>(new Set());
  const watched = useRef(new Map<Element, Cell>());
  const observer = useRef<IntersectionObserver | undefined>(undefined);
  const watch = useCallback((element: HTMLElement | null, cell: Cell) => {
    for (const [known, other] of watched.current) {
      if (other !== cell || known === element) continue;
      observer.current?.unobserve(known);
      watched.current.delete(known);
    }
    if (!element) return;
    watched.current.set(element, cell);
    observer.current?.observe(element);
  }, []);

  useLayoutEffect(() => {
    observer.current = new IntersectionObserver(
      (entries) =>
        setNear((before) => {
          const next = new Set([...before].filter((cell) => notebook.cells.peek().includes(cell)));
          for (const { target, isIntersecting } of entries) {
            const cell = watched.current.get(target);
            if (cell && isIntersecting) next.add(cell);
            else if (cell) next.delete(cell);
          }
          return next;
        }),
      { root: scroller.current, rootMargin: `${AHEAD}px 0px` },
    );
    for (const element of watched.current.keys()) observer.current.observe(element);
    return () => observer.current?.disconnect();
  }, [view]);

  // ---- The page, the focus ----

  useLayoutEffect(() => {
    const detach = layout.attach(scroller.current!, content.current!);
    const shown = page.show(behind.current!);
    page.nearest = (cell) => layout.distance(cell.handle);
    const listeners = [page.onSizes((sizes) => layout.resizePlaces(sizes)), page.onReveal(({ zone, top }) => layout.revealIn(zone, top))];
    const stops = followFocus(view, root.current!, scroller.current!);
    view.attach({ reveal: (cell, how) => requestAnimationFrame(() => layout.reveal(cell.handle, how)), focus: stops.focus, output: page });
    return () => {
      view.attach(undefined);
      stops.dispose();
      for (const one of listeners) one.dispose();
      shown.dispose();
      detach();
      page.dispose();
    };
  }, [view]);

  const cells = notebook.cells.value;
  // What moved has another place now.
  useLayoutEffect(() => layout.changed());

  const onDragOver = (e: DragEvent) => {
    if (!view.isDragging) return;
    e.preventDefault();
    e.stopPropagation();
    const elements = [...content.current!.querySelectorAll<HTMLElement>(".notebook-cell")];
    const next = elements.findIndex((element) => {
      const { top, height } = element.getBoundingClientRect();
      return e.clientY < top + height / 2;
    });
    view.dropAt.value = next < 0 ? elements.length : next;
  };

  return (
    <div class="notebook-editor" ref={root}>
      <Toolbar view={view} />
      {view.find.open.value && <NotebookFindBar find={view.find} />}
      <div class="notebook-scroll" ref={scroller} role="region" tabIndex={0} aria-label={t("Cells")} onDragOver={onDragOver} onDrop={(e) => {
        if (!view.isDragging) return;
        e.preventDefault();
        e.stopPropagation();
        view.drop();
      }}>
        <div class="notebook-content" ref={content}>
          <div class="notebook-page" ref={behind} />
          <div class="notebook-cells" role="list">
            <Between view={view} at={0} />
            {cells.map((cell, i) => [
              <CellView key={cell.handle} view={view} cell={cell} page={page} layout={layout} near={near.has(cell)} watch={watch} />,
              <Between key={`after${cell.handle}`} view={view} at={i + 1} />,
            ])}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Has the keyboard where the view says it is: on the cells, or in the text of one. */
function followFocus(view: NotebookView, root: HTMLElement, scroller: HTMLElement): { focus(): void; dispose(): void } {
  let wanted = false;
  const tryFocus = () => {
    if (!wanted) return;
    const focused = view.focused.peek();
    if (view.mode.peek() !== "edit" || !focused) {
      wanted = false;
      return scroller.focus({ preventScroll: true });
    }
    const editor = view.editorOf(focused);
    // It comes with the next drawing.
    if (!editor) return;
    wanted = false;
    if (!editor.hasWidgetFocus()) editor.focus();
  };
  const focus = () => {
    wanted = true;
    tryFocus();
  };
  const stops = [
    effect(() => {
      void view.editors.value;
      untracked(tryFocus);
    }),
    effect(() => {
      const mode = view.mode.value;
      const focused = view.focused.value;
      const active = document.activeElement;
      if (!active || !root.contains(active)) return;
      // Whoever clicked on an output goes on there, as with a field in it. The one for what to find keeps it, too.
      if ((mode === "command" && active instanceof HTMLIFrameElement) || active.closest(".notebook-find")) return;
      untracked(focus);
      // The focus stays on all cells together, so nothing tells which of them it is.
      if (mode === "command" && focused) announce(untracked(() => spokenCell(view, focused)), { about: "cell" });
    }),
  ];
  return { focus, dispose: () => stops.forEach((stop) => stop()) };
}
