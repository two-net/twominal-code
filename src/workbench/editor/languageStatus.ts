// What extensions say about the language of the text in front (SRS EXT-6):
// which version of a tool they use, or that something is wrong. One item of
// the status bar stands for all of them, and lists them on a click.

import { computed, effect, signal } from "@preact/signals";
import { LanguageFeatureRegistry } from "monaco-editor/editor/common/languageFeatureRegistry";
import type { Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import type { monaco } from "../../editor-core/monaco";
import { executeCommand, registerCommand } from "../commands";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { activeEditorTick } from "./activeEditor";
import { editors } from "./editors";

export interface LanguageStatus {
  /** What it is about, such as "TypeScript Version". */
  name?: string;
  selector: monaco.languages.LanguageSelector;
  /** 0 is information, 1 a warning, 2 an error. */
  severity: number;
  /** May hold icons, as `$(check)`. */
  text: string;
  detail?: string;
  busy: boolean;
  command?: { id: string; title: string; tooltip?: string; arguments?: unknown[] };
}

const ITEM = "status.languageStatus";
const SHOW = "workbench.action.showLanguageStatus";
const registry = new LanguageFeatureRegistry<LanguageStatus>();
const registered = new Map<string, Disposable>();
const version = signal(0);

export const languageStatus = {
  /** Adds one, replaces it, or takes it away. */
  set(id: string, status: LanguageStatus | undefined): void {
    registered.get(id)?.dispose();
    registered.delete(id);
    if (status) registered.set(id, registry.register(status.selector, status));
    version.value++;
  },
};

/** Those for the text in front, the worst first. */
const current = computed((): LanguageStatus[] => {
  void version.value;
  void activeEditorTick.value;
  void editors.activeEntry.value;
  const model = editors.activeCodeEditor()?.getModel();
  return model ? registry.ordered(model).sort((a, b) => b.severity - a.severity) : [];
});

const iconOf = ({ busy, severity }: LanguageStatus) => (busy ? "loading~spin" : (["info", "warning", "error"][severity] ?? "info"));
const withoutIcons = (text: string) => text.replace(/\$\([a-z0-9~-]+\)\s?/gi, "").trim();

export function startLanguageStatus(): void {
  effect(() => {
    const all = current.value;
    if (!all.length) return removeStatusbarItem(ITEM);
    const { severity } = all[0];
    const busy = all.some((one) => one.busy);
    setStatusbarItem({
      id: ITEM,
      name: t("Language Status"),
      text: `$(${busy ? "loading~spin" : severity ? iconOf({ ...all[0], busy: false }) : "bracket"})`,
      label: t("Language status: {0}", all.map(({ text }) => withoutIcons(text)).join(", ")),
      tooltip: all.map(({ name, text, detail }) => [name, withoutIcons(text), detail].filter(Boolean).join(": ")).join("\n"),
      kind: (["standard", "warning", "error"] as const)[severity],
      command: SHOW,
      alignment: "right",
      // Beside the language.
      priority: 100.1,
    });
  });
  registerCommand({
    id: SHOW,
    title: t("Show Language Status"),
    run: async () => {
      const items = current.peek().map((status): QuickPickItem & { status: LanguageStatus } => ({
        label: withoutIcons(status.text) || status.name || "",
        description: status.name,
        detail: [status.detail, status.command?.title].filter(Boolean).join(" • ") || undefined,
        icon: status.busy ? "loading" : iconOf(status),
        status,
      }));
      const chosen = items.length ? await quickInput.pick(items, { placeholder: t("Choose one to act on it") }) : undefined;
      const command = chosen?.status.command;
      if (command) await executeCommand(command.id, ...(command.arguments ?? []));
    },
  });
}
