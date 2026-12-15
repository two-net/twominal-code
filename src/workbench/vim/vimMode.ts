// Whether Vim mode is on (SRS VIM-1), and its settings. Other features read
// `vimActive` to decide what a key means to them; the Vim engine itself is
// loaded only when it turns true.

import { computed, signal } from "@preact/signals";
import { t } from "../../base/l10n";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";

export const VIM_ENABLED = "twominal.vim.enabled";
export const VIM_CLIPBOARD = "twominal.vim.useSystemClipboard";
export const VIM_LEADER = "twominal.vim.leader";
export const VIM_KEYMAP = "twominal.vim.keymap";
export const VIM_TIMEOUT = "twominal.vim.timeout";
export const VIM_HANDLE_KEYS = "twominal.vim.handleKeys";

registerSettings(
  [
    {
      key: VIM_ENABLED,
      type: "boolean" as const,
      // On for the keyboard-first; the first run lets you turn it off (A3).
      default: true,
      description: t("Edit with Vim's modes and keys. Lists, the explorer and the palettes take Vim's keys for moving, too."),
    },
    {
      key: VIM_CLIPBOARD,
      type: "boolean" as const,
      default: false,
      description: t("Yank to and put from the system clipboard when no register is named. The `+` and `*` registers are the system clipboard either way."),
    },
    {
      key: VIM_LEADER,
      type: "string" as const,
      default: "\\",
      description: t("The key that `<leader>` stands for in `twominal.vim.keymap`, e.g. `<Space>` or `,`."),
    },
    {
      key: VIM_KEYMAP,
      type: "object" as const,
      default: {},
      description:
        t('Key mappings for each mode: `normal`, `visual`, `operatorPending` and `insert`. A key maps to the keys to press instead (`"<leader>w": ":w<CR>"`), to a command or a list of them (`{"command": "workbench.action.quickOpen"}`), or to `null` to take a default mapping away.'),
    },
    {
      key: VIM_TIMEOUT,
      type: "integer" as const,
      default: 1000,
      minimum: 0,
      maximum: 10_000,
      description: t("How many milliseconds to wait for the next key when the keys so far are a mapping and the start of a longer one."),
    },
    {
      key: VIM_HANDLE_KEYS,
      type: "object" as const,
      default: {},
      description: t('Which Ctrl keys Vim mode takes. `{"<C-f>": false}` leaves Ctrl+F to the workbench, `true` gives a key to Vim.'),
    },
    // A matter of the person. A workspace must not choose the commands that
    // keys run, so none of these can be set in workspace settings.
  ].map((s) => ({ ...s, scope: "application" as const, category: t("Text Editor › Vim") })),
);

/** The Vim extension that is enabled, whose place the built-in mode must not take (VIM-11). */
export const suspendedBy = signal<{ id: string; name: string } | undefined>(undefined);

const setting = computed(() => {
  void configuration.version.value; // re-read on every settings change
  return configuration.get<unknown>(VIM_ENABLED) === true;
});

/** The user wants Vim mode, whether or not an extension has taken its place. */
export const vimWanted = setting;
/** Vim mode is on. */
export const vimActive = computed(() => setting.value && !suspendedBy.value);

/** What `twominal.vim.handleKeys` says about a key such as `<C-f>`; undefined if nothing. */
export function handlesKey(key: string): boolean | undefined {
  const value = configuration.get<Record<string, unknown> | undefined>(VIM_HANDLE_KEYS);
  if (typeof value !== "object" || value === null) return undefined;
  const wanted = key.toLowerCase();
  for (const [name, handled] of Object.entries(value)) {
    if (typeof handled === "boolean" && name.toLowerCase() === wanted) return handled;
  }
  return undefined;
}
