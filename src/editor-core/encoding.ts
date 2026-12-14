// Text encodings, by VS Code's ids (`files.encoding`), with the WHATWG label
// that the webview's TextDecoder and Rust's encoding_rs both understand.

import { t } from "../base/l10n";
import { encodeText } from "../platform/ipc";

export interface EncodingInfo {
  id: string;
  label: string;
  /** WHATWG encoding label. */
  whatwg: string;
}

/** VS Code's list, minus the DOS code pages no WHATWG decoder has. */
export const ENCODINGS: readonly EncodingInfo[] = [
  { id: "utf8", label: "UTF-8", whatwg: "utf-8" },
  { id: "utf8bom", label: "UTF-8 with BOM", whatwg: "utf-8" },
  { id: "utf16le", label: "UTF-16 LE", whatwg: "utf-16le" },
  { id: "utf16be", label: "UTF-16 BE", whatwg: "utf-16be" },
  { id: "windows1252", label: t("Western (Windows 1252)"), whatwg: "windows-1252" },
  { id: "iso88591", label: t("Western (ISO 8859-1)"), whatwg: "iso-8859-1" },
  { id: "iso88593", label: t("Western (ISO 8859-3)"), whatwg: "iso-8859-3" },
  { id: "iso885915", label: t("Western (ISO 8859-15)"), whatwg: "iso-8859-15" },
  { id: "macroman", label: t("Western (Mac Roman)"), whatwg: "macintosh" },
  { id: "windows1256", label: t("Arabic (Windows 1256)"), whatwg: "windows-1256" },
  { id: "iso88596", label: t("Arabic (ISO 8859-6)"), whatwg: "iso-8859-6" },
  { id: "windows1257", label: t("Baltic (Windows 1257)"), whatwg: "windows-1257" },
  { id: "iso88594", label: t("Baltic (ISO 8859-4)"), whatwg: "iso-8859-4" },
  { id: "iso885914", label: t("Celtic (ISO 8859-14)"), whatwg: "iso-8859-14" },
  { id: "windows1250", label: t("Central European (Windows 1250)"), whatwg: "windows-1250" },
  { id: "iso88592", label: t("Central European (ISO 8859-2)"), whatwg: "iso-8859-2" },
  { id: "windows1251", label: t("Cyrillic (Windows 1251)"), whatwg: "windows-1251" },
  { id: "cp866", label: t("Cyrillic (CP 866)"), whatwg: "ibm866" },
  { id: "iso88595", label: t("Cyrillic (ISO 8859-5)"), whatwg: "iso-8859-5" },
  { id: "koi8r", label: t("Cyrillic (KOI8-R)"), whatwg: "koi8-r" },
  { id: "koi8u", label: t("Cyrillic (KOI8-U)"), whatwg: "koi8-u" },
  { id: "iso885913", label: t("Estonian (ISO 8859-13)"), whatwg: "iso-8859-13" },
  { id: "windows1253", label: t("Greek (Windows 1253)"), whatwg: "windows-1253" },
  { id: "iso88597", label: t("Greek (ISO 8859-7)"), whatwg: "iso-8859-7" },
  { id: "windows1255", label: t("Hebrew (Windows 1255)"), whatwg: "windows-1255" },
  { id: "iso88598", label: t("Hebrew (ISO 8859-8)"), whatwg: "iso-8859-8" },
  { id: "iso885910", label: t("Nordic (ISO 8859-10)"), whatwg: "iso-8859-10" },
  { id: "iso885916", label: t("Romanian (ISO 8859-16)"), whatwg: "iso-8859-16" },
  { id: "windows1254", label: t("Turkish (Windows 1254)"), whatwg: "windows-1254" },
  { id: "iso88599", label: t("Turkish (ISO 8859-9)"), whatwg: "iso-8859-9" },
  { id: "windows1258", label: t("Vietnamese (Windows 1258)"), whatwg: "windows-1258" },
  { id: "gbk", label: t("Simplified Chinese (GBK)"), whatwg: "gbk" },
  { id: "gb18030", label: t("Simplified Chinese (GB18030)"), whatwg: "gb18030" },
  { id: "cp950", label: t("Traditional Chinese (Big5)"), whatwg: "big5" },
  { id: "big5hkscs", label: t("Traditional Chinese (Big5-HKSCS)"), whatwg: "big5" },
  { id: "shiftjis", label: t("Japanese (Shift JIS)"), whatwg: "shift_jis" },
  { id: "eucjp", label: t("Japanese (EUC-JP)"), whatwg: "euc-jp" },
  { id: "euckr", label: t("Korean (EUC-KR)"), whatwg: "euc-kr" },
  { id: "windows874", label: t("Thai (Windows 874)"), whatwg: "windows-874" },
];

