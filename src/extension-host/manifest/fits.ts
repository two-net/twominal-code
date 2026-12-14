// Whether an extension can be installed and run here, and if not, why
// (SRS EXT-4, EXT-12).

import { list, t } from "../../base/l10n";
import { compareVersions, engineProblem } from "./engine";
import known from "./incompatible.json";
import { extensionKey, type ExtensionManifest } from "./manifest";

export interface Incompatible {
  id: string;
  name: string;
  reason: keyof typeof REASONS;
  /** Extensions that do something similar. */
  instead: readonly string[];
}

export const REASONS = {
  license: t("Microsoft's license allows it only in Microsoft's own products."),
  remote: t("Working on another computer or in a container is not possible in this app."),
  unstable: t("It needs unstable parts of the extension API, which VS Code gives only to a few extensions."),
  maker: t("Its maker allows it only in an editor of their own."),
  inside: t("It loads a part of VS Code's own program, which this app does not have."),
};

export const INCOMPATIBLE: readonly Incompatible[] = known.extensions as Incompatible[];
const byKey = new Map(INCOMPATIBLE.map((entry) => [extensionKey(entry.id), entry]));

/** Why an extension that is known not to work does not, or undefined. */
export function knownProblem(id: string): string | undefined {
  const entry = byKey.get(extensionKey(id));
  if (!entry) return undefined;
  const instead = entry.instead.length ? t("You could use {0} instead.", list(entry.instead, "disjunction")) : "";
  return `${REASONS[entry.reason]} ${instead}`.trim();
}

/** Why an extension cannot run here, or undefined if it can. */
export function problemWith(id: string, manifest: ExtensionManifest): string | undefined {
  return (
    knownProblem(id) ??
    engineProblem(manifest.engine) ??
    (manifest.browser && !manifest.main ? t("It is made for VS Code in a browser only, and has no program for the desktop.") : undefined)
  );
}

export interface Candidate {
  version: string;
  engine: string;
  preRelease: boolean;
}

/** The newest version that fits. One that is not final only counts if it is wanted, or if there is no other. */
export function newestThatFits<T extends Candidate>(versions: readonly T[], preRelease: boolean): T | undefined {
  const fitting = versions.filter((v) => !engineProblem(v.engine)).sort((a, b) => compareVersions(b.version, a.version));
  return (preRelease ? undefined : fitting.find((v) => !v.preRelease)) ?? fitting[0];
}
