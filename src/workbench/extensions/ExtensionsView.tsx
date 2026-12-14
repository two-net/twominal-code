// The Extensions view: a search box over the registry, and without a search
// what is installed and what this workspace recommends (SRS EXT-2, WB-12).

import { batch, signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { offText } from "../../extension-host/client/catalog";
import { knownProblem } from "../../extension-host/manifest/fits";
import { extensionKey } from "../../extension-host/manifest/manifest";
import { errorMessage, extensionsSearch, type RegistryExtension } from "../../platform/ipc";
import { useAnnounced } from "../accessibility/useAnnounced";
import { useNetwork } from "../network";
import { product } from "../product";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { workspaceFile, workspaceFolders } from "../workspace";
import { RestartNote } from "./host/RunningExtensions";
import { extensionAction, extensionRows } from "./extensionCommands";
import { openExtensionPage } from "./extensionPages";
import { checkingUpdates, extensionCatalog, installErrors, installExtension, removeExtension, setEnabled, updateAll, updateExtension } from "./extensionsService";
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
export const extensionMenu = (entry: ExtensionEntry): ContextMenuItem[] => [
  ...(entry.update ? [extensionAction("update", entry, t("Update to {0}", entry.update)), "-" as const] : []),
  extensionAction("enable", entry),
  extensionAction("enableHere", entry),
  extensionAction("disable", entry),
  extensionAction("disableHere", entry),
  "-",
  extensionAction("anotherVersion", entry),
  extensionAction("preRelease", entry, entry.installed.preRelease ? t("Switch to Release Version") : t("Switch to Pre-Release Version")),
  extensionAction("copyId", entry),
  "-",
  extensionAction("uninstall", entry),
];

/** The buttons of an extension, in a row of the list and on its page. */
export function ExtensionActions({ id, name, large }: { id: string; name: string; large?: boolean }) {
  const key = extensionKey(id);
  const state = extensionCatalog.installing.value.get(key);
  const entry = extensionCatalog.entries.value.find((e) => e.key === key);
  if (state) {
    return (
      <div class="extensions-progress">
        <span>{state.text}</span>
        <progress max={1} value={state.progress} aria-label={t("Installing {0}", name)} />
      </div>
    );
  }
  if (!entry) {
    return (
      <button type="button" class="button" disabled={!!knownProblem(id)} aria-label={t("Install {0}", name)} onClick={() => void installExtension(id)}>
        {t("Install")}
      </button>
    );
  }
  const kind = entry.off?.kind;
  return (
    <>
      {entry.update && (
        <button type="button" class="button" title={t("Update to version {0}", entry.update)} aria-label={t("Update {0}", name)} onClick={() => void updateExtension(entry)}>
          {t("Update")}
        </button>
      )}
      {(kind === "everywhere" || kind === "workspace") && (
        <button type="button" class="button secondary" aria-label={t("Enable {0}", name)} onClick={() => void setEnabled(entry, true, kind)}>
          {t("Enable")}
        </button>
      )}
      {large && (!kind || kind === "dependency" || kind === "untrusted") && (
        <button type="button" class="button secondary" onClick={() => void setEnabled(entry, false, "everywhere")}>
          {t("Disable")}
        </button>
      )}
      {large && !entry.builtin && (
        <button type="button" class="button secondary" onClick={() => void removeExtension(entry)}>
          {t("Uninstall")}
        </button>
      )}
      <button type="button" class="action-button" title={t("Manage")} aria-label={t("Manage {0}", name)} aria-haspopup="menu" onClick={() => void showContextMenu(extensionMenu(entry))}>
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
    <li ref={extensionRows.row(id)} class={`extensions-row${entry?.off ? " extensions-off" : ""}`} onContextMenu={(e) => (e.preventDefault(), entry && void showContextMenu(extensionMenu(entry)))}>
      <button type="button" class="extensions-row-open" title={`${name} (${id})`} onClick={() => openExtensionPage(id, true, name)} onDblClick={() => openExtensionPage(id, false, name)}>
        {icon ? <img class="extensions-icon" src={icon} alt="" /> : <Codicon name="extensions" class="extensions-icon" />}
        <span class="extensions-text">
          <span class="extensions-name">{name}</span>
          {row.description && <span class="extensions-description">{row.description}</span>}
          <span class="extensions-publisher">
            {row.publisher}
            {one?.verified && <Codicon name="verified-filled" title={t("The registry has verified this publisher")} aria-label={t("Verified publisher")} />}
            {one && !!one.downloads && (
              <span title={t("{0} installs", one.downloads.toLocaleString())}>
                <Codicon name="cloud-download" /> {shortCount(one.downloads)}
              </span>
            )}
            {one?.rating != null && (
              <span title={t("Rated {0} of 5", one.rating.toFixed(1))}>
                <Codicon name="star-full" /> {one.rating.toFixed(1)}
              </span>
            )}
            {row.sources && <span>{row.sources}</span>}
          </span>
          {one?.deprecated && <span class="extensions-state">{t("Deprecated by its publisher.")}</span>}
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
        <ul class="extensions-list" role="list" aria-label={title} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ROW)}>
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

/** Why a search failed. It is made again when there is a network again. */
function SearchProblem({ error }: { error: string }) {
  const offline = useNetwork(false, () => searchExtensions(searchText.peek(), true));
  return (
    <p class={`extensions-note${offline ? "" : " extensions-error"}`} role="alert">
      {offline ? t("You are offline. The registry can be searched when the network is back. Installed extensions go on working.") : t("Cannot search the registry: {0}", error)}
    </p>
  );
}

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
    installed: { title: t("Installed"), rows: own },
    builtin: { title: t("Built-in"), rows: own },
    enabled: { title: t("Enabled"), rows: own.filter((entry) => !entry.off) },
    disabled: { title: t("Disabled"), rows: own.filter((entry) => entry.off) },
    updates: { title: t("Updates"), rows: own.filter((entry) => entry.update) },
  };
  const searches = !query.filter && !!(query.text || query.ids.length || query.category || query.sort);
  useAnnounced(!searches || searching.value || searchError.value ? undefined : !total.value ? t("No extension found") : plural(total.value, "1 extension found", "{0} extensions found"), "extensions search");
  return (
    <div class="extensions-view">
      <div class="extensions-search">
        <input
          ref={box}
          class="input"
          type="search"
          placeholder={t("Search extensions")}
          aria-label={t("Search extensions")}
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
      {product.safeMode && <p class="extensions-note">{t("Safe mode: every extension is off. Quit {0} and open it again to turn them back on.", product.name)}</p>}
      <RestartNote />
      {searches ? (
        <>
          {searchError.value ? (
            <SearchProblem error={searchError.value} />
          ) : (
            !searching.value && !found.value.length && <p class="extensions-empty">{t("No extension found.")}</p>
          )}
          {!!found.value.length && (
            <ul class="extensions-list" role="list" aria-label={t("Found extensions")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ROW)}>
              {found.value.map((one) => (
                <ExtensionRow key={one.id} row={ofFound(one)} />
              ))}
            </ul>
          )}
          {searching.value && (
            <p class="extensions-empty">
              {t("Searching…")}
            </p>
          )}
          {!searching.value && !searchError.value && found.value.length < total.value && (
            <button type="button" class="button secondary extensions-more" onClick={() => void search(true)}>
              {t("Show More")}
            </button>
          )}
        </>
      ) : query.filter === "recommended" ? (
        <Section title={t("Workspace Recommendations")} rows={recommendedRows} empty={t("This workspace recommends no extensions.")} />
      ) : query.filter ? (
        <Section title={local[query.filter].title} rows={local[query.filter].rows.map(ofEntry)} empty={query.filter === "updates" ? t("Every extension is up to date, as far as the last check showed.") : t("No extension matches.")} />
      ) : (
        <>
          {!!updates.length && (
            <div class="extensions-updates">
              <span>{plural(updates.length, "1 extension has an update.", "{0} extensions have updates.")}</span>
              <button type="button" class="button secondary" onClick={() => void updateAll()}>
                {plural(updates.length, "Update", "Update All")}
              </button>
            </div>
          )}
          {extensionCatalog.loaded.value && <Section title={t("Installed")} rows={entries.map(ofEntry)} empty={t("No extensions are installed. Search for some above.")} />}
          <Section title={t("Workspace Recommendations")} rows={recommendedRows} />
        </>
      )}
    </div>
  );
}

