// Which formatter formats a text when several can (SRS EXT-6): the one that
// `editor.defaultFormatter` names by its extension, or else the only one. If
// there are more, the user chooses once for each language.

import { FormattingConflicts, formatDocumentRangesWithProvider, formatDocumentWithProvider, formatDocumentWithSelectedProvider, getRealAndSyntheticDocumentFormattersOrdered, type Formatter } from "monaco-editor/editor/contrib/format/browser/format";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IInstantiationService } from "monaco-editor/platform/instantiation/common/instantiation";
import { t } from "../../base/l10n";
import { languageFeatures } from "../../editor-core/languageFeatures";
import { languageName } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import { errorMessage } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { configuration, type ConfigScope } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { registerMenuItems } from "../menus";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { editors } from "./editors";

type Model = monaco.editor.ITextModel;
const DEFAULT = "editor.defaultFormatter";
const SILENT = 2;

const scopeOf = (model: Model): ConfigScope => ({ resource: model.uri.scheme === "file" ? model.uri.fsPath : undefined, language: model.getLanguageId() });
const sameId = (formatter: Formatter, id: string) => formatter.extensionId?.value.toLowerCase() === id.toLowerCase();
const nameOf = (formatter: Formatter) => formatter.displayName ?? formatter.extensionId?.value ?? t("Built-in");

/** The formatter to use, or why there is none. */
export function decide<F extends Formatter>(formatters: readonly F[], wanted: string | undefined): F | "missing" | "several" | undefined {
  if (wanted) return formatters.find((one) => sameId(one, wanted)) ?? "missing";
  // Monaco's own are for when nobody else does it.
  const extensions = formatters.filter(({ extensionId }) => extensionId);
  const candidates = extensions.length ? extensions : formatters;
  return candidates.length > 1 ? "several" : candidates[0];
}

/** Asks which one to use from now on for the language. */
async function chooseDefault<F extends Formatter>(formatters: readonly F[], model: Model): Promise<F | undefined> {
  const language = model.getLanguageId();
  const items = formatters.filter(({ extensionId }) => extensionId).map((formatter) => ({ label: nameOf(formatter), description: formatter.extensionId!.value, formatter }));
  const chosen = await quickInput.pick(items, { placeholder: t("Select a default formatter for '{0}' files", languageName(language)) });
  if (chosen) await configuration.update(DEFAULT, chosen.formatter.extensionId!.value, "user", language);
  return chosen?.formatter;
}

/** Languages whose problem was mentioned already: a file is saved often. */
const told = new Set<string>();

async function select<F extends Formatter>(formatters: readonly F[], model: Model, mode: number): Promise<F | undefined> {
  const wanted = settingValue<string | undefined>(DEFAULT, undefined, scopeOf(model));
  const found = decide(formatters, wanted);
  if (typeof found !== "string") return found;
  const files = languageName(model.getLanguageId());
  const why = found === "missing" ? t("The formatter for '{0}' files is set to the extension {1}, which is not there or cannot format them.", files, wanted ?? "") : t("There are several formatters for '{0}' files. One of them has to be the default formatter.", files);
  if (mode !== SILENT) {
    if (found === "missing") notifications.warn(why);
    return chooseDefault(formatters, model);
  }
  const key = `${model.getLanguageId()} ${found} ${wanted}`;
  if (!told.has(key)) {
    told.add(key);
    mainLog.warn(why);
    notifications.warn(why, { actions: [{ label: t("Configure..."), run: () => chooseDefault(formatters, model) }] });
  }
  return undefined;
}

const NOTHING = { report: () => undefined };
const never = () => new monaco.CancellationTokenSource().token;
const invoke = <A extends unknown[], R>(run: (accessor: never, ...args: A) => R, ...args: A): R => StandaloneServices.get(IInstantiationService).invokeFunction(run, ...args);

