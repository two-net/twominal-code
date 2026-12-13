// The Extensions view: a search box over the registry, and without a search
// what is installed and what this workspace recommends (SRS EXT-2, WB-12).

import { batch, signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { offText } from "../../extension-host/client/catalog";
import { knownProblem } from "../../extension-host/manifest/fits";
import { extensionKey } from "../../extension-host/manifest/manifest";
import { errorMessage, extensionsSearch, type RegistryExtension } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { product } from "../product";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { workspaceFile, workspaceFolders } from "../workspace";
import { RestartNote } from "./host/RunningExtensions";
import { openExtensionPage } from "./extensionPages";
import { checkingUpdates, extensionCatalog, installAnotherVersion, installErrors, installExtension, installFromVsix, removeExtension, setEnabled, switchPreRelease, updateAll, updateExtension } from "./extensionsService";
import { iconOf } from "./pictures";
import { recommendations } from "./recommendations";
import { CATEGORIES, parseQuery, shortCount, withPart } from "./searchQuery";

const PAGE = 30;
const ROW = ".extensions-row-open";

export const searchText = signal("");
const found = signal<readonly RegistryExtension[]>([]);
const total = signal(0);
const searching = signal(false);
const searchError = signal<string | undefined>(undefined);
/** Counts the searches: only the last one's answer is shown. */
let current = 0;

/** The registry has no question for several ids: each is one. */
const MOST_NAMED = 30;
async function findNamed(id: string): Promise<RegistryExtension | undefined> {
  const { extensions } = await extensionsSearch(id, { sort: "relevance", offset: 0, size: 5 });
  return extensions.find((one) => extensionKey(one.id) === extensionKey(id));
}

async function search(more = false): Promise<void> {
  const { text, ids, filter, category, sort } = parseQuery(searchText.peek());
  const own = ++current;
  if (filter || (!text && !ids.length && !category && !sort)) {
    batch(() => {
      found.value = [];
      searching.value = false;
      searchError.value = undefined;
    });
    return;
  }
  searching.value = true;
  try {
    if (ids.length) {
      const named = await Promise.all(ids.slice(0, MOST_NAMED).map(findNamed));
      if (own !== current) return;
      batch(() => {
        found.value = named.filter((one) => one !== undefined);
        total.value = found.value.length;
        searchError.value = undefined;
      });
      return;
    }
    const offset = more ? found.peek().length : 0;
    const result = await extensionsSearch(text, { category, sort: sort ?? (text ? "relevance" : "downloadCount"), offset, size: PAGE });
    if (own !== current) return;
    batch(() => {
      const known = new Set(more ? found.peek().map((f) => f.id) : []);
      found.value = [...(more ? found.peek() : []), ...result.extensions.filter((f) => !known.has(f.id))];
      // A page that brings nothing new is the last one, whatever the count says.
      total.value = result.extensions.length ? result.total : found.value.length;
      searchError.value = undefined;
    });
  } catch (error) {
    if (own === current) searchError.value = errorMessage(error);
  } finally {
    if (own === current) searching.value = false;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
export function searchExtensions(text: string, now = false): void {
  searchText.value = text;
  clearTimeout(timer);
  if (now) void search();
  else timer = setTimeout(() => void search(), 300);
}

export function focusExtensionSearch(): void {
  document.querySelector<HTMLInputElement>(".extensions-search input")?.focus();
}

/** Names and icons of recommended extensions, by id in lower case. */
const looked = signal<ReadonlyMap<string, RegistryExtension>>(new Map());
const asked = new Set<string>();

/** Looks up the recommended ones, while the view is open. */
async function lookUp(ids: readonly string[]): Promise<void> {
  for (const id of ids.slice(0, MOST_NAMED)) {
    const key = extensionKey(id);
    if (asked.has(key) || extensionCatalog.entry(id)) continue;
    asked.add(key);
    try {
      const one = await findNamed(id);
      if (one) looked.value = new Map(looked.peek()).set(key, one);
    } catch {
      // Without a network, another time.
      return void asked.delete(key);
    }
  }
}

// ---- Actions ----

/** What can be done with an installed extension. */
export function extensionMenu(entry: ExtensionEntry): ContextMenuItem[] {
  const { off } = entry;
  const usable = off?.kind !== "problem" && off?.kind !== "safeMode";
  const on = !off || off.kind === "dependency" || off.kind === "untrusted";
  const workspace = workspaceFolders.peek().length > 0;
  const registry = entry.installed.source.kind === "registry";
  const { preRelease } = entry.installed;
  return [
    ...(entry.update ? [{ label: `Update to ${entry.update}`, run: () => void updateExtension(entry) }, "-" as const] : []),
    { label: "Enable", enabled: usable && (!on || off?.kind === "dependency"), run: () => void setEnabled(entry, true, "everywhere") },
    { label: "Enable (Workspace)", enabled: usable && !on && workspace, run: () => void setEnabled(entry, true, "workspace") },
    { label: "Disable", enabled: usable && on, run: () => void setEnabled(entry, false, "everywhere") },
    { label: "Disable (Workspace)", enabled: usable && on && workspace, run: () => void setEnabled(entry, false, "workspace") },
    "-",
    { label: "Install Another Version…", enabled: registry, run: () => void installAnotherVersion(entry.id) },
    { label: preRelease ? "Switch to Release Version" : "Switch to Pre-Release Version", enabled: registry, run: () => void switchPreRelease(entry, !preRelease) },
    { label: "Copy Extension ID", run: () => void executeCommand("workbench.extensions.action.copyExtensionId", entry.id) },
    "-",
    { label: "Uninstall", enabled: !entry.builtin, run: () => void removeExtension(entry) },
  ];
}

/** The buttons of an extension, in a row of the list and on its page. */
export function ExtensionActions({ id, name, large }: { id: string; name: string; large?: boolean }) {
  const key = extensionKey(id);
  const state = extensionCatalog.installing.value.get(key);
  const entry = extensionCatalog.entries.value.find((e) => e.key === key);
  if (state) {
    return (
      <div class="extensions-progress" role="status">
        <span>{state.text}</span>
        <progress max={1} value={state.progress} aria-label={`Installing ${name}`} />
      </div>
    );
  }
  if (!entry) {
    return (
      <button type="button" class="button" disabled={!!knownProblem(id)} aria-label={`Install ${name}`} onClick={() => void installExtension(id)}>
        Install
      </button>
    );
  }
  const kind = entry.off?.kind;
  return (
    <>
      {entry.update && (
        <button type="button" class="button" title={`Update to version ${entry.update}`} aria-label={`Update ${name}`} onClick={() => void updateExtension(entry)}>
          Update
        </button>
      )}
      {(kind === "everywhere" || kind === "workspace") && (
        <button type="button" class="button secondary" aria-label={`Enable ${name}`} onClick={() => void setEnabled(entry, true, kind)}>
          Enable
        </button>
      )}
      {large && (!kind || kind === "dependency" || kind === "untrusted") && (
        <button type="button" class="button secondary" onClick={() => void setEnabled(entry, false, "everywhere")}>
          Disable
        </button>
      )}
      {large && !entry.builtin && (
        <button type="button" class="button secondary" onClick={() => void removeExtension(entry)}>
          Uninstall
        </button>
      )}
      <button type="button" class="action-button" title="Manage" aria-label={`Manage ${name}`} aria-haspopup="menu" onClick={() => void showContextMenu(extensionMenu(entry))}>
        <Codicon name="gear" />
      </button>
    </>
  );
}

// ---- Rows ----

interface Row {
  id: string;
  name: string;
  publisher: string;
  description: string;
  entry?: ExtensionEntry;
  found?: RegistryExtension;
  sources?: string;
}

const ofEntry = (entry: ExtensionEntry): Row => ({ id: entry.id, name: entry.name, publisher: entry.manifest?.publisher ?? entry.id.split(".")[0], description: entry.manifest?.description ?? "", entry });

function ofFound(one: RegistryExtension): Row {
  return { id: one.id, name: one.name, publisher: one.publisher, description: one.description, found: one, entry: extensionCatalog.entries.value.find((e) => e.key === extensionKey(one.id)) };
}

function ExtensionRow({ row }: { row: Row }) {
  const { id, name, entry, found: one } = row;
  const icon = iconOf(entry, one?.icon).value;
  const off = offText(entry?.off);
  const problem = entry ? "" : knownProblem(id);
  const error = installErrors.value.get(extensionKey(id));
  return (
    <li class={`extensions-row${entry?.off ? " extensions-off" : ""}`} onContextMenu={(e) => (e.preventDefault(), entry && void showContextMenu(extensionMenu(entry)))}>
      <button type="button" class="extensions-row-open" title={`${name} (${id})`} onClick={() => openExtensionPage(id, true, name)} onDblClick={() => openExtensionPage(id, false, name)}>
        {icon ? <img class="extensions-icon" src={icon} alt="" /> : <Codicon name="extensions" class="extensions-icon" />}
        <span class="extensions-text">
          <span class="extensions-name">{name}</span>
          {row.description && <span class="extensions-description">{row.description}</span>}
          <span class="extensions-publisher">
            {row.publisher}
            {one?.verified && <Codicon name="verified-filled" title="The registry has verified this publisher" aria-label="Verified publisher" />}
            {one && !!one.downloads && (
              <span title={`${one.downloads.toLocaleString()} installs`}>
                <Codicon name="cloud-download" /> {shortCount(one.downloads)}
              </span>
            )}
            {one?.rating != null && (
              <span title={`Rated ${one.rating.toFixed(1)} of 5`}>
                <Codicon name="star-full" /> {one.rating.toFixed(1)}
              </span>
            )}
            {row.sources && <span>{row.sources}</span>}
          </span>
          {one?.deprecated && <span class="extensions-state">Deprecated by its publisher.</span>}
          {(off || problem) && <span class="extensions-state">{off || problem}</span>}
        </span>
      </button>
      <div class="extensions-actions">
        <ExtensionActions id={id} name={name} />
      </div>
      {error && (
        <div class="extensions-error" role="alert">
          {error}
        </div>
      )}
    </li>
  );
}

function Section({ title, rows, empty }: { title: string; rows: readonly Row[]; empty?: string }) {
  if (!rows.length && !empty) return null;
  return (
    <section aria-label={title}>
      <h3 class="extensions-section-title">
        {title}
        {!!rows.length && <span class="extensions-count">{rows.length}</span>}
      </h3>
      {rows.length ? (
        <ul class="extensions-list" aria-label={title} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ROW)}>
          {rows.map((row) => (
            <ExtensionRow key={row.id} row={row} />
          ))}
        </ul>
      ) : (
        <p class="extensions-empty">{empty}</p>
      )}
    </section>
  );
}

// ---- The view ----

const matching = (text: string) => {
  const words = text.toLowerCase().split(" ").filter(Boolean);
  return (entry: ExtensionEntry) => {
    const all = `${entry.id} ${entry.name} ${entry.manifest?.description ?? ""}`.toLowerCase();
    return words.every((word) => all.includes(word));
  };
};

export function ExtensionsView() {
  const box = useRef<HTMLInputElement>(null);
  const query = parseQuery(searchText.value);
  // Those that come with the app are shown only if asked for.
  const entries = extensionCatalog.entries.value.filter((entry) => entry.builtin === (query.filter === "builtin") || (query.filter === "disabled" && entry.off));
  const recommended = recommendations.value;
  useEffect(() => void lookUp(recommended.map((r) => r.id)), [recommended]);
  const own = query.filter ? entries.filter(matching([query.text, ...query.ids].join(" "))) : entries;
  const multiRoot = workspaceFolders.value.length > 1 || !!workspaceFile();
  const recommendedRows = recommended
    .filter((r) => !entries.some((entry) => entry.key === extensionKey(r.id)) || query.filter === "recommended")
    .map((r): Row => {
      const one = looked.value.get(extensionKey(r.id));
      const entry = entries.find((e) => e.key === extensionKey(r.id));
      const row = entry ? ofEntry(entry) : one ? ofFound(one) : { id: r.id, name: r.id.split(".").slice(1).join("."), publisher: r.id.split(".")[0], description: "" };
      return multiRoot ? { ...row, sources: r.sources.join(", ") } : row;
    });
  const updates = entries.filter((entry) => entry.update);
  const local = {
    installed: { title: "Installed", rows: own },
    builtin: { title: "Built-in", rows: own },
    enabled: { title: "Enabled", rows: own.filter((entry) => !entry.off) },
    disabled: { title: "Disabled", rows: own.filter((entry) => entry.off) },
    updates: { title: "Updates", rows: own.filter((entry) => entry.update) },
  };
  const searches = !query.filter && !!(query.text || query.ids.length || query.category || query.sort);
  return (
    <div class="extensions-view">
      <div class="extensions-search">
        <input
          ref={box}
          class="input"
          type="search"
          placeholder="Search extensions"
          aria-label="Search extensions"
          spellcheck={false}
          value={searchText.value}
          onInput={(e) => searchExtensions(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") searchExtensions(e.currentTarget.value, true);
            else if (e.key === "Escape" && searchText.peek()) (e.preventDefault(), searchExtensions("", true));
            else if (e.key === "ArrowDown") (e.preventDefault(), e.currentTarget.closest(".extensions-view")?.querySelector<HTMLElement>(ROW)?.focus());
          }}
        />
      </div>
      {product.safeMode && <p class="extensions-note">Safe mode: every extension is off. Quit {product.name} and open it again to turn them back on.</p>}
      <RestartNote />
      {searches ? (
        <>
          {searchError.value ? (
            <p class="extensions-note extensions-error" role="alert">
              Cannot search the registry: {searchError.value}
            </p>
          ) : (
            !searching.value && !found.value.length && <p class="extensions-empty">No extension found.</p>
          )}
          {!!found.value.length && (
            <ul class="extensions-list" aria-label="Found extensions" data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ROW)}>
              {found.value.map((one) => (
                <ExtensionRow key={one.id} row={ofFound(one)} />
              ))}
            </ul>
          )}
          {searching.value && (
            <p class="extensions-empty" role="status">
              Searching…
            </p>
          )}
          {!searching.value && !searchError.value && found.value.length < total.value && (
            <button type="button" class="button secondary extensions-more" onClick={() => void search(true)}>
              Show More
            </button>
          )}
        </>
      ) : query.filter === "recommended" ? (
        <Section title="Workspace Recommendations" rows={recommendedRows} empty="This workspace recommends no extensions." />
      ) : query.filter ? (
        <Section title={local[query.filter].title} rows={local[query.filter].rows.map(ofEntry)} empty={query.filter === "updates" ? "Every extension is up to date, as far as the last check showed." : "No extension matches."} />
      ) : (
        <>
          {!!updates.length && (
            <div class="extensions-updates">
              <span>{updates.length === 1 ? "1 extension has an update." : `${updates.length} extensions have updates.`}</span>
              <button type="button" class="button secondary" onClick={() => void updateAll()}>
                {updates.length === 1 ? "Update" : "Update All"}
              </button>
            </div>
          )}
          {extensionCatalog.loaded.value && <Section title="Installed" rows={entries.map(ofEntry)} empty="No extensions are installed. Search for some above." />}
          <Section title="Workspace Recommendations" rows={recommendedRows} />
        </>
      )}
    </div>
  );
}

