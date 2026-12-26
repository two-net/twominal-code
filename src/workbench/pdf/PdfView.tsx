// What a PDF's tab shows (SRS WB-17): a toolbar, what there is to know about
// the file, and its pages with a pane next to them.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { product } from "../product";
import { executeCommand } from "../commands";
import { isEditable } from "../context";
import { Sash } from "../layout/Sash";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { scrollSideways } from "../ui/tabStrip";
import "./pdf.css";
import type { PdfFile } from "./pdfFile";
import { PdfFindBar } from "./PdfFindBar";
import type { PdfInput } from "./pdfInput";
import { PdfPane } from "./PdfPane";

export function PdfView({ input }: { input: PdfInput }) {
  useLayoutEffect(() => void input.open(), [input]);
  const file = input.file.value;
  const problem = input.problem.value;
  const asking = input.asking.value;
  useLayoutEffect(() => input.drawn(), [problem, asking]);
  return (
    <div class="pdf-view" ref={(element) => void (input.element = element)}>
      {problem !== undefined ? <Problem input={input} text={problem} /> : asking ? <Password key={String(asking.again)} name={input.title} {...asking} /> : file ? <Pdf input={input} file={file} /> : (
        <div class="pdf-message" role="status">
          <span><Codicon name="loading~spin" /> {t("Opening the PDF...")}</span>
        </div>
      )}
    </div>
  );
}

function Problem({ input, text }: { input: PdfInput; text: string }) {
  return (
    <div class="pdf-message" role="alert">
      <p>{t("The PDF cannot be shown: {0}", text)}</p>
      <div class="pdf-message-actions">
        <button type="button" class="button" data-autofocus onClick={() => void input.open()}>{t("Try Again")}</button>
        <button type="button" class="button secondary" onClick={() => void executeCommand("twominal.pdf.openAsText")}>{t("Open as Text")}</button>
      </div>
    </div>
  );
}

function Password({ name, again, answer }: { name: string; again: boolean; answer(password: string): void }) {
  const [text, setText] = useState("");
  return (
    <form
      class="pdf-message"
      onSubmit={(e) => {
        e.preventDefault();
        answer(text);
      }}
    >
      <p>{t("{0} opens with a password.", name)}</p>
      <div class="pdf-message-actions">
        <input type="password" class="pdf-password" autocomplete="off" data-autofocus aria-label={t("Password")} aria-invalid={again} value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <button type="submit" class="button">{t("Open")}</button>
      </div>
      {again && <p class="pdf-wrong" role="alert">{t("The password is wrong.")}</p>}
    </form>
  );
}

function Pdf({ input, file }: { input: PdfInput; file: PdfFile }) {
  const area = useRef<HTMLDivElement>(null);
  const width = useRef(0);
  useLayoutEffect(() => input.show(area.current!), [input, file]);
  const pages = input.pages.value;
  const pane = input.pane.value;
  const setWidth = (to: number) => (input.pane.value = { ...input.pane.peek(), width: Math.max(140, Math.min(480, to)) });
  return (
    <>
      <Toolbar input={input} />
      <Notes input={input} file={file} />
      <div class="pdf-body">
        {pane.shown && pages && (
          <>
            <div class="pdf-pane" style={{ width: `${pane.width}px` }}>
              <PdfPane input={input} pages={pages} />
            </div>
            <Sash orientation="vertical" onDragStart={() => (width.current = input.pane.peek().width)} onDrag={(by) => setWidth(width.current + by)} onReset={() => setWidth(200)} />
          </>
        )}
        <div
          ref={area}
          class="pdf-area"
          onContextMenu={(e) => {
            // A field has its own.
            if (isEditable(e.target as HTMLElement)) return;
            e.preventDefault();
            const nothing = !input.selection();
            void showContextMenu([
              { label: t("Copy"), command: "editor.action.clipboardCopyAction", enabled: !nothing },
              { label: t("Select All"), command: "editor.action.selectAll" },
              "-",
              { label: nothing ? t("Add File to Thread") : t("Add Selection to Thread"), command: "twominal.agents.addSelection" },
              "-",
              { label: t("Find"), command: "twominal.pdf.find" },
              { label: t("Go to Page..."), command: "twominal.pdf.goToPage" },
            ]);
          }}
        />
        {input.find.value.shown && <PdfFindBar input={input} />}
      </div>
    </>
  );
}

