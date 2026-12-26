// The page of one extension: what it is, whether it fits, what comes with
// it, its README and its changelog (SRS EXT-2, EXT-4, SEC-5).

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { message } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { renderMarkdown } from "monaco-editor/base/browser/markdownRenderer";
import { t } from "../../base/l10n";
import { join } from "../../base/paths";
import { chooseVersion, offText } from "../../extension-host/client/catalog";
import { engineProblem } from "../../extension-host/manifest/engine";
import { knownProblem } from "../../extension-host/manifest/fits";
import { extensionKey } from "../../extension-host/manifest/manifest";
import { errorMessage, extensionsAsset, extensionsDetails, extensionsVersions, listDir, readTextFile, type RegistryExtensionDetails } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { Codicon } from "../ui/labels";
import { moveBetweenTabs, tabContentProps, tabProps } from "../ui/tabStrip";
import { ExtensionActions } from "./ExtensionsView";
import { openExtensionPage } from "./extensionPages";
import { extensionCatalog, installErrors } from "./extensionsService";
import { iconOf, loadPictures, setPicturesAside } from "./pictures";
import { shortCount } from "./searchQuery";

type Tab = "readme" | "changelog";
const NAMES: Record<Tab, RegExp> = { readme: /^readme(\.md|\.txt|\.markdown)?$/i, changelog: /^changelog(\.md|\.txt|\.markdown)?$/i };

async function openLink(href: string): Promise<void> {
  if (!/^(https?|mailto):/i.test(href)) return;
  // The text of a link can say something else than where it goes.
  const answer = await message(t("Open this link?\n\n{0}", href), { title: product.name, kind: "info", buttons: { ok: t("Open"), cancel: t("Cancel") } });
  if (answer === t("Open") || answer === "Ok") await openUrl(href).catch((error) => notifications.error(errorMessage(error)));
}

/** What an author wrote, sanitized: no scripts, and the page itself loads nothing. Pictures come through the app. */
function Text({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { dispose } = renderMarkdown(
      { value: text, supportHtml: true },
      { actionHandler: (href) => void openLink(href), markedExtensions: [{ hooks: { postprocess: setPicturesAside } }], sanitizerConfig: { remoteImageIsAllowed: () => false } },
      ref.current!,
    );
    const drop = loadPictures(ref.current!);
    return () => {
      drop();
      dispose();
    };
  }, [text]);
  return <div ref={ref} class="agent-markdown extension-page-text" />;
}

function Link({ url, children }: { url: string | null | undefined; children: string }) {
  if (!url || !/^https?:/i.test(url.replace(/^git\+/, ""))) return null;
  const clean = url.replace(/^git\+/, "").replace(/\.git$/, "");
  return (
    <button type="button" class="link-button" title={clean} onClick={() => void openUrl(clean).catch((error) => notifications.error(errorMessage(error)))}>
      {children}
    </button>
  );
}

