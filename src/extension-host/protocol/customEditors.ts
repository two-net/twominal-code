// Editors that extensions have for files (custom editors, SRS EXT-9): what
// the window and the extension host tell each other. One that edits text uses
// the document that text editors have too. Others keep what they edit
// themselves, as a document that only they understand; the window knows
// whether it has changes, and says when to save.

import type { Token } from "./rpc";
import type { UriLike } from "./services";
import type { PanelData, PanelState, WebviewOptionsData } from "./webviews";

/** "readonly" and "editable" have documents of their own. */
export type CustomEditorKind = "text" | "readonly" | "editable";

export interface CustomEditorOptions {
  kind: CustomEditorKind;
  /** The page keeps running while another tab is in front. */
  retain: boolean;
  find: boolean;
  /** A file can be in several editors at once. */
  multiple: boolean;
}

/** What can be done with an extension's document. */
export interface CustomDocumentState {
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export interface HostCustomEditors {
  /** Opens a document, or again the one that is open. `backup`: from what `backup` gave. */
  open(viewType: string, uri: UriLike, from: { backup?: string; untitled?: Uint8Array }, cancel?: Token): Promise<void>;
  /** Fills an editor. A document is open by then. */
  resolve(viewType: string, uri: UriLike, token: string, panel: PanelData, options: WebviewOptionsData, state: PanelState, cancel?: Token): Promise<void>;
  /** No editor has the document any more. `keepBackup`: another one will be opened from it. */
  onClosed(viewType: string, uri: UriLike, keepBackup: boolean): void;
  undo(viewType: string, uri: UriLike): Promise<void>;
  redo(viewType: string, uri: UriLike): Promise<void>;
  save(viewType: string, uri: UriLike, cancel?: Token): Promise<void>;
  saveAs(viewType: string, uri: UriLike, to: UriLike, cancel?: Token): Promise<void>;
  revert(viewType: string, uri: UriLike, cancel?: Token): Promise<void>;
  /** Puts the changes in a safe place. Gives what `open` needs to have them back. The one before stays until the next. */
  backup(viewType: string, uri: UriLike, cancel?: Token): Promise<string>;
  /** The window knows of the last backup. Only that one is needed now. */
  onBackedUp(viewType: string, uri: UriLike): void;
}

export interface WindowCustomEditors {
  onProvider(viewType: string, extension: string, options: CustomEditorOptions): void;
  onProviderGone(viewType: string): void;
  onDocument(viewType: string, uri: UriLike, state: CustomDocumentState): void;
}
