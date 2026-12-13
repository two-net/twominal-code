// Timelines (SRS EXT-6): an extension tells what has happened to a file, a
// folder or the workspace. The Timeline view shows it beside Git's commits.

import type * as vscode from "vscode";
import { isCancelled } from "../../protocol/rpc";
import { TIMELINE_ITEM, type HostTimelines, type TimelineItemData } from "../../protocol/timeline";
import { asUri, fromIcon, fromMarkdown, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { Owned, registerReference } from "../references";
import { isUri } from "./basics";
import type { Commands } from "./commands";
import { TimelineTriggerKind } from "./enums";
import { Disposable } from "./events";
import { TimelineItem } from "./objects";

type Ask = (uri: vscode.Uri | undefined, options: vscode.TimelineOptions, token: vscode.CancellationToken) => vscode.ProviderResult<vscode.Timeline>;
interface Provider {
  readonly extension: Extension;
  readonly id: string;
  readonly schemes: string[] | undefined;
  readonly ask: Ask;
}

const textOf = (value: unknown): string | undefined => (value === undefined || value === null || value === "" ? undefined : String(value));

function fromItem(extension: Extension, item: vscode.TimelineItem, index: number): TimelineItemData {
  const { timestamp, label, id, iconPath, description, tooltip, command, resourceUri, contextValue, accessibilityInformation } = item;
  const time = Number(timestamp);
  return {
    // Two without a name can have the same time. The place keeps them apart.
    id: textOf(id) ?? `${time} ${index}`,
    time: Number.isFinite(time) ? time : 0,
    label: textOf(label) ?? (isUri(resourceUri) ? undefined : ""),
    description: textOf(description),
    tooltip: typeof tooltip === "object" && tooltip !== null ? fromMarkdown(tooltip) : textOf(tooltip),
    icon: fromIcon(extension, iconPath),
    resource: isUri(resourceUri) ? resourceUri : undefined,
    context: textOf(contextValue),
    spoken: accessibilityInformation?.label,
    opens: !!command,
  };
}

/** What other extensions get of an item: all but its command, and nothing to change. */
const copyOf = (item: vscode.TimelineItem): vscode.TimelineItem => Object.freeze(Object.assign(Object.create(TimelineItem.prototype) as vscode.TimelineItem, item, { command: undefined }));

export class Timelines {
  private readonly providers = new Map<number, Provider>();
  private readonly pages = new Map<number, { extension: Extension; items: readonly vscode.TimelineItem[] }>();
  private nextId = 0;

  constructor(
    private readonly host: Host,
    private readonly commands: Commands,
  ) {
    registerReference(TIMELINE_ITEM, (data) => {
      const [page, index] = data as [number, number];
      const found = this.pages.get(page);
      const item = found?.items[index];
      return item && new Owned(found!.extension, item, () => copyOf(item));
    });
  }

  readonly service: HostTimelines = {
    read: async (handle, uri, { cursor, limit, again }, token) => {
      const provider = this.providers.get(handle);
      if (!provider) return undefined;
      const { extension, ask } = provider;
      let found: vscode.Timeline | null | undefined;
      try {
        found = await extension.run(() => ask(uri as vscode.Uri | undefined, Object.freeze({ cursor, limit, triggerKind: again ? TimelineTriggerKind.Invoke : TimelineTriggerKind.Automatic }), tokenFor(token)));
      } catch (error) {
        // The others still have something to show.
        if (!isCancelled(error)) this.host.log("error", `Cannot read the timeline "${provider.id}": ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`, extension.id);
      }
      // Nobody would let go of a page that nobody waits for.
      if (!found || token?.isCancellationRequested) return undefined;
      const items = [...(found.items ?? [])];
      const page = ++this.nextId;
      this.pages.set(page, { extension, items });
      return { page, items: items.map((item, index) => fromItem(extension, item, index)), cursor: textOf(found.cursor) };
    },
    open: async (page, index) => {
      const found = this.pages.get(page);
      const command = found?.items[index]?.command;
      if (command) await this.commands.execute(found!.extension, command.command, command.arguments ?? []);
    },
    onReleased: (page) => void this.pages.delete(page),
  };

  private register(extension: Extension, id: string, label: string, schemes: string[] | undefined, ask: Ask, changed?: vscode.Event<vscode.Uri | vscode.Uri[] | undefined | void>): vscode.Disposable {
    if (typeof id !== "string" || !id.trim()) throw new Error("Illegal argument: a timeline provider needs an id");
    if (typeof ask !== "function") throw new Error("Illegal argument: a timeline provider needs a function that provides the timeline");
    if ([...this.providers.values()].some((other) => other.id === id && !other.schemes === !schemes)) throw new Error(`A timeline provider with the id '${id}' is already registered`);
    const handle = ++this.nextId;
    const { timelines } = this.host.window;
    this.providers.set(handle, { extension, id, schemes, ask });
    timelines.onProvider(handle, { id, label: String(label ?? id), schemes });
    const listening = changed?.((uris) => {
      if (this.providers.has(handle)) timelines.onChanged(handle, uris ? (Array.isArray(uris) ? uris : [uris]).map((uri) => asUri(uri)) : undefined);
    });
    return new Disposable(() => {
      if (!this.providers.delete(handle)) return;
      listening?.dispose();
      timelines.onProviderGone(handle);
    });
  }

  api(extension: Extension) {
    return {
      registerTimelineProvider: (id: string, label: string, scheme: string | readonly string[], provider: vscode.TimelineProvider) =>
        this.register(extension, id, label, (typeof scheme === "string" ? [scheme] : [...scheme]).map(String), (uri, options, token) => provider.provideTimeline(uri!, options, token), provider.onDidChangeTimeline),
      registerWorkspaceTimelineProvider: (id: string, label: string, provider: vscode.WorkspaceTimelineProvider) =>
        this.register(extension, id, label, undefined, (_uri, options, token) => provider.provideWorkspaceTimeline(options, token), provider.onDidChangeWorkspaceTimeline),
    } satisfies Partial<typeof vscode.workspace>;
  }
}
