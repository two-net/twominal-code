// The setting for the language of the interface (SRS ACC-5). Rust reads it
// before the first window (src-tauri/src/platform/l10n.rs).

import { languages, t } from "../../base/l10n";
import { registerSettings } from "../config/schema";

/** "Deutsch", as those who speak it look for it. */
function ownName(tag: string): string {
  try {
    const name = new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag;
    return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    return tag;
  }
}

/** `available`: those that there are texts for, besides English. */
export function registerLanguageSetting(available: readonly string[] = languages): void {
  registerSettings([
    {
      key: "twominal.language",
      type: "string",
      enum: ["system", "en", ...available],
      enumLabels: [t("System"), ...["en", ...available].map(ownName)],
      default: "system",
      description: t('The language of the interface. "system" is the first one that the system is set to and that there is here.'),
      scope: "application",
      requiresRestart: true,
      // With one language there is nothing to choose.
      hidden: !available.length,
      category: t("Workbench › Appearance"),
    },
  ]);
}

registerLanguageSetting();
