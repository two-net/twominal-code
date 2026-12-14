// The "Import from VS Code" editor tab, which is also the first-run setup:
// choose where to import from and what, then see what was brought over. The
// first run asks about Vim mode, too, with or without a VS Code to import from.

import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { errorMessage, type ImportSource } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { notifications } from "../notifications/notifications";
import { Codicon } from "../ui/labels";
import { tildify } from "../ui/paths";
import { product } from "../product";
import { VIM_ENABLED, vimWanted } from "../vim/vimMode";
import { findImportSources, importFrom, importSources, itemCount, type ImportItem, type ImportReport } from "./vscodeImport";

/** The tab was opened by the first run, so it offers Skip and asks about Vim mode. */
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
  const [vim, setVim] = useState(vimWanted.peek());

  useEffect(() => {
    if (importSources.peek() === undefined) void findImportSources();
  }, []);

  const source = sources?.find((s) => s.id === sourceId) ?? sources?.[0];
  const chosen = source ? ITEMS.filter(({ item }) => itemCount(source, item) > 0 && !unchecked.has(item)).map((i) => i.item) : [];

  const decide = () => {
    firstRunDecided.value = true;
  };
  const applyVim = async () => {
    if (!firstRun || vim === vimWanted.peek()) return;
    await configuration.update(VIM_ENABLED, vim || undefined).catch((err) => notifications.error(`Cannot change Vim mode: ${errorMessage(err)}`));
  };
  const runImport = async () => {
    if (!source || !chosen.length) return;
    setBusy(true);
    try {
      setReports(await importFrom(source, chosen));
      await applyVim();
    } finally {
      setBusy(false);
      decide();
    }
  };
  const skip = async () => {
    await applyVim();
    decide();
    onClose();
  };
  const editing = firstRun && (
    <fieldset class="import-items">
      <legend>Editing</legend>
      <label class="import-choice">
        <input type="checkbox" checked={vim} onChange={(e) => setVim((e.currentTarget as HTMLInputElement).checked)} />
        <span class="import-choice-label">Vim mode</span>
        <span class="import-choice-detail">Vim's modes and keys in the editor and in lists</span>
      </label>
    </fieldset>
  );

  return (
    <div class="import-editor" tabIndex={-1}>
      <div class="import-content">
        <h1>{firstRun ? `Welcome to ${product.name}` : "Import from VS Code"}</h1>
        <p class="import-lead">
          {firstRun && !sources?.length ? (
            "Choose how you want to edit. You can change it later in the settings."
          ) : (
            <>
              {firstRun
                ? "Bring your settings, keyboard shortcuts and snippets over from VS Code, so the editor works the way you are used to."
                : "Bring your settings, keyboard shortcuts and snippets over from VS Code."}{" "}
              Nothing in VS Code is changed, and anything you have already set here is kept.
            </>
          )}
        </p>

        {sources === undefined && (
          <p class="import-muted" role="status">
            Looking for VS Code…
          </p>
        )}

        {sources !== undefined && sources.length === 0 && (
          <div class="import-none">
            {editing}
            <p>VS Code, VS Code Insiders and VSCodium were not found on this computer, or they have no settings, keyboard shortcuts or snippets to import.</p>
            <div class="import-actions">
              <button class="button" onClick={() => void skip()} data-autofocus>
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
            {editing}
            <p class="import-muted">Extensions and themes are not imported. Install them in the Extensions view.</p>
            <div class="import-actions">
              <button class="button" type="submit" disabled={busy || !chosen.length} data-autofocus>
                {busy ? "Importing…" : "Import"}
              </button>
              {firstRun && (
                <button class="button secondary" type="button" disabled={busy} onClick={() => void skip()}>
                  Skip
                </button>
              )}
            </div>
            {firstRun && <p class="import-muted">You can import later with Import Settings from VS Code... in the Command Palette.</p>}
          </form>
        )}

        {reports && (
          <div class="import-done" role="status">
            <h2>{reports.some((r) => r.failed) ? "Imported, with problems" : "Imported"}</h2>
            <ul class="import-reports" role="list">
              {reports.map((r) => (
                <li key={r.item} class={r.failed ? "failed" : ""}>
                  <Codicon name={r.failed ? "error" : "check"} aria-label={r.failed ? "Failed" : "Done"} />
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
