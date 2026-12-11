// The "Import from VS Code" editor tab, which is also the first-run setup:
// choose where to import from and what, then see what was brought over.

import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import type { ImportSource } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { tildify } from "../ui/paths";
import { product } from "../product";
import { findImportSources, importFrom, importSources, itemCount, type ImportItem, type ImportReport } from "./vscodeImport";

/** The tab was opened by the first run, so it offers Skip. */
export const firstRunPending = signal(false);
/** The user imported or skipped. */
export const firstRunDecided = signal(false);

const ITEMS: { item: ImportItem; label: string; detail: (s: ImportSource) => string }[] = [
  { item: "settings", label: "Settings", detail: () => "settings.json" },
  { item: "keybindings", label: "Keyboard Shortcuts", detail: () => "keybindings.json" },
  { item: "snippets", label: "Snippets", detail: (s) => (s.snippets.length === 1 ? "1 file" : `${s.snippets.length} files`) },
];

export function ImportEditor({ onClose }: { onClose: () => void }) {
  const sources = importSources.value;
  const firstRun = firstRunPending.value;
  const [sourceId, setSourceId] = useState<string | undefined>(undefined);
  const [unchecked, setUnchecked] = useState<ReadonlySet<ImportItem>>(new Set());
  const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<ImportReport[] | undefined>(undefined);

  useEffect(() => {
    if (importSources.peek() === undefined) void findImportSources();
  }, []);

  const source = sources?.find((s) => s.id === sourceId) ?? sources?.[0];
  const chosen = source ? ITEMS.filter(({ item }) => itemCount(source, item) > 0 && !unchecked.has(item)).map((i) => i.item) : [];

  const decide = () => {
    firstRunDecided.value = true;
  };
  const runImport = async () => {
    if (!source || !chosen.length) return;
    setBusy(true);
    try {
      setReports(await importFrom(source, chosen));
    } finally {
      setBusy(false);
      decide();
    }
  };
  const skip = () => {
    decide();
    onClose();
  };

  return (
    <div class="import-editor" tabIndex={-1}>
      <div class="import-content">
        <h1>{firstRun ? `Welcome to ${product.name}` : "Import from VS Code"}</h1>
        <p class="import-lead">
          {firstRun
            ? "Bring your settings, keyboard shortcuts and snippets over from VS Code, so the editor works the way you are used to."
            : "Bring your settings, keyboard shortcuts and snippets over from VS Code."}{" "}
          Nothing in VS Code is changed, and anything you have already set here is kept.
        </p>

        {sources === undefined && <p class="import-muted">Looking for VS Code…</p>}

        {sources !== undefined && sources.length === 0 && (
          <div class="import-none">
            <p>VS Code, VS Code Insiders and VSCodium were not found on this computer, or they have no settings, keyboard shortcuts or snippets to import.</p>
            <div class="import-actions">
              <button class="button" onClick={skip}>
                {firstRun ? "Continue" : "Close"}
              </button>
            </div>
          </div>
        )}

        {source && !reports && (
          <form
            class="import-form"
            onSubmit={(e) => {
              e.preventDefault();
              void runImport();
            }}
          >
            {sources!.length > 1 && (
              <fieldset class="import-sources">
                <legend>Import from</legend>
                {sources!.map((s) => (
                  <label key={s.id} class="import-choice">
                    <input type="radio" name="import-source" checked={s.id === source.id} onChange={() => setSourceId(s.id)} />
                    <span class="import-choice-label">{s.name}</span>
                    <span class="import-choice-detail">{tildify(s.userDir)}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {sources!.length === 1 && (
              <p class="import-from">
                From <strong>{source.name}</strong> <span class="import-choice-detail">{tildify(source.userDir)}</span>
              </p>
            )}
            <fieldset class="import-items">
              <legend>What to import</legend>
              {ITEMS.map(({ item, label, detail }) => {
                const available = itemCount(source, item) > 0;
                return (
                  <label key={item} class={`import-choice${available ? "" : " disabled"}`}>
                    <input
                      type="checkbox"
                      disabled={!available}
                      checked={available && !unchecked.has(item)}
                      onChange={(e) => {
                        const next = new Set(unchecked);
                        if ((e.currentTarget as HTMLInputElement).checked) next.delete(item);
                        else next.add(item);
                        setUnchecked(next);
                      }}
                    />
                    <span class="import-choice-label">{label}</span>
                    <span class="import-choice-detail">{available ? detail(source) : "none"}</span>
                  </label>
                );
              })}
            </fieldset>
            <p class="import-muted">Extensions and themes are not imported: Twominal Code cannot run VS Code extensions yet.</p>
            <div class="import-actions">
              <button class="button" type="submit" disabled={busy || !chosen.length} data-autofocus>
                {busy ? "Importing…" : "Import"}
              </button>
              {firstRun && (
                <button class="button secondary" type="button" disabled={busy} onClick={skip}>
                  Skip
                </button>
              )}
            </div>
            {firstRun && <p class="import-muted">You can import later with Import Settings from VS Code... in the Command Palette.</p>}
          </form>
        )}

        {reports && (
          <div class="import-done">
            <h2>{reports.some((r) => r.failed) ? "Imported, with problems" : "Imported"}</h2>
            <ul class="import-reports">
              {reports.map((r) => (
                <li key={r.item} class={r.failed ? "failed" : ""}>
                  <span class={`codicon codicon-${r.failed ? "error" : "check"}`} aria-hidden="true" />
                  <span class="import-choice-label">{r.label}</span>
                  <span>{r.text}</span>
                </li>
              ))}
            </ul>
            <div class="import-actions">
              <button class="button" onClick={onClose}>
                Close
              </button>
              {reports.some((r) => r.item === "settings" && !r.failed) && (
                <button class="button secondary" onClick={() => void executeCommand("workbench.action.openSettings")}>
                  Open Settings
                </button>
              )}
              {reports.some((r) => r.item === "keybindings" && !r.failed) && (
                <button class="button secondary" onClick={() => void executeCommand("workbench.action.openGlobalKeybindings")}>
                  Open Keyboard Shortcuts
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
