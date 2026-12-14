// What one can do with an output of a cell (SRS EXT-15): copy it, open it
// as a text, show it in another form.

import { Image } from "@tauri-apps/api/image";
import { writeImage, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { t } from "../../base/l10n";
import { textFiles } from "../../editor-core/textFiles";
import { isStream, type Output, type OutputItem } from "../../extension-host/protocol/notebooks";
import { registerCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { registerMenuItems } from "../menus";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { workspaceTrusted } from "../trust/trust";
import type { ContextMenuItem } from "../ui/contextMenu";
import type { Cell } from "./notebookModel";
import { notebooks } from "./notebooks";
import { PAGE_KIND, scrollableOutputs } from "./outputPage";
import { chooseForm, formOf, formsOf, type Form } from "./renderers";

const ERROR = "application/vnd.code.notebook.error";
const textOf = ({ data }: OutputItem) => new TextDecoder().decode(data);
// What programs colour their texts with.
const plain = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g, "");

const options = () => ({ order: settingValue<string[]>("notebook.displayOrder", []), trusted: workspaceTrusted.peek() });

/** An output as a text, if it has one. */
export function outputText(output: Output): string | undefined {
  const shown = formOf(output, options())?.item;
  const items = [...(shown ? [shown] : []), ...output.items];
  const error = items.find(({ mime }) => mime === ERROR);
  if (error) {
    const { name, message, stack } = JSON.parse(textOf(error)) as { name?: string; message?: string; stack?: string };
    return plain(stack || [name, message].filter(Boolean).join(": "));
  }
  const item = items.find(({ mime }) => isStream(mime) || mime === "text/plain") ?? items.find(({ mime }) => /^text\/|json$|\+xml$|javascript$/.test(mime));
  return item && plain(textOf(item));
}
/** Its picture, if it has one. */
export const imageOf = ({ items }: Output): OutputItem | undefined => items.find(({ mime }) => /^image\/(?!svg)/.test(mime)) ?? items.find(({ mime }) => mime === "image/svg+xml");

async function copyImage({ data, mime }: OutputItem): Promise<void> {
  const address = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime }));
  try {
    const picture = document.createElement("img");
    picture.src = address;
    await picture.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [picture.naturalWidth || 600, picture.naturalHeight || 400];
    const context = canvas.getContext("2d")!;
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const { width, height } = canvas;
    await writeImage(await Image.new(new Uint8Array(context.getImageData(0, 0, width, height).data.buffer), width, height));
  } finally {
    URL.revokeObjectURL(address);
  }
}

function findOutput(id: unknown): { cell: Cell; output: Output } | undefined {
  for (const notebook of notebooks.all.peek()) {
    for (const cell of notebook.cells.peek()) {
      const output = cell.outputs.peek().find((one) => one.id === id);
      if (output) return { cell, output };
    }
  }
  return undefined;
}
/** The menu of an output's page says which one it is, and a link has only the id. Otherwise it is one of the cell. */
async function given(value: unknown, focused: () => Cell | undefined): Promise<Output | undefined> {
  const id = typeof value === "string" ? value : (value as { outputId?: unknown } | undefined)?.outputId;
  const found = findOutput(id)?.output;
  const outputs = found ? [found] : (focused()?.outputs.peek() ?? []);
  if (outputs.length < 2) return outputs[0];
  const items = outputs.map((output, i) => ({ label: t("Output {0}", i + 1), description: formOf(output, options())?.item.mime, detail: outputText(output)?.trim().split("\n")[0]?.slice(0, 120), output }));
  return (await quickInput.pick(items, { placeholder: t("Choose an output of the cell"), keepOrder: true }))?.output;
}

const nameOf = ({ item, renderer }: Form) => `${item.mime}${renderer ? ` (${renderer.name})` : ""}`;
const sameForm = (a: Form, b: Form | undefined) => a.item === b?.item && a.renderer === b.renderer;

