// The files that PDF.js needs besides its program, by their names: how the
// characters of East Asian fonts are numbered, the two fonts for symbols, and
// what decodes some pictures and colours. They are part of the app. Only those
// for a PDF that needs them are read. PDF.js has more fonts, but uses them only
// where it may not use the ones of the system.

/** What `quickjs-eval` in the same folder is for never runs here: the scripts in a PDF. */
const addresses = import.meta.glob<string>(
  [
    "/node_modules/pdfjs-dist/cmaps/*.bcmap",
    "/node_modules/pdfjs-dist/standard_fonts/{FoxitSymbol,FoxitDingbats}.pfb",
    "/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm",
  ],
  // As files of their own, however small: a page may not load what is in an address.
  { query: "?url&no-inline", import: "default", eager: true },
);

const FOLDERS: Readonly<Record<string, string>> = { cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts", wasmUrl: "wasm" };

let load = async (address: string): Promise<Uint8Array> => {
  const answer = await fetch(address);
  if (!answer.ok) throw new Error(`${answer.status} for ${address}`);
  return new Uint8Array(await answer.arrayBuffer());
};
/** For tests, which have no server. */
export const setPdfDataLoader = (loader: typeof load) => void (load = loader);

/** Gives PDF.js its files, as its `BinaryDataFactory`. */
export class PdfData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const address = addresses[`/node_modules/pdfjs-dist/${FOLDERS[kind]}/${filename}`];
    if (!address) throw new Error(`There is no ${filename} for PDFs.`);
    return load(address);
  }
}