/** The buttons in the title of the view. */
export function ExtensionsViewActions() {
  const checked = (part: "sort" | "category", value: string | undefined) => parseQuery(searchText.peek())[part] === value;
  const set = (part: "sort" | "category", value: string | undefined) => {
    const text = searchText.peek();
    const filtered = parseQuery(text).filter;
    searchExtensions(withPart(filtered ? "" : text, part, value), true);
  };
  const filter = (): ContextMenuItem[] => [
    { label: "Installed", run: () => searchExtensions("@installed ", true) },
    { label: "Built-in", run: () => searchExtensions("@builtin ", true) },
    { label: "Updates", run: () => searchExtensions("@updates ", true) },
    { label: "Enabled", run: () => searchExtensions("@enabled ", true) },
    { label: "Disabled", run: () => searchExtensions("@disabled ", true) },
    { label: "Recommended", run: () => searchExtensions("@recommended ", true) },
    "-",
    { label: "Sort by Installs", checked: checked("sort", "downloadCount"), run: () => set("sort", "installs") },
    { label: "Sort by Rating", checked: checked("sort", "rating"), run: () => set("sort", "rating") },
    { label: "Sort by Date", checked: checked("sort", "timestamp"), run: () => set("sort", "updatedDate") },
    "-",
    ...CATEGORIES.map((category) => ({ label: category, checked: checked("category", category), run: () => set("category", category) })),
  ];
  const more = (): ContextMenuItem[] => [
    { label: "Check for Extension Updates", enabled: !checkingUpdates.peek(), command: "workbench.extensions.action.checkForUpdates" },
    { label: "Update All Extensions", command: "workbench.extensions.action.updateAllExtensions" },
    "-",
    { label: "Install from VSIX…", run: () => void installFromVsix() },
  ];
  return (
    <>
      <button type="button" class="action-button" title="Filter Extensions…" aria-label="Filter Extensions…" aria-haspopup="menu" onClick={() => void showContextMenu(filter())}>
        <Codicon name="filter" />
      </button>
      <button type="button" class="action-button" title="Views and More Actions…" aria-label="Views and More Actions…" aria-haspopup="menu" onClick={() => void showContextMenu(more())}>
        <Codicon name="ellipsis" />
      </button>
    </>
  );
}

