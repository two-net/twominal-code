// PDF.js, which reads and draws PDFs. Only this module and pdfPages.ts import
// it, and they are loaded with the first PDF that is opened. What a PDF wants
// to run or to load is left out: there is no place for its scripts, and it may
// not name an address to load from.

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import PdfPainter from "pdfjs-dist/legacy/build/pdf.renderer.mjs?worker";
import PdfWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs?worker";
import { t } from "../../base/l10n";
import { PdfData } from "./pdfData";

export { pdfjs };
export type PdfDocument = pdfjs.PDFDocumentProxy;
export type PdfPage = pdfjs.PDFPageProxy;

/** Whether a PDF's author lets others fill in its form. Null: everything is allowed. */
export const mayFill = (permissions: Iterable<number> | null): boolean =>
  !permissions || [...permissions].some((one) => one === pdfjs.PermissionFlag.FILL_INTERACTIVE_FORMS || one === pdfjs.PermissionFlag.MODIFY_ANNOTATIONS);

// ---- The worker that reads the files ----

let worker: { reader: pdfjs.PDFWorker; thread: Worker } | undefined;
let open = 0;

/** All PDFs share one. Without any it ends, as it keeps a lot of memory. */
function takeWorker(): pdfjs.PDFWorker | undefined {
  open++;
  // Tests run where there is none. PDF.js then does the work itself.
  if (typeof Worker === "undefined") return undefined;
  if (!worker) {
    const thread = new PdfWorker();
    worker = { thread, reader: new pdfjs.PDFWorker({ port: thread as unknown as null }) };
  }
  return worker.reader;
}
function leaveWorker(): void {
  if (--open || !worker) return;
  worker.reader.destroy();
  worker.thread.terminate();
  worker = undefined;
}

/** Draws the pages of one PDF, so that scrolling does not wait for that. Where a web view cannot do it, PDF.js draws them in the window. */
function makePainter(): Worker | undefined {
  if (typeof Worker === "undefined") return undefined;
  const painter = new PdfPainter();
  // The next PDF that is opened takes it.
  pdfjs.GlobalWorkerOptions.rendererPorts = [painter];
  return painter;
}

// ---- Opening ----

export interface OpenedPdf {
  readonly document: PdfDocument;
  close(): Promise<void>;
}

/** Asks for the password of a PDF, `again` if the last one was wrong. Undefined: the user has none. */
export type AskPassword = (again: boolean) => Promise<string | undefined>;

/** The user did not give the password. */
export class LockedError extends Error {}

/** Opens a PDF. The bytes are gone from here afterwards: they go to the worker. */
export async function openPdf(bytes: Uint8Array, askPassword: AskPassword): Promise<OpenedPdf> {
  const painter = makePainter();
  const task = pdfjs.getDocument({
    data: bytes,
    worker: takeWorker(),
    // PDF.js looks for the names, and PdfData for the files.
    cMapUrl: "cmaps/",
    wasmUrl: "wasm/",
    // A font that the PDF names but does not have is taken from the system. Only those for symbols come with the app.
    useSystemFonts: true,
    BinaryDataFactory: PdfData,
    // The page loads them: a worker cannot where the app has a scheme of its own.
    useWorkerFetch: false,
    enableXfa: false,
    // With the graphics card, as PDF.js's own viewer does: scrolling is smoother.
    enableHWA: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  let closed: Promise<void> | undefined;
  const close = () =>
    (closed ??= task.destroy().finally(() => {
      painter?.terminate();
      leaveWorker();
    }));
  let locked = false;
  task.onPassword = (answer: (password: string | Error) => void, reason: number) => {
    void askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then((password) => {
      locked = password === undefined;
      answer(password ?? new Error("No password"));
    });
  };
  try {
    return { document: await task.promise, close };
  } catch (error) {
    await close().catch(() => undefined);
    if (locked) throw new LockedError();
    throw error instanceof pdfjs.InvalidPDFException ? new Error(t("it is damaged, or it is no PDF.")) : error;
  }
}
