// Between the API's objects and what travels to the window.

import { join } from "node:path";
import type * as vscode from "vscode";
import type { Token } from "../protocol/rpc";
import type { EditData, EditMetadata, IconData, MarkdownData, RangeData, SelectionData, TextEditData } from "../protocol/services";
import { editEntries, isUri, MarkdownString, Position, Range, Selection, SnippetString, ThemeIcon, Uri } from "./api/basics";
import { EndOfLine } from "./api/enums";
import { CancellationTokenSource } from "./api/events";
import { fromNotebookEdit } from "./convertNotebooks";
import type { Extension } from "./extension";

/** Extensions always get a token, also when the window has no use for one. */
export const tokenFor = (token: Token | undefined): vscode.CancellationToken => (token as vscode.CancellationToken | undefined) ?? new CancellationTokenSource().token;

export const fromRange = ({ start, end }: vscode.Range): RangeData => [start.line, start.character, end.line, end.character];
export const toRange = (data: RangeData): Range => new Range(...data);
export const fromSelection = ({ anchor, active }: vscode.Selection): SelectionData => [anchor.line, anchor.character, active.line, active.character];
export const toSelection = (data: SelectionData): Selection => new Selection(...data);

export const eolText = (eol: vscode.EndOfLine | undefined): string | undefined => (eol === EndOfLine.CRLF ? "\r\n" : eol === EndOfLine.LF ? "\n" : undefined);

/** Edits of a document. One can ask for other line ends instead of changing text. */
export const fromTextEdit = (edit: vscode.TextEdit): TextEditData => ({ range: fromRange(edit.range), text: edit.newText ?? "" });

const metadataOf = (metadata: vscode.WorkspaceEditEntryMetadata | undefined): EditMetadata | undefined => metadata && { needsConfirmation: metadata.needsConfirmation, label: metadata.label, description: metadata.description };

export async function fromWorkspaceEdit(edit: vscode.WorkspaceEdit): Promise<EditData[]> {
  const found: EditData[] = [];
  for (const entry of editEntries.get(edit) ?? []) {
    const metadata = metadataOf(entry.metadata);
    if (entry.kind === "text") {
      found.push({ kind: "text", uri: entry.uri, ...fromTextEdit(entry.edit), eol: eolText(entry.edit.newEol), metadata });
    } else if (entry.kind === "snippet") {
      const { range, snippet, keepWhitespace } = entry.edit as vscode.SnippetTextEdit & { keepWhitespace?: boolean };
      found.push({ kind: "snippet", uri: entry.uri, range: fromRange(range), snippet: snippet.value, keepWhitespace, metadata });
    } else if (entry.kind === "file") {
      const { contents, ...options } = entry.options as { contents?: Uint8Array | vscode.DataTransferFile };
      const bytes = contents && "data" in contents && typeof contents.data === "function" ? await contents.data() : (contents as Uint8Array | undefined);
      found.push({ kind: "file", from: entry.from, to: entry.to, options: { ...options, contents: bytes }, metadata });
    } else {
      found.push({ kind: "notebook", uri: entry.uri, edit: fromNotebookEdit(entry.edit), metadata });
    }
  }
  return found;
}

/** A text that may be plain, marked up, or code in a language. */
export function fromMarkdown(text: string | vscode.MarkdownString | { language: string; value: string }): MarkdownData {
  if (typeof text === "string") return { value: text };
  if ("language" in text) return { value: new MarkdownString().appendCodeblock(text.value, text.language).value };
  const { value, isTrusted, supportThemeIcons, supportHtml, baseUri } = text;
  return { value, isTrusted, supportThemeIcons, supportHtml, baseUri };
}
export const fromMarkdowns = (texts: unknown): MarkdownData[] | undefined => {
  const found = (Array.isArray(texts) ? texts : [texts]).filter((text) => text !== undefined && text !== null && text !== "");
  return found.length ? found.map((text) => fromMarkdown(text as string)) : undefined;
};

/** A picture may be named by a path in the extension's folder. */
const toUri = (extension: Extension, picture: string | vscode.Uri): vscode.Uri => (isUri(picture) ? picture : Uri.file(/^([a-z]:)?[\\/]/i.test(picture) ? picture : join(extension.data.path, picture)));

export function fromIcon(extension: Extension, icon: unknown): IconData | undefined {
  if (!icon) return undefined;
  if (icon instanceof ThemeIcon || (typeof icon === "object" && typeof (icon as vscode.ThemeIcon).id === "string")) return { id: (icon as ThemeIcon).id, color: (icon as ThemeIcon).color?.id };
  if (typeof icon === "string" || isUri(icon)) {
    const uri = toUri(extension, icon);
    return { light: uri, dark: uri };
  }
  const { light, dark } = icon as { light?: string | vscode.Uri; dark?: string | vscode.Uri };
  if (!light && !dark) return undefined;
  return { light: toUri(extension, (light ?? dark)!), dark: toUri(extension, (dark ?? light)!) };
}

export const snippetText = (snippet: string | vscode.SnippetString): string => (snippet instanceof SnippetString ? snippet.value : typeof snippet === "string" ? snippet : snippet.value);

/** An address, also one that is only like it, as after a trip through JSON. */
export const asUri = (value: unknown, name = "uri"): vscode.Uri => {
  if (isUri(value)) return value;
  throw new Error(`Illegal argument: ${name} must be a Uri`);
};
export const asPosition = (value: vscode.Position): Position => Position.of(value);