/** An editor that shows the text keeps its cursor and selections. */
const editorOf = (model: Model): monaco.editor.ICodeEditor | undefined => editors.groups.peek().map((group) => group.view?.codeEditor()).find((editor) => editor?.getModel() === model);

/** For saving: nobody is asked. */
export const formatQuietly = (model: Model, token: monaco.CancellationToken): Promise<void> => invoke(formatDocumentWithSelectedProvider, editorOf(model) ?? model, SILENT, NOTHING, token, false);

async function formatWith(what: "document" | "selection"): Promise<void> {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  if (!editor || !model) return;
  const { documentFormattingEditProvider: whole, documentRangeFormattingEditProvider: part } = languageFeatures();
  const formatters: Formatter[] = what === "document" ? getRealAndSyntheticDocumentFormattersOrdered(whole, part, model) : part.ordered(model);
  const wanted = settingValue<string | undefined>(DEFAULT, undefined, scopeOf(model));
  type Item = QuickPickItem & { formatter?: Formatter };
  const items: Item[] = formatters.map((formatter) => ({ label: nameOf(formatter), description: wanted && sameId(formatter, wanted) ? t("(default)") : formatter.extensionId?.value, formatter }));
  if (formatters.some(({ extensionId }) => extensionId)) items.push({ label: t("Configure Default Formatter..."), separator: "" });
  const chosen = await quickInput.pick<Item>(items, { placeholder: t("Select a formatter") });
  if (!chosen) return;
  const formatter = chosen.formatter ?? (await chooseDefault(formatters, model));
  if (!formatter) return;
  if (what === "document") await invoke(formatDocumentWithProvider, formatter as monaco.languages.DocumentFormattingEditProvider, editor, 1, never(), true);
  else await invoke(formatDocumentRangesWithProvider, formatter as monaco.languages.DocumentRangeFormattingEditProvider, editor, editor.getSelections() ?? [], never(), true);
}

/** The key of formatting, for when there is nothing to do it with: Monaco's own command is off then. */
export const formattingKeys = [
  { command: "editor.action.formatDocument.none", key: { mac: "shift+alt+f", win: "shift+alt+f", linux: "ctrl+shift+i" }, when: "editorTextFocus && !editorReadonly && !editorHasDocumentFormattingProvider" },
];

export function startFormatting(): void {
  FormattingConflicts.setFormatterSelector(select);
  const several = "editorTextFocus && !editorReadonly";
  registerCommand({ id: "editor.action.formatDocument.multiple", title: t("Format Document With..."), precondition: `${several} && editorHasMultipleDocumentFormattingProvider`, run: () => formatWith("document") });
  registerCommand({ id: "editor.action.formatSelection.multiple", title: t("Format Selection With..."), precondition: `${several} && editorHasMultipleDocumentSelectionFormattingProvider`, run: () => formatWith("selection") });
  registerCommand({
    id: "editor.action.formatDocument.none",
    title: t("Format Document"),
    f1: false,
    run: () => {
      const language = editors.activeCodeEditor()?.getModel()?.getLanguageId();
      if (!language) return;
      notifications.info(t("There is no formatter for '{0}' files installed.", languageName(language)), { actions: [{ label: t("Find a Formatter..."), run: () => executeCommand("workbench.extensions.search", `@category:formatters ${languageName(language)}`) }] });
    },
  });
  registerMenuItems("editor/context", [
    { command: "editor.action.formatDocument.multiple", when: "editorHasMultipleDocumentFormattingProvider && !editorReadonly", group: "1_modification", order: 1.305 },
    { command: "editor.action.formatSelection.multiple", when: "editorHasMultipleDocumentSelectionFormattingProvider && editorHasSelection && !editorReadonly", group: "1_modification", order: 1.311 },
  ]);
}

/** Why formatting did not work goes to the log: the file is saved without it. */
export const formatFailed = (model: Model, error: unknown): void => mainLog.warn(`Cannot format ${model.uri.path}: ${errorMessage(error)}`);
