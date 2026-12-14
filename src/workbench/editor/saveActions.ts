// What is done to a text before it is saved, if the settings say so: the
// fixes of `editor.codeActionsOnSave`, and then formatting. The save waits
// for them, but not for ever.

import { HierarchicalKind } from "monaco-editor/base/common/hierarchicalKind";
import { applyCodeAction, getCodeActions } from "monaco-editor/editor/contrib/codeAction/browser/codeAction";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IInstantiationService } from "monaco-editor/platform/instantiation/common/instantiation";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { languageFeatures } from "../../editor-core/languageFeatures";
import { monaco } from "../../editor-core/monaco";
import { setSaveActions, type SaveReason } from "../../editor-core/saveFlow";
import { errorMessage } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { formatFailed, formatQuietly } from "./formatting";

type Model = monaco.editor.ITextModel;

const ACTIONS_LIMIT = 10_000;
const FORMAT_LIMIT = 5_000;
/** An extension that always finds one more to do does not keep the file from being saved. */
const MOST_ACTIONS = 20;
const FIX_ALL = new HierarchicalKind("source.fixAll");

/** The setting's form: a list of kinds, or when each kind is wanted. */
type OnSave = readonly string[] | Readonly<Record<string, unknown>>;

/** The kinds of fixes that a save asks for, in their order, and those it must not. */
export function kindsOnSave(setting: OnSave, reason: SaveReason): { include: HierarchicalKind[]; exclude: HierarchicalKind[] } {
  // Who writes goes on writing.
  if (reason === "delay") return { include: [], exclude: [] };
  if (Array.isArray(setting)) return { include: reason === "explicit" ? setting.map((kind: string) => new HierarchicalKind(kind)) : [], exclude: [] };
  const entries = Object.entries(setting).map(([kind, when]) => ({ kind: new HierarchicalKind(kind), when: when === true ? "explicit" : when === false ? "never" : when }));
  const wanted = entries.filter(({ when }) => when === "always" || (when === "explicit" && reason === "explicit")).map(({ kind }) => kind);
  // What is part of another one is done with it.
  const include = wanted.filter((kind) => !wanted.some((other) => other !== kind && other.contains(kind)));
  return {
    include: [...include.filter((kind) => FIX_ALL.contains(kind)), ...include.filter((kind) => !FIX_ALL.contains(kind))],
    exclude: entries.filter(({ when }) => when === "never").map(({ kind }) => kind),
  };
}

/** Nobody has asked for a menu of them. */
const AUTOMATIC = 2;

/** Does all there is of one kind. Each fix moves the others, so they are asked for again after it. */
async function fix(model: Model, include: HierarchicalKind, excludes: HierarchicalKind[], token: monaco.CancellationToken): Promise<void> {
  const { codeActionProvider } = languageFeatures();
  const done = new Set<string>();
  for (let i = 0; i < MOST_ACTIONS && !token.isCancellationRequested; i++) {
    const trigger = { type: AUTOMATIC, triggerAction: "onSave", filter: { include, excludes, includeSourceActions: true } };
    const found = await getCodeActions(codeActionProvider, model, model.getFullModelRange(), trigger, { report: () => undefined }, token);
    try {
      const left = found.validActions.filter(({ action }) => !done.has(`${action.kind} ${action.title}`));
      const next = left[0];
      if (!next || token.isCancellationRequested) return;
      done.add(`${next.action.kind} ${next.action.title}`);
      await StandaloneServices.get(IInstantiationService).invokeFunction(applyCodeAction, next, "onSave", {}, token);
      if (left.length === 1) return;
    } finally {
      found.dispose();
    }
  }
}

/** Runs something that can be given up. It says in the status bar what a save waits for. */
async function limited(limit: number, doing: string, run: (token: monaco.CancellationToken) => Promise<void>): Promise<void> {
  const source = new monaco.CancellationTokenSource();
  let hide: (() => void) | undefined;
  const slow = setTimeout(() => (hide = notifications.status(doing)), 500);
  let giveUp: ReturnType<typeof setTimeout>;
  const late = new Promise<void>((done) => {
    giveUp = setTimeout(() => {
      mainLog.warn(`${doing} took too long. The file was saved without it.`);
      source.cancel();
      done();
    }, limit);
  });
  try {
    await Promise.race([run(source.token), late]);
  } finally {
    clearTimeout(slow);
    clearTimeout(giveUp!);
    hide?.();
    source.dispose();
  }
}

export async function runSaveActions(model: Model, path: string | undefined, reason: SaveReason): Promise<void> {
  const scope = { resource: path, language: model.getLanguageId() };
  const name = (path && basename(path)) ?? t("the file");
  const { include, exclude } = kindsOnSave(settingValue<OnSave>("editor.codeActionsOnSave", {}, scope), reason);
  if (include.length && languageFeatures().codeActionProvider.has(model)) {
    await limited(ACTIONS_LIMIT, t("Getting code actions for {0}", name), async (token) => {
      for (const kind of include) await fix(model, kind, exclude, token);
    }).catch((error) => mainLog.warn(`The code actions on save failed: ${errorMessage(error)}`));
  }
  if (model.isDisposed() || reason === "delay" || !settingValue("editor.formatOnSave", false, scope)) return;
  await limited(FORMAT_LIMIT, t("Formatting {0}", name), (token) => formatQuietly(model, token)).catch((error) => formatFailed(model, error));
}

export function startSaveActions(): void {
  setSaveActions(runSaveActions);
}