export function filterBy(part: "sort" | "category", value: string | undefined): void {
  const text = searchText.peek();
  const filtered = parseQuery(text).filter;
  searchExtensions(withPart(filtered ? "" : text, part, value), true);
}

/** What the Filter button offers. */
export function showExtensionFilters(): void {
  const checked = (part: "sort" | "category", value: string | undefined) => parseQuery(searchText.peek())[part] === value;
  void showContextMenu([
    { label: t("Installed"), command: "workbench.extensions.action.showInstalledExtensions" },
    { label: t("Built-in"), command: "workbench.extensions.action.listBuiltInExtensions" },
    { label: t("Updates"), command: "workbench.extensions.action.listOutdatedExtensions" },
    { label: t("Enabled"), command: "workbench.extensions.action.showEnabledExtensions" },
    { label: t("Disabled"), command: "workbench.extensions.action.showDisabledExtensions" },
    { label: t("Recommended"), command: "workbench.extensions.action.showRecommendedExtensions" },
    "-",
    { label: t("Sort by Installs"), checked: checked("sort", "downloadCount"), command: "extensions.sort.installs" },
    { label: t("Sort by Rating"), checked: checked("sort", "rating"), command: "extensions.sort.rating" },
    { label: t("Sort by Date"), checked: checked("sort", "timestamp"), command: "extensions.sort.updateDate" },
    "-",
    ...CATEGORIES.map((category) => ({ label: category, checked: checked("category", category), choice: () => filterBy("category", category) })),
  ]);
}

/** The buttons in the title of the view. */
export function ExtensionsViewActions() {
  const more = (): ContextMenuItem[] => [
    { label: t("Check for Extension Updates"), enabled: !checkingUpdates.peek(), command: "workbench.extensions.action.checkForUpdates" },
    { label: t("Update All Extensions"), command: "workbench.extensions.action.updateAllExtensions" },
    "-",
    { label: t("Install from VSIX…"), command: "workbench.extensions.action.installVSIX" },
  ];
  return (
    <>
      <button type="button" class="action-button" title={t("Filter Extensions…")} aria-label={t("Filter Extensions…")} aria-haspopup="menu" onClick={showExtensionFilters}>
        <Codicon name="filter" />
      </button>
      <button type="button" class="action-button" title={t("Views and More Actions…")} aria-label={t("Views and More Actions…")} aria-haspopup="menu" onClick={() => void showContextMenu(more())}>
        <Codicon name="ellipsis" />
      </button>
    </>
  );
}

