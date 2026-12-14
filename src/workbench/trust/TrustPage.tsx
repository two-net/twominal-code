// The Workspace Trust page: whether this window's folders are trusted, what
// that means, and the list of everything the user trusts (SRS EXT-10).

import { open } from "@tauri-apps/plugin-dialog";
import { basename } from "../../base/paths";
import { extensionCatalog } from "../extensions/extensionsService";
import { product } from "../product";
import { Codicon } from "../ui/labels";
import { tildify } from "../ui/paths";
import { forgetPaths, parentToTrust, pathsToTrust, trustedBy, trustedPaths, trustPaths, trustWorkspace, workspaceTrusted } from "./trust";

export async function addFolder(): Promise<void> {
  const chosen = await open({ directory: true, multiple: true, title: "Trust a Folder" });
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
  const folder = paths.length === 1 ? "this folder" : "this workspace";
  return (
    <div class="trust-page">
      <h1>
        <Codicon name={trusted ? "workspace-trusted" : "workspace-untrusted"} /> {!paths.length ? (trusted ? "This window is trusted" : "This window is in Restricted Mode") : trusted ? `You trust ${folder}` : `${folder[0].toUpperCase()}${folder.slice(1)} is in Restricted Mode`}
      </h1>
      <p>
        {trusted
          ? `${product.name} may run what a folder brings along. Trust only folders whose authors you trust.`
          : `${product.name} does not run anything that ${folder} brings along. Reading and editing files works as always.`}
      </p>
      {paths.map((path) => (
        <p key={path} class="trust-path">
          {tildify(path)}
        </p>
      ))}
      {around.map((entry) => (
        <p key={entry}>It is trusted because you trust everything in {tildify(entry)}.</p>
      ))}
      <div class="trust-actions">
        {!trusted && !!paths.length && (
          <button type="button" class="button" onClick={() => void trustWorkspace()}>
            Trust
          </button>
        )}
        {!trusted && parent && (
          <button type="button" class="button secondary" onClick={() => void trustPaths([parent])}>
            Trust All in “{basename(parent)}”
          </button>
        )}
        {trusted && !!own.length && (
          <button type="button" class="button secondary" onClick={() => void forgetPaths(own)}>
            Don't Trust
          </button>
        )}
      </div>
      <div class="trust-columns">
        <Means
          title="In a trusted folder"
          icon="check"
          items={["Tasks run, and programs can be debugged", "Source control works, with the repository's own Git configuration and hooks", "All enabled extensions run", "All of the workspace's settings apply", "Agents follow what the folder sets up for them, and can be put in Bypass mode"]}
        />
        <Means
          title="In Restricted Mode"
          icon="x"
          items={[
            "Tasks and debugging ask for your trust first",
            "Source control is off",
            `Extensions that do not say they are safe here are off${off.length ? `: ${off.map((entry) => entry.name).join(", ")}` : ""}`,
            "Settings of the workspace that name a program or a shell are ignored, and so are its tool servers for agents",
            "Agents ask before they act, and Bypass mode is not available",
            "Agents leave alone what the folder sets up for them, or start only after you have agreed",
          ]}
        />
      </div>
      <h2>Trusted folders</h2>
      <p>You trust these, and every folder inside them.</p>
      {entries.length ? (
        <ul class="trust-list" role="list" aria-label="Trusted folders">
          {entries.map((path) => (
            <li key={path}>
              <span class="trust-path" title={path}>
                {tildify(path)}
              </span>
              <button type="button" class="action-button" title="Remove" aria-label={`Remove ${tildify(path)}`} onClick={() => void forgetPaths([path])}>
                <Codicon name="close" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="trust-none">There are none.</p>
      )}
      <button type="button" class="button secondary" onClick={() => void addFolder()}>
        Add Folder…
      </button>
    </div>
  );
}
