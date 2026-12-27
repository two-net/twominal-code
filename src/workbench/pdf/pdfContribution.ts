// PDFs in the workbench (SRS WB-17): which files open in the viewer, and its
// commands and keys. PDF.js itself is loaded with the first PDF.

import { effect, untracked } from "@preact/signals";
import { RedoCommand, SelectAllCommand, UndoCommand } from "monaco-editor/editor/browser/editorExtensions";
import { CopyAction } from "monaco-editor/editor/contrib/clipboard/browser/clipboard";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { registerCommand } from "../commands";
import { createContextKey, isEditable } from "../context";
import { registerOwnEditor } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { quickInput } from "../quickinput/quickinput";
import { pdfFiles } from "./pdfFile";
import { ACTIVE_EDITOR, activePdf, PdfInput, startPdfInputs, type PdfPane } from "./pdfInput";
import type { PdfPages } from "./pdfPages";

const ACTIVE = `activeEditor == '${ACTIVE_EDITOR}'`;
const FOUND = `${ACTIVE} && pdfFindVisible`;
/** Above the workbench's own keys, such as those that zoom the window. */
const WEIGHT = 210;

export function startPdf(): void {
  registerOwnEditor({ name: t("PDF Viewer"), extensions: [".pdf"], create: (path) => new PdfInput(monaco.Uri.file(path)) });
  startPdfInputs();
  registerCommands();
  followFocus();
  window.addEventListener("focus", () => pdfFiles.look());
}