/** Other names that settings and extensions have for them. */
const byOtherName = (id: string): EncodingInfo | undefined => {
  const codePage = /^(?:cp|win)(125[0-8]|874)$/.exec(id)?.[1];
  return ENCODINGS.find((e) => e.id === (codePage ? `windows${codePage}` : id === "latin1" ? "iso88591" : undefined));
};
const find = (id: string): EncodingInfo | undefined => ENCODINGS.find((e) => e.id === id) ?? byOtherName(id);

export const isEncoding = (id: string): boolean => find(id) !== undefined;

export function encodingInfo(id: string): EncodingInfo {
  return find(id) ?? ENCODINGS[0];
}

const UTF8_BOM = [0xef, 0xbb, 0xbf];

/** The encoding a byte order mark announces, if the bytes start with one. */
export function encodingFromBOM(bytes: Uint8Array): "utf8bom" | "utf16le" | "utf16be" | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf8bom";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf16be";
  return undefined;
}

/** How many bytes VS Code looks at to tell binary from text. */
const BINARY_SNIFF = 512;

/**
 * Looks at the start of a file, as VS Code does: a NUL byte means binary,
 * unless the NULs fall in every other byte, which is UTF-16 without a BOM.
 */
export function sniff(bytes: Uint8Array): { binary: boolean; utf16?: "utf16le" | "utf16be" } {
  const bom = encodingFromBOM(bytes);
  if (bom === "utf16le" || bom === "utf16be") return { binary: false, utf16: bom };
  const length = Math.min(bytes.length, BINARY_SNIFF);
  let zeros = 0;
  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < length; i++) {
    if (bytes[i] === 0) {
      zeros++;
      if (i % 2 === 0) evenZeros++;
      else oddZeros++;
    }
  }
  if (zeros === 0) return { binary: false };
  const pairs = Math.floor(length / 2);
  // Mostly-ASCII UTF-16: one byte of each pair is zero.
  if (oddZeros > pairs * 0.8 && evenZeros === 0) return { binary: false, utf16: "utf16le" };
  if (evenZeros > pairs * 0.8 && oddZeros === 0) return { binary: false, utf16: "utf16be" };
  return { binary: true };
}

export interface Decoded {
  text: string;
  /** The encoding the file is in, by VS Code id or the name it was asked for with. */
  encoding: string;
}

/**
 * Decodes file contents. A byte order mark wins over `preferred`; UTF-16
 * without one is recognised too.
 */
export function decode(bytes: Uint8Array, preferred = "utf8"): Decoded {
  const bom = encodingFromBOM(bytes);
  let encoding = bom ?? sniff(bytes).utf16 ?? preferred;
  // A preferred "UTF-8 with BOM" for a file without one keeps it, as in VS
  // Code: the next save adds the BOM.
  if (encoding === "utf8" && preferred === "utf8bom") encoding = "utf8bom";
  const info = encodingInfo(encoding);
  const skip = bom === "utf8bom" ? 3 : bom ? 2 : 0;
  const decoder = new TextDecoder(info.whatwg, { ignoreBOM: true });
  return { text: decoder.decode(bytes.subarray(skip)), encoding: isEncoding(encoding) ? encoding : info.id };
}

function utf16(text: string, littleEndian: boolean, bom: boolean): Uint8Array {
  const offset = bom ? 2 : 0;
  const out = new Uint8Array(offset + text.length * 2);
  const view = new DataView(out.buffer);
  if (bom) view.setUint16(0, 0xfeff, littleEndian);
  for (let i = 0; i < text.length; i++) view.setUint16(offset + i * 2, text.charCodeAt(i), littleEndian);
  return out;
}

/**
 * Encodes text for saving. UTF-16 files get a BOM when they had one
 * (`bom`), as VS Code keeps it.
 */
export async function encode(text: string, encoding: string, bom = false): Promise<Uint8Array> {
  switch (encoding) {
    case "utf8":
      return new TextEncoder().encode(text);
    case "utf8bom": {
      const body = new TextEncoder().encode(text);
      const out = new Uint8Array(body.length + 3);
      out.set(UTF8_BOM);
      out.set(body, 3);
      return out;
    }
    case "utf16le":
      return utf16(text, true, bom);
    case "utf16be":
      return utf16(text, false, bom);
    default:
      return encodeText(encodingInfo(encoding).whatwg, text);
  }
}
