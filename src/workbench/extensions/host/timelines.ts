// Timelines of extensions (SRS EXT-6), as sources of the Timeline view.

import { basename } from "../../../base/paths";
import type { Disposable } from "../../../base/event";
import type { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import { Reference } from "../../../extension-host/client/sharedTypes";
import type { IconData } from "../../../extension-host/protocol/services";
import { TIMELINE_ITEM, type TimelineItemData, type WindowTimelines } from "../../../extension-host/protocol/timeline";
import { addTimelineSource, sourceChanged, type SourceItem, type TimelineSource } from "../../timeline/timeline";
import type { ItemIcon } from "../../ui/FileIcon";
import { markdownOf } from "./decorations";
import { iconOf } from "./quickInputs";

/** "file" and "folder" are those of the theme for files, as is no icon at all. */
function iconLike(resource: monaco.Uri, icon: IconData | undefined): ItemIcon {
  if (icon && !("id" in icon && (icon.id === "file" || icon.id === "folder"))) return iconOf(icon);
  return { path: resource.scheme === "file" ? resource.fsPath : resource.path, kind: icon && "id" in icon && icon.id === "folder" ? "folder" : "file" };
}

export function timelineServices({ host: { timelines }, store }: HostRun): WindowTimelines {
  const known = new Map<number, { source: TimelineSource; entry: Disposable }>();
  store.add({ dispose: () => known.forEach(({ entry }) => entry.dispose()) });

  const itemOf = (page: number, { label, icon, tooltip, resource, opens, ...rest }: TimelineItemData, index: number): SourceItem => {
    const uri = resource as monaco.Uri | undefined;
    const alike = label === undefined ? uri : undefined;
    return {
      ...rest,
      kind: "other",
      label: label ?? basename(uri?.path ?? ""),
      alike,
      resource: uri,
      icon: alike ? iconLike(alike, icon) : icon ? iconOf(icon) : "circle-small",
      tooltip: typeof tooltip === "object" ? markdownOf(tooltip) : tooltip,
      argument: new Reference(TIMELINE_ITEM, [page, index]),
      open: opens ? () => timelines.open(page, index) : undefined,
    };
  };

  return {
    onProvider: (handle, data) => {
      const source: TimelineSource = {
        ...data,
        folders: true,
        read: async (uri, request, token) => {
          const found = await timelines.read(handle, uri, request, token);
          return found && { items: found.items.map((item, index) => itemOf(found.page, item, index)), cursor: found.cursor, release: () => timelines.onReleased(found.page) };
        },
      };
      known.set(handle, { source, entry: addTimelineSource(source) });
    },
    onProviderGone: (handle) => {
      known.get(handle)?.entry.dispose();
      known.delete(handle);
    },
    onChanged: (handle, uris) => {
      const found = known.get(handle);
      if (found) sourceChanged(found.source, uris as monaco.Uri[] | undefined);
    },
  };
}