function Toolbar({ input }: { input: PdfInput }) {
  const pages = input.pages.value;
  const pane = input.pane.value;
  const page = pages?.page.value ?? 1;
  const count = pages?.count ?? 1;
  const zoom = pages?.zoom.value;
  const button = (icon: string, title: string, command: string, { off = false, on }: { off?: boolean; on?: boolean } = {}) => (
    <button type="button" class={`action-button${on ? " checked" : ""}`} title={title} aria-label={title} aria-pressed={on} disabled={!pages || off} onClick={() => void executeCommand(command)}>
      <Codicon name={icon} />
    </button>
  );
  return (
    <div class="pdf-toolbar" role="toolbar" aria-label={t("PDF")} onWheel={scrollSideways}>
      {button("layout-sidebar-left", t("Outline and Pages"), "twominal.pdf.togglePane", { on: pane.shown })}
      <span class="pdf-toolbar-line" />
      {button("arrow-up", t("Previous Page"), "twominal.pdf.previousPage", { off: page <= 1 })}
      {button("arrow-down", t("Next Page"), "twominal.pdf.nextPage", { off: page >= count })}
      <PageNumber key={page} page={page} go={(to) => (input.showPage(to), input.focus())} />
      <span class="pdf-count">{t("of {0}", count)}</span>
      <span class="pdf-toolbar-line" />
      {button("zoom-out", t("Zoom Out"), "twominal.pdf.zoomOut")}
      {button("zoom-in", t("Zoom In"), "twominal.pdf.zoomIn")}
      <span class="pdf-count">{t("{0}%", Math.round((pages?.scale.value ?? 1) * 100))}</span>
      {button("arrow-both", t("Fit Page Width"), "twominal.pdf.fitWidth", { on: zoom === "page-width" })}
      {button("screen-full", t("Fit Whole Page"), "twominal.pdf.fitPage", { on: zoom === "page-fit" })}
      <span class="pdf-toolbar-space" />
      {button("search", t("Find"), "twominal.pdf.find")}
    </div>
  );
}

function PageNumber({ page, go }: { page: number; go(page: number): void }) {
  const [text, setText] = useState(String(page));
  return (
    <input
      type="text"
      inputMode="numeric"
      class="pdf-page-number"
      aria-label={t("Page")}
      value={text}
      onFocus={(e) => e.currentTarget.select()}
      onInput={(e) => setText(e.currentTarget.value)}
      onBlur={() => setText(String(page))}
      onKeyDown={(e) => {
        const wanted = Number.parseInt(text, 10);
        if (e.key === "Enter" && wanted > 0) go(wanted);
      }}
    />
  );
}

/** What the user should know before filling in the form. */
function Notes({ input, file }: { input: PdfInput; file: PdfFile }) {
  const { has, mayFill, readonly, canFill } = file.reading.value;
  const notes: [id: string, text: string][] = [];
  if (file.orphaned.value) notes.push(["gone", t("The file was deleted.")]);
  if (canFill && has.signature) notes.push(["signature", t("This PDF is signed. If you save what you fill in, the signature may not be valid any more.")]);
  if (canFill && has.calculations) notes.push(["calculations", t("This form wants to calculate some of its fields. {0} does not run the programs in a PDF, so check those fields yourself.", product.name)]);
  if (has.form && !mayFill) notes.push(["not-allowed", t("The author of this PDF does not allow you to fill in the form.")]);
  else if (has.form && readonly) notes.push(["read-only", t("The form cannot be filled in, as the file is read-only.")]);
  const read = input.read.value;
  return (
    <>
      {notes.filter(([id]) => !read.has(id)).map(([id, text]) => (
        <div key={id} class="pdf-note" role="status">
          <Codicon name="info" />
          <span>{text}</span>
          <button type="button" class="action-button" title={t("Close")} aria-label={t("Close")} onClick={() => (input.read.value = new Set([...read, id]))}>
            <Codicon name="close" />
          </button>
        </div>
      ))}
    </>
  );
}
