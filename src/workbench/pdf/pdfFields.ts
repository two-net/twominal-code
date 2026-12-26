// The fields of a PDF's form on the page. PDF.js makes them and notes what is
// filled in, but it looks for the fields that belong together in the whole
// window. Two PDFs next to each other can have fields with the same ids, as
// two copies of a form do, and then it writes into the wrong one. What it
// notes is right, though. So all fields are set again from that.

import type { FieldValue } from "./formHistory";

/** What PDF.js says of a field. */
export interface FieldData {
  id: string;
  fieldName?: string;
  /** What its author says about it. */
  alternativeText?: string;
  fieldType?: string | null;
  fieldValue?: string | string[] | null;
  /** How the PDF shows it, such as with a currency. */
  textContent?: string[];
  comb?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  exportValue?: string;
  buttonValue?: string | null;
}

/** What a screen reader calls a field: PDF.js gives it no name. */
export function nameOfField({ fieldName, alternativeText, radioButton, buttonValue }: FieldData): string | undefined {
  const name = alternativeText || fieldName;
  return name && radioButton && buttonValue ? `${name}, ${buttonValue}` : name;
}

/** What a field has as long as nobody has filled it in. Undefined for what is no such field. */
export function valueInFile(data: FieldData): FieldValue | undefined {
  switch (data.fieldType) {
    case "Tx": {
      const shown = data.textContent?.join("\n");
      return (data.comb ? shown?.replace(/\s+/g, "") : shown) ?? String(data.fieldValue ?? "");
    }
    case "Btn":
      if (data.checkBox) return data.exportValue === data.fieldValue;
      if (data.radioButton) return data.buttonValue != null && data.fieldValue === data.buttonValue;
      return undefined;
    case "Ch":
      return data.fieldValue ?? [];
    default:
      return undefined;
  }
}

/** Shows a value in a field. One that has it already is left alone, as somebody may be typing there. */
export function setField(element: Element, value: FieldValue): void {
  if (element instanceof HTMLSelectElement) {
    const wanted = new Set(Array.isArray(value) ? value : [value]);
    if ([...element.options].every((option) => option.selected === wanted.has(option.value))) return;
    // Without this the first one stays chosen where only one can be.
    element.selectedIndex = -1;
    for (const option of element.options) if (wanted.has(option.value)) option.selected = true;
  } else if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
    if (element.checked !== !!value) element.checked = !!value;
  } else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const text = String(value ?? "");
    // As the element keeps it.
    const kept = element instanceof HTMLTextAreaElement ? text.replace(/\r\n?/g, "\n") : text.replace(/[\r\n]/g, "");
    if (element.value !== kept) element.value = kept;
  }
}