function Others({ title, ids }: { title: string; ids: readonly string[] }) {
  if (!ids.length) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul role="list">
        {ids.map((id) => (
          <li key={id}>
            <button type="button" class="link-button" onClick={() => openExtensionPage(id, false)}>
              {extensionCatalog.entry(id)?.name ?? id}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The version to show: the one to install, or else the newest with the reason why it does not fit. */
async function readDetails(id: string): Promise<RegistryExtensionDetails> {
  try {
    return await extensionsDetails(id, (await chooseVersion(id, false)).version);
  } catch (error) {
    const { versions } = await extensionsVersions(id).catch(() => ({ versions: [] }));
    if (!versions.length) throw error;
    return extensionsDetails(id, versions[0].version);
  }
}

export function ExtensionPage({ id }: { id: string }) {
  const entry = extensionCatalog.entries.value.find((e) => e.key === extensionKey(id));
  const [details, setDetails] = useState<RegistryExtensionDetails>();
  const [problem, setProblem] = useState<string>();
  const [tab, setTab] = useState<Tab>("readme");
  const [text, setText] = useState<{ of: string; text?: string; error?: string }>();
  const folder = entry?.installed.path;
  const fromFile = !!entry && entry.installed.source.kind !== "registry";

  useEffect(() => {
    // One from a file is not looked up: the registry need not know about it.
    if (fromFile) return undefined;
    let current = true;
    readDetails(id).then(
      (found) => current && (setDetails(found), setProblem(undefined)),
      (error) => current && setProblem(errorMessage(error)),
    );
    return () => void (current = false);
  }, [id, fromFile]);

  const remote = details?.[tab];
  const key = `${folder ?? remote ?? ""} ${tab}`;
  useEffect(() => {
    let current = true;
    const read = async (): Promise<string | undefined> => {
      if (folder) {
        const file = (await listDir(folder)).find((one) => NAMES[tab].test(one.name));
        return file && readTextFile(join(folder, file.name));
      }
      return remote ? new TextDecoder().decode(await extensionsAsset(remote)) : undefined;
    };
    if (folder || details) {
      read().then(
        (found) => current && setText({ of: key, text: found }),
        (error) => current && setText({ of: key, error: errorMessage(error) }),
      );
    }
    return () => void (current = false);
  }, [key, !details]);

  const manifest = entry?.manifest;
  const name = entry?.name ?? details?.name ?? id;
  const icon = iconOf(entry, details?.icon).value;
  const error = installErrors.value.get(extensionKey(id));
  const misfit = entry ? offText(entry.off) : (knownProblem(id) ?? (details && engineProblem(details.engine)));
  const shown = text?.of === key ? text : undefined;
  const facts: [string, string | undefined][] = [
    [t("Identifier"), entry?.id ?? details?.id ?? id],
    [t("Version"), entry?.version ?? details?.version],
    [t("Newest"), entry?.update],
    [t("Published"), details?.date && new Date(details.date).toLocaleDateString()],
    [t("Made for VS Code"), manifest?.engine ?? details?.engine],
    [t("Source"), entry ? (entry.installed.source.kind === "file" ? t("VSIX file") : entry.installed.source.kind === "builtin" ? t("Part of {0}", product.name) : entry.installed.source.address) : undefined],
  ];
  const categories = manifest?.categories ?? details?.categories ?? [];
  return (
    <div class="extension-page">
      <header class="extension-page-head">
        {icon ? <img class="extension-page-icon" src={icon} alt="" /> : <Codicon name="extensions" class="extension-page-icon" />}
        <div class="extension-page-title">
          <h1>{name}</h1>
          <p class="extensions-publisher">
            {details?.publisher ?? manifest?.publisher ?? id.split(".")[0]}
            {details?.verified && <Codicon name="verified-filled" title={t("The registry has verified this publisher")} aria-label={t("Verified publisher")} />}
            {details && <span>{t("{0} installs", shortCount(details.downloads))}</span>}
            {details?.rating != null && <span>{t("Rated {0} of 5", details.rating.toFixed(1))}</span>}
            {details?.deprecated && <span>{t("Deprecated")}</span>}
          </p>
          <p>{manifest?.description ?? details?.description}</p>
          <div class="extension-page-actions">{(entry || details) && <ExtensionActions id={id} name={name} large />}</div>
        </div>
      </header>
      {error && (
        <p class="extensions-error" role="alert">
          {error}
        </p>
      )}
      {misfit && (
        <div class="agent-note agent-note-warning">
          <Codicon name="info" />
          <span>{misfit}</span>
        </div>
      )}
      {!entry && details && !details.checksum && (
        <div class="agent-note agent-note-warning">
          <Codicon name="warning" />
          <span>{t("The registry has no checksum for this extension, so its download cannot be verified.")}</span>
        </div>
      )}
      {!entry && problem && (
        <div class="agent-note agent-note-error" role="alert">
          <Codicon name="error" />
          <span>{problem}</span>
        </div>
      )}
      <div class="extension-page-body">
        <div class="extension-page-main">
          <div class="extension-page-tabs" role="tablist" aria-label={t("About the extension")} onKeyDown={moveBetweenTabs}>
            {(["readme", "changelog"] as const).map((one) => (
              <button type="button" key={one} {...tabProps("extension-page", one, tab === one)} class="extension-page-tab" onClick={() => setTab(one)}>
                {one === "readme" ? t("Details") : t("Changelog")}
              </button>
            ))}
          </div>
          <div {...tabContentProps("extension-page", tab)}>
            {shown?.text ? <Text text={shown.text} /> : <p class="extensions-publisher">{shown?.error ?? (shown ? (tab === "readme" ? t("It has no README.") : t("It has no changelog.")) : problem ? "" : t("Reading…"))}</p>}
          </div>
        </div>
        <aside>
          <dl>
            {facts.map(
              ([label, value]) =>
                value && (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ),
            )}
          </dl>
          <p class="extension-page-links">
            <Link url={manifest?.homepage ?? details?.homepage}>{t("Website")}</Link>
            <Link url={manifest?.repository ?? details?.repository}>{t("Repository")}</Link>
            <Link url={manifest?.bugs ?? details?.bugs}>{t("Issues")}</Link>
          </p>
          {!!categories.length && (
            <>
              <h3>{t("Categories")}</h3>
              <p>{categories.join(", ")}</p>
            </>
          )}
          <Others title={t("Needs")} ids={manifest?.extensionDependencies ?? details?.dependencies ?? []} />
          <Others title={t("Comes with")} ids={manifest?.extensionPack ?? details?.pack ?? []} />
        </aside>
      </div>
    </div>
  );
}
