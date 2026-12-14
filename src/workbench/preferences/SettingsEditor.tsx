// The Settings editor (⌘,): every registered setting with a control for its
// type, for the user or the workspace, searchable, with what is modified
// marked. Values are written to settings.json with their comments kept.

import { signal } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { configuration, type ConfigTarget } from "../config/configuration";
import { allSettings, isForFolders, isUserOnly, typesOf, type SettingSchema } from "../config/schema";
import { notifications } from "../notifications/notifications";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { rowKind } from "../ui/rowKind";
import { moveBetweenTabs, tabContentProps, tabProps } from "../ui/tabStrip";
import { moveBetweenRows, rowId } from "../ui/rowKeys";
import { useAnnounced } from "../accessibility/useAnnounced";
import { workbenchState, workspaceFolders } from "../workspace";
import { filterSettings, parseSettingsQuery, settingLabel, tableOfContents, validateNumber } from "./settingsEditorModel";

export const settingsQuery = signal("");
export const settingsTarget = signal<ConfigTarget>("user");
/** The workspace folder whose settings the Folder tab shows. */
export const settingsFolder = signal<string | undefined>(undefined);
const searchFocusRequest = signal(0);
const tocSelection = signal<string | undefined>(undefined);

export function focusSettingsSearch(text?: string): void {
  if (text !== undefined) settingsQuery.value = text;
  searchFocusRequest.value++;
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function write(setting: SettingSchema, value: unknown, target: ConfigTarget, language: string | undefined, folder: string | undefined): Promise<void> {
  // In the user's settings, the default value is no setting at all.
  const stored = target === "user" && !language && equal(value, configuration.inspect(setting.key).default) ? undefined : value;
  try {
    await configuration.update(setting.key, stored, target, language, folder);
  } catch (err) {
    notifications.error(t("Cannot change {0}: {1}", setting.key, errorMessage(err)));
  }
}

/** Inline `code`, links and other settings (`#files.autoSave#`) in descriptions. */
function Description({ text }: { text: string }) {
  const parts = text.split(/(`[^`\n]+`|#[\w.-]+\.[\w.-]+#|\[[^\]\n]+\]\([^)\s]+\))/g);
  return (
    <>
      {parts.map((part, i) => {
        const setting = /^`?#([\w.-]+)#`?$/.exec(part)?.[1];
        if (setting) {
          return (
            <button key={i} type="button" class="link-button" onClick={() => (settingsQuery.value = `@id:${setting}`)}>
              {settingLabel(setting).category}: {settingLabel(setting).title}
            </button>
          );
        }
        if (part.length > 1 && part.startsWith("`") && part.endsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
        if (!link) return part;
        if (!/^https?:/i.test(link[2])) return link[1];
        return (
          <button key={i} type="button" class="link-button" title={link[2]} onClick={() => void openUrl(link[2])}>
            {link[1]}
          </button>
        );
      })}
    </>
  );
}

interface Values {
  /** What applies in the chosen scope. */
  value: unknown;
  /** Set in the chosen scope (and language). */
  isSet: boolean;
  /** Where else it is set, e.g. "Workspace". */
  elsewhere: string[];
}

function valuesFor(setting: SettingSchema, target: ConfigTarget, language: string | undefined, folder: string | undefined): Values {
  const info = configuration.inspect(setting.key, language, target === "folder" ? folder : undefined);
  const layer = { user: [info.user, info.userLanguage], workspace: [info.workspace, info.workspaceLanguage], folder: [info.folder, info.folderLanguage] } as const;
  const isIn = (t: ConfigTarget) => layer[t][0] !== undefined || (!!language && layer[t][1] !== undefined);
  const own = language ? layer[target][1] : layer[target][0];
  let value: unknown;
  if (target === "user") value = [info.userLanguage, info.defaultLanguage, info.user].find((v) => v !== undefined) ?? info.default;
  else value = info.value;
  const elsewhere: string[] = [];
  if (target !== "user" && isIn("user")) elsewhere.push(t("User"));
  if (target !== "workspace" && isIn("workspace")) elsewhere.push(t("Workspace"));
  return { value, isSet: own !== undefined, elsewhere };
}

/** Whether a setting can be set in a scope: application settings only for the user, folders only take resource settings. */
export function appliesIn(setting: SettingSchema, target: ConfigTarget): boolean {
  if (target === "folder") return isForFolders(setting);
  return target === "user" || !isUserOnly(setting);
}

/** What a control is called, and what says more about it: its setting's name and description, not its key. */
const named = (setting: SettingSchema) => {
  const { category, title } = settingLabel(setting.key);
  return { "aria-label": `${category}: ${title}`, "aria-describedby": rowId("setting-description", setting.key) };
};