async function changePresentation(output: Output | undefined): Promise<void> {
  if (!output) return;
  const now = formOf(output, options());
  const items = formsOf(output, options()).map((form) => ({ label: nameOf(form), description: sameForm(form, now) ? t("Now") : undefined, form }));
  if (items.length < 2) return void notifications.info(t("This output can be shown in one way only."));
  const picked = await quickInput.pick(items, { placeholder: t("How to show the output"), keepOrder: true });
  if (picked) chooseForm(output, picked.form);
}

async function copy(output: Output | undefined): Promise<void> {
  if (!output) return;
  const picture = formOf(output, options())?.item.mime.startsWith("image/") ? imageOf(output) : undefined;
  const text = outputText(output);
  if (picture) await copyImage(picture);
  else if (text !== undefined) await writeText(text);
}
async function openText(output: Output | undefined): Promise<void> {
  const text = output && outputText(output);
  if (text === undefined) return;
  const json = output!.items.some(({ mime }) => mime.endsWith("json") && mime !== ERROR);
  const file = textFiles.newUntitled(text, json ? "json" : "plaintext");
  editors.openInput({ kind: "text", id: file.resource.toString(), file }, { preview: false });
}

/** The menu beside the outputs of a cell. */
export function outputMenu(cell: Cell): ContextMenuItem[] {
  const outputs = cell.outputs.peek();
  const several = outputs.length > 1;
  return outputs.flatMap((output, i): ContextMenuItem[] => {
    const forms = formsOf(output, options());
    const now = formOf(output, options());
    const args = [output.id];
    const items: ContextMenuItem[] = [
      ...(forms.length > 1 ? [{ label: t("Change Presentation"), items: forms.map((form): ContextMenuItem => ({ label: nameOf(form), checked: sameForm(form, now), choice: () => chooseForm(output, form) })) }] : []),
      { label: imageOf(output) && now?.item.mime.startsWith("image/") ? t("Copy Image") : t("Copy Output"), command: "notebook.cellOutput.copy", args },
      ...(outputText(output) === undefined ? [] : [{ label: t("Open Output in Text Editor"), command: "notebook.cellOutput.openInTextEditor", args }]),
    ];
    return several ? [{ label: t("Output {0}", i + 1), items }] : items;
  });
}

export function startOutputActions(focused: () => Cell | undefined): void {
  registerCommand({ id: "notebook.cellOutput.copy", title: t("Copy Cell Output"), category: t("Notebook"), precondition: "notebookCellHasOutputs || webviewId == 'notebook.output'", run: async (value?: unknown) => copy(await given(value, focused)) });
  registerCommand({ id: "twominal.notebook.changePresentation", title: t("Change Presentation of Cell Output..."), category: t("Notebook"), precondition: "notebookCellHasOutputs", run: async (value?: unknown) => changePresentation(await given(value, focused)) });
  registerCommand({ id: "notebook.cellOutput.openInTextEditor", title: t("Open Cell Output in Text Editor"), category: t("Notebook"), precondition: "notebookCellHasOutputs || webviewId == 'notebook.output'", run: async (value?: unknown) => openText(await given(value, focused)) });
  // Links in outputs that are too long to be shown whole.
  registerCommand({ id: "workbench.action.openLargeOutput", title: t("Open Large Output"), f1: false, run: (id: unknown) => openText(findOutput(id)?.output) });
  registerCommand({ id: "cellOutput.enableScrolling", title: t("Scroll Cell Output"), f1: false, run: (id: unknown) => {
    if (findOutput(id)) scrollableOutputs.value = new Set([...scrollableOutputs.peek(), id as string]);
  } });
  registerMenuItems("webview/context", [
    { command: "notebook.cellOutput.copy", when: `webviewId == '${PAGE_KIND}' && (webviewSection == 'image' || webviewSection == 'text')`, group: "1_output", order: 1 },
    { command: "notebook.cellOutput.openInTextEditor", when: `webviewId == '${PAGE_KIND}' && webviewSection == 'text'`, group: "1_output", order: 2 },
  ]);
}
