// The Agents page: the four profiles first, then the user's own agents and
// the rest of the public registry, to install, update, remove and sign in to
// (SRS ACP-5 to ACP-7, ACP-10).

import { useEffect, useState } from "preact/hooks";
import { openUrl } from "@tauri-apps/plugin-opener";
import { uncheckedReason, type AgentEntry } from "../../agent-host/catalog";
import { PROFILES } from "../../agent-host/profiles";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { useNetwork } from "../network";
import { product } from "../product";
import { Codicon } from "../ui/labels";
import { workspaceFolders } from "../workspace";
import { addCustomAgent, agentHost, installAgent, installErrors, newThread, removeAgent, removeCustomAgent, SERVERS_SETTING, signInToAgent } from "./agentsService";
import { OfflineNote } from "./parts";

export const loadRegistry = (refresh: boolean) =>
  agentHost()
    .catalog.loadRegistry(refresh)
    .catch((error) => notifications.error(t("Cannot read the registry of agents: {0}", errorMessage(error))));

export function AgentsPage() {
  const { catalog } = agentHost();
  const [query, setQuery] = useState("");
  // Before this, only the updates of installed agents contact the registry (SEC-3).
  useEffect(() => void loadRegistry(false), []);
  const entries = catalog.entries.value;
  const matches = (entry: AgentEntry) => `${entry.name} ${entry.description} ${entry.id}`.toLowerCase().includes(query.trim().toLowerCase());
  const profiles = PROFILES.map((profile) => ({ profile, entries: profile.agents.flatMap((id) => entries.find((entry) => entry.id === id && entry.profile) ?? []) }));
  const custom = entries.filter((entry) => entry.setting?.command && matches(entry));
  const others = entries.filter((entry) => !entry.profile && !entry.setting?.command && matches(entry)).sort((a, b) => Number(b.ready) - Number(a.ready) || a.name.localeCompare(b.name));
  const error = catalog.offline.value;
  const fetchedAt = catalog.fetchedAt.value;
  const age = fetchedAt ? t("This is the list of {0}.", new Date(fetchedAt).toLocaleString()) : t("Installed agents are still listed.");
  const offline = useNetwork();
  return (
    <div class="agents-page">
      <div class="agents-page-content">
        <h1>{t("Agents")}</h1>
        <p class="agents-page-intro">
          {t("Agents are programs by other companies. They run on this computer with your rights, and you use them with your own accounts: {0} never sees your credentials. It asks before an agent changes files or runs commands, but an agent could also act without asking.", product.name)}
        </p>
        <OfflineNote back={() => catalog.offline.peek() && loadRegistry(false)}>{error && age}</OfflineNote>
        {error && !offline && (
          <div class="agent-note agent-note-warning" role="status">
            <Codicon name="warning" />
            <span>
              {t("The list of agents could not be updated: {0}. {1}", error, age)}
            </span>
          </div>
        )}
        <div class="agents-cards">
          {profiles.flatMap(({ profile, entries: own }) => own.filter((entry, index) => index === 0 || entry.ready).map((entry) => <AgentCard key={entry.id} entry={entry} title={own.length > 1 && entry.name !== profile.name ? `${profile.name}: ${entry.name}` : profile.name} />))}
        </div>
        <div class="agents-page-bar">
          <h2>{t("More agents")}</h2>
          <input class="input" type="search" placeholder={t("Search agents")} aria-label={t("Search agents")} value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
          <button class="button secondary" onClick={() => void addCustomAgent()}>
            {t("Add Custom Agent…")}
          </button>
          <button class="button secondary" disabled={catalog.loading.value} onClick={() => void loadRegistry(true)}>
            {catalog.loading.value ? t("Refreshing…") : t("Refresh")}
          </button>
        </div>
        <div class="agents-list">
          {[...custom, ...others].map((entry) => (
            <AgentCard key={entry.id} entry={entry} title={entry.name} />
          ))}
          {!custom.length && !others.length && <p class="agents-page-intro">{catalog.loading.value ? t("Reading the registry…") : query ? t("No agent matches.") : t("There are no more agents in the registry.")}</p>}
        </div>
      </div>
    </div>
  );
}

function Link({ url, children }: { url: string; children: string }) {
  return (
    <button class="link-button" title={url} onClick={() => void openUrl(url).catch((error) => notifications.error(errorMessage(error)))}>
      {children}
    </button>
  );
}

function AgentCard({ entry, title }: { entry: AgentEntry; title: string }) {
  const { id, installed, registry, update, setting } = entry;
  const state = agentHost().catalog.installing.value.get(id);
  const error = installErrors.value.get(id);
  const custom = setting?.command !== undefined;
  const version = custom ? t("Custom") : installed ? (update ? t("Version {0}, {1} is available", installed.version, update) : t("Version {0}", installed.version)) : registry ? t("Version {0}, not installed", registry.version) : t("Not installed");
  const website = registry?.website ?? registry?.repository;
  const open = workspaceFolders.value.length > 0;
  const unchecked = !custom && (!installed || update) ? uncheckedReason(registry?.source) : undefined;
  return (
    <section class="agents-card" aria-label={title}>
      <div class="agents-card-text">
        <h3>{title}</h3>
        <p>{entry.description}</p>
        <p class="agents-card-detail">
          {version}
          {registry?.authors.length ? ` · ${registry.authors.join(", ")}` : ""}
          {registry?.license ? ` · ${registry.license}` : ""}
          {website && (
            <>
              {" · "}
              <Link url={website}>{t("Website")}</Link>
            </>
          )}
        </p>
        {unchecked && (
          <div class="agent-note agent-note-warning">
            <Codicon name="warning" />
            <span>{unchecked}</span>
          </div>
        )}
        {state && (
          <div class="agents-progress">
            <span>{state.text}</span>
            <progress max={1} value={state.progress} aria-label={t("Installing {0}", title)} />
          </div>
        )}
        {error && (
          <div class="agent-note agent-note-error" role="alert">
            <Codicon name="error" />
            <span class="agent-plain">
              {error.message} {error.advice}
            </span>
          </div>
        )}
      </div>
      <div class="agents-card-actions">
        {!state && !custom && !installed && registry?.source && (
          <button class="button" onClick={() => void installAgent(id)}>
            {t("Install")}
          </button>
        )}
        {!state && !custom && !installed && registry && !registry.source && <span class="agents-card-detail">{t("Not available for this computer")}</span>}
        {!state && update && (
          <button class="button" onClick={() => void installAgent(id)}>
            {t("Update")}
          </button>
        )}
        {!state && entry.ready && (
          <>
            <button class={`button${update ? " secondary" : ""}`} disabled={!open} title={open ? undefined : t("Open a folder first")} onClick={() => void newThread(id)}>
              {t("New Thread")}
            </button>
            <button class="button secondary" onClick={() => void signInToAgent(id)}>
              {t("Sign In…")}
            </button>
            {custom && (
              <button class="button secondary" onClick={() => void executeCommand("workbench.action.openSettingsJson", { key: SERVERS_SETTING })}>
                {t("Edit…")}
              </button>
            )}
            <button class="button secondary" onClick={() => void (custom ? removeCustomAgent(id) : removeAgent(id))}>
              {t("Remove…")}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