function registerCommands(): void {
  const add = (id: string, title: string, run: (input: PdfInput) => unknown, precondition = ACTIVE) =>
    registerCommand({
      id: `twominal.pdf.${id}`,
      title,
      category: t("PDF"),
      precondition,
      run: () => {
        const input = untracked(activePdf);
        return input && run(input);
      },
    });
  const onPages = (run: (pages: PdfPages) => unknown) => (input: PdfInput) => {
    const pages = input.pages.peek();
    return pages && run(pages);
  };

  add("previousPage", t("Previous Page"), onPages((pages) => pages.goToPage(pages.page.peek() - 1)));
  add("nextPage", t("Next Page"), onPages((pages) => pages.goToPage(pages.page.peek() + 1)));
  add("goToPage", t("Go to Page..."), onPages(async (pages) => {
    const wrong = (text: string) => {
      const page = Number(text);
      return Number.isInteger(page) && page >= 1 && page <= pages.count ? undefined : t("Type a number from 1 to {0}.", pages.count);
    };
    const text = await quickInput.input({ title: t("Go to Page"), value: String(pages.page.peek()), prompt: t("The PDF has {0} pages.", pages.count), validate: wrong });
    if (text === undefined) return;
    pages.goToPage(Number(text));
    pages.focus();
  }));
  add("zoomIn", t("Zoom In"), onPages((pages) => pages.zoomBy(1)));
  add("zoomOut", t("Zoom Out"), onPages((pages) => pages.zoomBy(-1)));
  add("actualSize", t("Actual Size"), onPages((pages) => pages.setZoom(1)));
  add("fitWidth", t("Fit Page Width"), onPages((pages) => pages.setZoom("page-width")));
  add("fitPage", t("Fit Whole Page"), onPages((pages) => pages.setZoom("page-fit")));

  const pane = (input: PdfInput, change: Partial<PdfPane>) => (input.pane.value = { ...input.pane.peek(), ...change });
  add("togglePane", t("Show or Hide Outline and Pages"), (input) => {
    const { shown } = input.pane.peek();
    pane(input, { shown: !shown });
    // What had the focus may have gone.
    if (shown) input.focus();
  });
  const showPart = (part: PdfPane["part"]) => (input: PdfInput) => {
    pane(input, { shown: true, part });
    requestAnimationFrame(() => input.element?.querySelector<HTMLElement>(".pdf-pane-content [tabindex='0']")?.focus());
  };
  add("showOutline", t("Show Outline"), showPart("outline"));
  add("showPages", t("Show Pages"), showPart("pages"));

  add("find", t("Find in PDF"), (input) => input.showFind());
  add("findNext", t("Find Next in PDF"), (input) => input.findNext(1), FOUND);
  add("findPrevious", t("Find Previous in PDF"), (input) => input.findNext(-1), FOUND);
  add("hideFind", t("Hide Find in PDF"), (input) => input.hideFind(), FOUND);
  for (const [option, title] of [["matchCase", t("Match Case")], ["wholeWord", t("Match Whole Word")]] as const) {
    add(`find.${option}`, t("Toggle {0} in PDF Find", title), (input) => input.setQuery({ [option]: !input.find.peek().query[option] }), FOUND);
  }
  // The app's menu has the one of texts, which does nothing without one.
  const ofTexts = CommandsRegistry.getCommand("actions.find");
  CommandsRegistry.registerCommand("actions.find", (accessor, ...args) => {
    const input = untracked(activePdf);
    return input ? input.showFind() : ofTexts?.handler(accessor, ...args);
  });
  add("openAsText", t("Open PDF as Text"), (input) => input.openAsText());

  registerDefaultKeybindings([
    { command: "twominal.pdf.zoomIn", key: { mac: "cmd+=", win: "ctrl+=", linux: "ctrl+=" }, when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.zoomIn", key: { mac: "cmd+shift+=", win: "ctrl+shift+=", linux: "ctrl+shift+=" }, when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.zoomOut", key: { mac: "cmd+-", win: "ctrl+-", linux: "ctrl+-" }, when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.actualSize", key: { mac: "cmd+0", win: "ctrl+0", linux: "ctrl+0" }, when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.goToPage", key: "ctrl+g", when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.previousPage", key: "alt+pageup", when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.nextPage", key: "alt+pagedown", when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.find", key: { mac: "cmd+f", win: "ctrl+f", linux: "ctrl+f" }, when: "pdfFocus", weight: WEIGHT },
    { command: "twominal.pdf.findNext", key: { mac: "cmd+g", win: "f3", linux: "f3" }, when: "pdfFocus && pdfFindVisible", weight: WEIGHT },
    { command: "twominal.pdf.findPrevious", key: { mac: "cmd+shift+g", win: "shift+f3", linux: "shift+f3" }, when: "pdfFocus && pdfFindVisible", weight: WEIGHT },
    { command: "twominal.pdf.hideFind", key: "escape", when: "pdfFocus && pdfFindVisible", weight: WEIGHT },
  ]);

  // The commands that Monaco has for texts are about the PDF when that has the keyboard.
  const inPages = (run: (input: PdfInput) => void, alsoInFields: boolean) => () => {
    const input = untracked(activePdf);
    const active = document.activeElement;
    if (!input?.pages.peek()?.element.contains(active) || (!alsoInFields && isEditable(active))) return false;
    run(input);
    return true;
  };
  UndoCommand.addImplementation(110_000, "pdf", inPages((input) => input.undo(), true));
  RedoCommand.addImplementation(110_000, "pdf", inPages((input) => input.undo(true), true));
  SelectAllCommand.addImplementation(110_000, "pdf", inPages((input) => input.pages.peek()!.selectAll(), false));
  CopyAction?.addImplementation(110_000, "pdf", inPages((input) => input.pages.peek()!.copy(), false));
}

/** The context keys about the PDF that is active. */
function followFocus(): void {
  const focus = createContextKey("pdfFocus", false);
  const finding = createContextKey("pdfFindVisible", false);
  const update = () => focus.set(!!untracked(activePdf)?.element?.contains(document.activeElement));
  window.addEventListener("focusin", update, true);
  // The next element is not active yet.
  window.addEventListener("focusout", () => queueMicrotask(update), true);
  effect(() => {
    finding.set(!!activePdf()?.find.value.shown);
    update();
  });
}
