export interface OutlineItem {
  title: string;
  /** From 1 on. */
  page: number;
  below?: OutlineItem[];
}
export interface PdfParts {
  pages?: string[][];
  outline?: OutlineItem[];
  links?: boolean;
  form?: boolean;
  calculated?: boolean;
  signed?: boolean;
  exotic?: boolean;
  password?: string;
  noFilling?: boolean;
}
export function makePdf(parts?: PdfParts): Uint8Array;
