// What is known about the languages of open texts: Monaco's registries, and
// more of the same kind for what Monaco has no use for itself. Extensions
// fill them (SRS EXT-6), and views, the debugger and the editor ask them.

import { LanguageFeatureRegistry } from "monaco-editor/editor/common/languageFeatureRegistry";
import { ILanguageFeaturesService } from "monaco-editor/editor/common/services/languageFeatures";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import type { monaco } from "./monaco";

type Model = monaco.editor.ITextModel;
type Token = monaco.CancellationToken;

export const languageFeatures = (): ILanguageFeaturesService => StandaloneServices.get(ILanguageFeaturesService);

/** The notebook that a text is a cell of. */
let notebookOf: ((uri: monaco.Uri) => { uri: monaco.Uri; type: string } | undefined) | undefined;
const findNotebook = (uri: monaco.Uri) => notebookOf?.(uri);
export function setNotebookOf(find: typeof notebookOf): void {
  notebookOf = find;
  // Monaco's build has no way to set it, but asks for it.
  languageFeatures()._notebookTypeResolver = findNotebook;
}

/** One thing in a hierarchy of calls or types. */
export interface HierarchyItem {
  name: string;
  detail?: string;
  /** Monaco's and the API's number. */
  kind: number;
  deprecated: boolean;
  uri: monaco.Uri;
  range: monaco.IRange;
  /** Its name in the text. */
  selection: monaco.IRange;
}
/** Its neighbour, and where the one calls the other. */
export interface HierarchyLink {
  item: HierarchyItem;
  calls?: readonly monaco.IRange[];
}
export type HierarchyDirection = "incoming" | "outgoing" | "supertypes" | "subtypes";
export interface HierarchyProvider {
  /** What stands at a place. */
  prepare(model: Model, position: monaco.IPosition, token: Token): Promise<readonly HierarchyItem[]>;
  links(item: HierarchyItem, direction: HierarchyDirection, token: Token): Promise<readonly HierarchyLink[]>;
}
export const callHierarchy = new LanguageFeatureRegistry<HierarchyProvider>(findNotebook);
export const typeHierarchy = new LanguageFeatureRegistry<HierarchyProvider>(findNotebook);

/** Says which expression the debugger shows the value of, when the mouse is on it. */
export interface ExpressionProvider {
  provideExpression(model: Model, position: monaco.IPosition, token: Token): Promise<{ range: monaco.IRange; expression?: string } | undefined>;
}
export const evaluatableExpressions = new LanguageFeatureRegistry<ExpressionProvider>(findNotebook);

/** A value that the debugger writes beside the text. */
export type InlineValue =
  | { kind: "text"; range: monaco.IRange; text: string }
  | { kind: "variable"; range: monaco.IRange; name?: string; caseSensitive: boolean }
  | { kind: "expression"; range: monaco.IRange; expression?: string };
export interface InlineValuesProvider {
  provideValues(model: Model, range: monaco.IRange, context: { frameId: number; stopped: monaco.IRange }, token: Token): Promise<readonly InlineValue[] | undefined>;
  onDidChange?: monaco.IEvent<void>;
}
export const inlineValues = new LanguageFeatureRegistry<InlineValuesProvider>(findNotebook);
