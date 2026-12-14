// The Workspace Trust page: whether this window's folders are trusted, what
// that means, and the list of everything the user trusts (SRS EXT-10).

import { open } from "@tauri-apps/plugin-dialog";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { extensionCatalog } from "../extensions/extensionsService";
import { product } from "../product";
import { Codicon } from "../ui/labels";
import { tildify } from "../ui/paths";
import { forgetPaths, parentToTrust, pathsToTrust, trustedBy, trustedPaths, trustPaths, trustWorkspace, workspaceTrusted } from "./trust";

export async function addFolder(): Promise<void> {
  const chosen = await open({ directory: true, multiple: true, title: t("Trust a Folder") });
  const paths = [chosen ?? []].flat();
  if (paths.length) await trustPaths(paths);
}

function Means({ title, icon, items }: { title: string; icon: string; items: readonly string[] }) {
  return (
    <section class="trust-means">
      <h2>{title}</h2>
      <ul role="list">
        {items.map((item) => (
          <li key={item}>
            <Codicon name={icon} />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TrustPage() {
  const trusted = workspaceTrusted.value;
  const paths = pathsToTrust.value;
  const entries = trustedPaths.value;
  // An entry of this window can be removed here. One around it stands for other folders, too.
  const own = paths.filter((path) => entries.includes(path));
  const around = [...new Set(paths.map((path) => trustedBy(path, entries)).filter((entry): entry is string => !!entry && !paths.includes(entry)))];
  const parent = parentToTrust();
  const off = extensionCatalog.entries.value.filter((entry) => entry.off?.kind === "untrusted");
  const single = paths.length === 1;
  return (
    <div class="trust-page">
      <h1>
        <Codicon name={trusted ? "workspace-trusted" : "workspace-untrusted"} /> {!paths.length ? (trusted ? t("This window is trusted") : t("This window is in Restricted Mode")) : single ? (trusted ? t("You trust this folder") : t("This folder is in Restricted Mode")) : trusted ? t("You trust this workspace") : t("This workspace is in Restricted Mode")}
      </h1>
      <p>
        {trusted
          ? t("{0} may run what a folder brings along. Trust only folders whose authors you trust.", product.name)
          : single
            ? t("{0} does not run anything that this folder brings along. Reading and editing files works as always.", product.name)
            : t("{0} does not run anything that this workspace brings along. Reading and editing files works as always.", product.name)}
      </p>
      {paths.map((path) => (
        <p key={path} class="trust-path">
          {tildify(path)}
        </p>
      ))}
      {around.map((entry) => (
        <p key={entry}>{t("It is trusted because you trust everything in {0}.", tildify(entry))}</p>
      ))}
      <div class="trust-actions">
        {!trusted && !!paths.length && (
          <button type="button" class="button" onClick={() => void trustWorkspace()}>
            {t("Trust")}
          </button>
        )}
        {!trusted && parent && (
          <button type="button" class="button secondary" onClick={() => void trustPaths([parent])}>
            {t("Trust All in “{0}”", basename(parent))}
          </button>
        )}
        {trusted && !!own.length && (
          <button type="button" class="button secondary" onClick={() => void forgetPaths(own)}>
            {t("Don't Trust")}
          </button>
        )}
      </div>
      <div class="trust-columns">
        <Means
          title={t("In a trusted folder")}
          icon="check"
          items={[t("Tasks run, and programs can be debugged"), t("Source control works, with the repository's own Git configuration and hooks"), t("All enabled extensions run"), t("All of the workspace's settings apply"), t("Agents follow what the folder sets up for them, and can be put in Bypass mode")]}
        />
        <Means
          title={t("In Restricted Mode")}
          icon="x"
          items={[
            t("Tasks and debugging ask for your trust first"),
            t("Source control is off"),
            off.length ? t("Extensions that do not say they are safe here are off: {0}", off.map((entry) => entry.name).join(", ")) : t("Extensions that do not say they are safe here are off"),
            t("Settings of the workspace that name a program or a shell are ignored, and so are its tool servers for agents"),
            t("Agents ask before they act, and Bypass mode is not available"),
            t("Agents leave alone what the folder sets up for them, or start only after you have agreed"),
          ]}
        />
      </div>
      <h2>{t("Trusted folders")}</h2>
      <p>{t("You trust these, and every folder inside them.")}</p>
      {entries.length ? (
        <ul class="trust-list" role="list" aria-label={t("Trusted folders")}>
          {entries.map((path) => (
            <li key={path}>
              <span class="trust-path" title={path}>
                {tildify(path)}
              </span>
              <button type="button" class="action-button" title={t("Remove")} aria-label={t("Remove {0}", tildify(path))} onClick={() => void forgetPaths([path])}>
                <Codicon name="close" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="trust-none">{t("There are none.")}</p>
      )}
      <button type="button" class="button secondary" onClick={() => void addFolder()}>
        {t("Add Folder…")}
      </button>
    </div>
  );
}
