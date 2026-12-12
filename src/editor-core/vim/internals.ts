// The parts of Monaco's editor that its public API leaves out and Vim mode
// needs: the lines as they are drawn (wrapped, folded) and what a character
// is part of. `monaco-editor` is pinned because of uses like these.

import { monaco } from "../monaco";
import type { TokenKind } from "./brackets";

interface Viewport {
  top: number;
  height: number;
}

export interface ViewModel {
  /** Lines as drawn. */
  getLineCount(): number;
  getLineContent(viewLine: number): string;
  getLineMinColumn(viewLine: number): number;
  /** The lines that folding hides, in order. */
  getHiddenAreas(): monaco.Range[];
  coordinatesConverter: {
    convertModelPositionToViewPosition(position: monaco.IPosition): monaco.Position;
    convertViewPositionToModelPosition(position: monaco.IPosition): monaco.Position;
  };
  viewLayout: {
    /** Where the editor is scrolling to, if it is, or else where it is. */
    getFutureViewport(): Viewport;
    getLineNumberAtVerticalOffset(offset: number): number;
    getVerticalOffsetForLineNumber(viewLine: number): number;
  };
}

/** Undefined while the editor shows nothing. */
export function viewModelOf(editor: monaco.editor.ICodeEditor): ViewModel | undefined {
  return (editor as unknown as { _getViewModel(): ViewModel | null })._getViewModel() ?? undefined;
}

interface Tokenization {
  tokenizeIfCheap(line: number): void;
  getLineTokens(line: number): { findTokenIndexAtOffset(offset: number): number; getStandardTokenType(index: number): number };
}

const KINDS: readonly TokenKind[] = ["", "comment", "string"];

/** What the character at `index` of a line is part of. */
export function tokenKind(model: monaco.editor.ITextModel, line: number, index: number): TokenKind {
  const { tokenization } = model as unknown as { tokenization: Tokenization };
  tokenization.tokenizeIfCheap(line);
  const tokens = tokenization.getLineTokens(line);
  return KINDS[tokens.getStandardTokenType(tokens.findTokenIndexAtOffset(index))] ?? "";
}

interface EditorContext {
  getContextKeyValue(key: string): unknown;
  createKey(key: string, value: string): monaco.editor.IContextKey<string>;
}

const contextOf = (editor: monaco.editor.ICodeEditor) => (editor as unknown as { contextKeyService: EditorContext }).contextKeyService;

/** A context key's value in one editor, e.g. `suggestWidgetVisible`. */
export const contextValue = (editor: monaco.editor.ICodeEditor, key: string): unknown => contextOf(editor).getContextKeyValue(key);

/** A context key for `when` clauses that has a value of its own in each editor. */
export const createEditorKey = (editor: monaco.editor.ICodeEditor, key: string): monaco.editor.IContextKey<string> => contextOf(editor).createKey(key, "");
