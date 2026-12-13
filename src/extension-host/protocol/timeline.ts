// Timelines of extensions (SRS EXT-6): what has happened to a file or
// folder, or in the workspace. The items themselves stay in the host, as
// commands get them back. They are kept until the window lets go of the
// page that they came with.

import type { Token } from "./rpc";
import type { IconData, MarkdownData, UriLike } from "./services";

/** The reference to an item: its page and its place there. */
export const TIMELINE_ITEM = "timelineItem";

export interface TimelineProviderData {
  /** As the extension calls it. */
  id: string;
  label: string;
  /** The schemes of the addresses that it knows something about. Without them it is about the workspace. */
  schemes?: string[];
}

export interface TimelineItemData {
  id: string;
  /** Milliseconds since 1970. */
  time: number;
  /** Without one, the item is named after its resource, and looks like it. */
  label?: string;
  description?: string;
  tooltip?: MarkdownData | string;
  icon?: IconData;
  resource?: UriLike;
  context?: string;
  spoken?: string;
  /** Something happens when it is opened. */
  opens: boolean;
}

export interface TimelinePageData {
  page: number;
  items: TimelineItemData[];
  /** What to ask for older ones with. */
  cursor?: string;
}

export interface TimelineRequest {
  cursor?: string;
  limit: number;
  /** The user asked for it, so what was found before does not count. */
  again: boolean;
}

export interface HostTimelines {
  read(provider: number, uri: UriLike | undefined, request: TimelineRequest, token?: Token): Promise<TimelinePageData | undefined>;
  open(page: number, item: number): Promise<void>;
  /** The window does not show this page any more. */
  onReleased(page: number): void;
}

export interface WindowTimelines {
  onProvider(provider: number, data: TimelineProviderData): void;
  onProviderGone(provider: number): void;
  /** Without addresses, all that it has said may be out of date. */
  onChanged(provider: number, uris?: UriLike[]): void;
}