function TextControl({ setting, value, onCommit, numeric }: { setting: SettingSchema; value: unknown; onCommit: (v: unknown) => void; numeric: boolean }) {
  const [text, setText] = useState(value === undefined || value === null ? "" : String(value));
  const [error, setError] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Follow changes made elsewhere (settings.json) unless the user is typing here.
  const editing = useRef(false);
  useLayoutEffect(() => {
    if (!editing.current) setText(value === undefined || value === null ? "" : String(value));
  }, [value]);
  const commit = (next: string) => {
    if (numeric) {
      const checked = validateNumber(setting, next);
      setError(checked.error);
      if (checked.value !== undefined && checked.value !== value) onCommit(checked.value);
    } else if (next !== (value ?? "")) {
      // Nothing, where the setting has a word for it.
      onCommit(next === "" && typesOf(setting).includes("null") ? null : next);
    }
  };
  const Box = setting.multiline ? "textarea" : "input";
  return (
    <div class="setting-text">
      <Box
        class={`input setting-input${error ? " invalid" : ""}`}
        rows={setting.multiline ? 4 : undefined}
        value={text}
        {...named(setting)}
        aria-invalid={!!error}
        aria-errormessage={error ? rowId("setting-error", setting.key) : undefined}
        spellcheck={false}
        onFocus={() => (editing.current = true)}
        onBlur={(e) => {
          editing.current = false;
          clearTimeout(timer.current);
          commit((e.currentTarget as HTMLInputElement).value);
        }}
        onInput={(e) => {
          const next = (e.currentTarget as HTMLInputElement).value;
          setText(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => commit(next), 500);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !setting.multiline) commit((e.currentTarget as HTMLInputElement).value);
        }}
      />
      {error && (
        <div class="setting-error" id={rowId("setting-error", setting.key)} role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

function Control({ setting, value, onCommit }: { setting: SettingSchema; value: unknown; onCommit: (v: unknown) => void }) {
  // A few settings also take a string, as VS Code's `editor.fontLigatures`: that is for the file.
  const types = typesOf(setting).filter((type) => type !== "null");
  const one = types.length === 1 ? types[0] : undefined;
  if (one === "boolean" && typeof value !== "string") {
    return (
      <label class="setting-checkbox">
        <input type="checkbox" {...named(setting)} checked={value === true} onChange={(e) => onCommit((e.currentTarget as HTMLInputElement).checked)} />
        <span id={rowId("setting-description", setting.key)}>
          <Description text={setting.description} />
        </span>
      </label>
    );
  }
  if (setting.enum) {
    const index = setting.enum.indexOf(value as string);
    const description = index >= 0 ? setting.enumDescriptions?.[index] : undefined;
    return (
      <div class="setting-enum">
        <select
          class="select setting-select"
          {...named(setting)}
          value={String(value)}
          onChange={(e) => {
            const chosen = setting.enum![(e.currentTarget as HTMLSelectElement).selectedIndex];
            onCommit(chosen);
          }}
        >
          {setting.enum.map((option, i) => (
            <option key={String(option)} value={String(option)} title={setting.enumDescriptions?.[i]}>
              {setting.enumLabels?.[i] || String(option)}
            </option>
          ))}
        </select>
        {description && (
          <div class="setting-enum-description">
            <Description text={description} />
          </div>
        )}
      </div>
    );
  }
  const numeric = types.length > 0 && types.every((type) => type === "number" || type === "integer");
  if (one === "string" || numeric) return <TextControl setting={setting} value={value} onCommit={onCommit} numeric={numeric} />;
  return (
    <button type="button" class="link-button" aria-label={t("Edit {0} in settings.json", named(setting)["aria-label"])} onClick={() => void executeCommand("workbench.action.openSettingsJson", { key: setting.key, target: settingsTarget.peek(), folder: settingsFolder.peek() })}>
      {t("Edit in settings.json")}
    </button>
  );
}

/** A setting as the editor shows it: for whom, and for which language. */
interface ShownSetting {
  setting: SettingSchema;
  target: ConfigTarget;
  language?: string;
  folder?: string;
}
const settingRows = rowKind<ShownSetting>("settingRowFocus");

export function registerSettingCommands(): void {
  const add = (id: string, title: string, run: (shown: ShownSetting) => unknown) => registerCommand({ id, title, category: t("Preferences"), precondition: "settingRowFocus", run: settingRows.on(run) });
  add("settings.resetSetting", t("Reset Setting"), ({ setting, target, language, folder }) => configuration.update(setting.key, undefined, target, language, folder));
  add("settings.copySettingId", t("Copy Setting ID"), ({ setting }) => writeText(setting.key));
  add("settings.copySettingAsJSON", t("Copy Setting as JSON"), ({ setting, target, language, folder }) => writeText(`"${setting.key}": ${JSON.stringify(valuesFor(setting, target, language, folder).value, null, 2)}`));
  add("twominal.settings.editInJson", t("Edit Setting in settings.json"), ({ setting, target, folder }) => executeCommand("workbench.action.openSettingsJson", { key: setting.key, target, folder }));
}

function SettingItem({ setting, target, language }: { setting: SettingSchema; target: ConfigTarget; language?: string }) {
  void configuration.version.value;
  const folder = target === "folder" ? settingsFolder.value : undefined;
  const { category, title } = settingLabel(setting.key);
  const { value, isSet, elsewhere } = valuesFor(setting, target, language, folder);
  const commit = (next: unknown) => void write(setting, next, target, language, folder);
  const args: [ShownSetting] = [{ setting, target, language, folder }];
  const menu = () =>
    void showContextMenu([
      { label: t("Reset Setting"), enabled: isSet, command: "settings.resetSetting", args },
      "-",
      { label: t("Copy Setting ID"), command: "settings.copySettingId", args },
      { label: t("Copy Setting as JSON"), command: "settings.copySettingAsJSON", args },
      "-",
      { label: t("Edit in settings.json"), command: "twominal.settings.editInJson", args },
    ]);
  return (
    <div ref={settingRows.row(args[0])} class={`setting-item${isSet ? " modified" : ""}`} role="group" aria-label={`${category}: ${title}`} data-key={setting.key} data-category={setting.category} onContextMenu={(e) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.preventDefault(), menu())}>
      <div class="setting-header">
        <span class="setting-title">
          <span class="setting-category">{category}: </span>
          <span class="setting-name">{title}</span>
        </span>
        {isSet && <span class="setting-note setting-modified">{t("Modified")}</span>}
        {setting.requiresRestart && <span class="setting-note">{t("Requires restart")}</span>}
        {setting.deprecated && <span class="setting-note">{t("Deprecated")}</span>}
        {elsewhere.length > 0 && <span class="setting-note">{isSet ? t("Also modified in: {0}", elsewhere.join(", ")) : t("Modified in: {0}", elsewhere.join(", "))}</span>}
        <button type="button" class="action-button setting-gear" title={t("More Actions...")} aria-label={t("More Actions for {0}", title)} aria-haspopup="menu" onClick={menu}>
          <Codicon name="gear" />
        </button>
      </div>
      {(typesOf(setting).join() !== "boolean" || typeof value === "string") && (
        <div class="setting-description" id={rowId("setting-description", setting.key)}>
          <Description text={setting.description} />
        </div>
      )}
      {setting.deprecated && (
        <div class="setting-description">
          <Description text={setting.deprecated} />
        </div>
      )}
      <Control setting={setting} value={value} onCommit={commit} />
    </div>
  );
}

export function SettingsEditor() {
  void configuration.version.value;
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const query = parseSettingsQuery(settingsQuery.value);
  const hasWorkspace = !!configuration.settingsPath("workspace");
  // The Folder tab: a multi-root workspace's folders.
  const folders = workbenchState() === "workspace" ? workspaceFolders.value : [];
  const folder = folders.find((f) => f.path === settingsFolder.value);
  const target = settingsTarget.value === "folder" && !folder ? (hasWorkspace ? "workspace" : "user") : settingsTarget.value === "workspace" && !hasWorkspace ? "user" : settingsTarget.value;
  const settings = allSettings().filter((s) => !s.hidden && appliesIn(s, target));
  const isModified = (key: string) => {
    const info = configuration.inspect(key, query.language, folder?.path);
    return [info.user, info.workspace, info.folder, info.userLanguage, info.workspaceLanguage, info.folderLanguage].some((v) => v !== undefined);
  };
  const found = filterSettings(settings, query, isModified);
  const chooseFolder = () =>
    void showContextMenu(
      folders.map((f) => ({
        label: f.name,
        choice: () => {
          settingsFolder.value = f.path;
          settingsTarget.value = "folder";
        },
      })),
    );
  const searching = settingsQuery.value.trim() !== "";
  const toc = tableOfContents(found);
  const categories = toc.flatMap((node) => [node.id, ...node.children.map(({ id }) => id)]);
  const stop = categories.find((id) => id === tocSelection.value) ?? categories[0];
  const count = found.length === 0 ? t("No Settings Found") : plural(found.length, "1 Setting Found", "{0} Settings Found");
  useAnnounced(searching ? count : undefined, "settings");

  useLayoutEffect(() => {
    if (searchFocusRequest.value === 0) return;
    search.current?.focus();
    search.current?.select();
  }, [searchFocusRequest.value]);

  const reveal = (category: string) => {
    tocSelection.value = category;
    const group = list.current?.querySelector(`[data-category^="${CSS.escape(category)}"]`)?.closest(".settings-group");
    group?.scrollIntoView({ block: "start" });
    // The next Tab is in the group.
    group?.querySelector<HTMLElement>(".settings-group-title")?.focus({ preventScroll: true });
  };

  return (
    <div class="settings-editor">
      <div class="settings-header">
        <div class="settings-search">
          <Codicon name="search" class="settings-search-icon" />
          <input
            ref={search}
            class="input settings-search-input"
            placeholder={t("Search settings")}
            aria-label={t("Search settings")}
            data-autofocus
            value={settingsQuery.value}
            onInput={(e) => (settingsQuery.value = (e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && settingsQuery.peek()) {
                e.preventDefault();
                e.stopPropagation();
                settingsQuery.value = "";
              }
            }}
          />
          {searching && <span class="settings-count">{count}</span>}
        </div>
        <div class="settings-tabs">
          <div class="settings-targets" role="tablist" aria-label={t("Where the settings apply")} onKeyDown={moveBetweenTabs}>
            <button type="button" {...tabProps("settings", "user", target === "user")} class={`settings-tab${target === "user" ? " active" : ""}`} onClick={() => (settingsTarget.value = "user")}>
              {t("User")}
            </button>
            {hasWorkspace && (
              <button type="button" {...tabProps("settings", "workspace", target === "workspace")} class={`settings-tab${target === "workspace" ? " active" : ""}`} onClick={() => (settingsTarget.value = "workspace")}>
                {t("Workspace")}
              </button>
            )}
            {folders.length > 0 && (
              <button
                type="button"
                {...tabProps("settings", "folder", target === "folder")}
                class={`settings-tab${target === "folder" ? " active" : ""}`}
                aria-haspopup="menu"
                title={t("Settings of one workspace folder")}
                onClick={() => {
                  if (folder && target !== "folder") settingsTarget.value = "folder";
                  else chooseFolder();
                }}
              >
                {folder?.name ?? t("Folder")} <Codicon name="chevron-down" />
              </button>
            )}
          </div>
          {query.language && <span class="settings-language">{t("Language: {0}", query.language)}</span>}
          <span class="settings-tabs-spacer" />
          <button
            type="button"
            class="action-button"
            title={t("Open Settings (JSON)")}
            aria-label={t("Open Settings (JSON)")}
            onClick={() => void executeCommand("workbench.action.openSettingsJson", { target, folder: folder?.path })}
          >
            <Codicon name="go-to-file" />
          </button>
        </div>
      </div>
      <div class="settings-body" {...tabContentProps("settings", target)}>
        {/* Tab stops here once: the arrow keys go through them. */}
        <nav class="settings-toc" aria-label={t("Settings categories")} onKeyDown={(e) => moveBetweenRows(e, ".settings-toc-item")}>
          {toc.map((node) => (
            <div key={node.id}>
              <button type="button" class={`settings-toc-item${tocSelection.value === node.id ? " active" : ""}`} tabIndex={stop === node.id ? 0 : -1} aria-current={tocSelection.value === node.id ? "true" : undefined} onClick={() => reveal(node.id)}>
                {node.label}
                {searching && <span class="settings-toc-count"> ({node.count})</span>}
              </button>
              {node.children.map((child) => (
                <button key={child.id} type="button" class={`settings-toc-item child${tocSelection.value === child.id ? " active" : ""}`} tabIndex={stop === child.id ? 0 : -1} aria-current={tocSelection.value === child.id ? "true" : undefined} onClick={() => reveal(child.id)}>
                  {child.label}
                  {searching && <span class="settings-toc-count"> ({child.count})</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div class="settings-list" ref={list}>
          {found.length === 0 && <div class="settings-empty">{t("No Settings Found")}</div>}
          {toc.flatMap((node) => {
            const inNode = found.filter((s) => s.category === node.id || s.category.startsWith(`${node.id} › `));
            const groups = [node.id, ...node.children.map((c) => c.id)];
            return groups.map((group) => {
              const items = inNode.filter((s) => s.category === group);
              if (items.length === 0) return null;
              return (
                <section key={group} class="settings-group">
                  <h3 class="settings-group-title" tabIndex={-1}>{group}</h3>
                  {items.map((s) => (
                    <SettingItem key={`${target}:${folder?.path ?? ""}:${query.language ?? ""}:${s.key}`} setting={s} target={target} language={query.language} />
                  ))}
                </section>
              );
            });
          })}
        </div>
      </div>
    </div>
  );
}
