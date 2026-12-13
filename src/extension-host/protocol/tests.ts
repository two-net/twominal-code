// Tests of extensions (SRS EXT-6). An extension has a controller with tests
// in a tree, and profiles that say how to run them. Its objects stay in the
// host. The window knows a test by its key: the ids on the way to it.

import type { Token } from "./rpc";
import type { MarkdownData, RangeData, UriLike } from "./services";

/** The controller's id, then those of the tests down to this one. */
export type TestKey = string;
const SEPARATOR = "\0";
export const testKey = (ids: readonly string[]): TestKey => ids.join(SEPARATOR);
export const idsOf = (key: TestKey): string[] => key.split(SEPARATOR);
/** Undefined for a controller. */
export function parentKey(key: TestKey): TestKey | undefined {
  const end = key.lastIndexOf(SEPARATOR);
  return end < 0 ? undefined : key.slice(0, end);
}

export interface PlaceData {
  uri: UriLike;
  range?: RangeData;
}

export interface TestData {
  label: string;
  description?: string;
  sortText?: string;
  uri?: UriLike;
  range?: RangeData;
  tags: string[];
  /** There may be more in it, which the extension finds when asked. */
  resolvable: boolean;
  busy: boolean;
  /** It could not be read. */
  error?: MarkdownData;
}

/** Without data: it is gone, with all that is in it. */
export interface TestChange {
  key: TestKey;
  data?: TestData;
}

export interface ControllerData {
  extension: string;
  label: string;
  /** It can look for its tests again. */
  refreshable: boolean;
}

export type ProfileKind = "run" | "debug" | "coverage";

export interface ProfileData {
  handle: number;
  label: string;
  kind: ProfileKind;
  isDefault: boolean;
  /** It can run tests again when something changes. */
  continuous: boolean;
  /** Only tests with this tag. */
  tag?: string;
  configurable: boolean;
}

export type TestState = "queued" | "running" | "passed" | "failed" | "errored" | "skipped";

export interface TestMessageData {
  message: MarkdownData;
  expected?: string;
  actual?: string;
  place?: PlaceData;
  context?: string;
  stack?: { label: string; uri?: UriLike; line?: number; column?: number }[];
}

export type TestEvent =
  /** `first`: the number of the first message, as a test can fail several times. */
  | { kind: "state"; key: TestKey; state: TestState; duration?: number; first: number; messages: TestMessageData[] }
  | { kind: "output"; text: string; key?: TestKey; place?: PlaceData }
  | { kind: "coverage"; coverage: CoverageData };

/** How many are covered, and how many there are. */
export type CountData = [covered: number, total: number];

export interface CoverageData {
  id: number;
  uri: UriLike;
  statements: CountData;
  branches?: CountData;
  declarations?: CountData;
  /** Those that ran the file, if it is known. */
  tests?: TestKey[];
}

/** How often something ran, or whether it did. */
export type Executed = number | boolean;

export type CoverageDetail =
  | { kind: "statement"; executed: Executed; range: RangeData; branches: { executed: Executed; range?: RangeData; label?: string }[] }
  | { kind: "declaration"; executed: Executed; range: RangeData; name: string };

export interface RunRequestData {
  /** The window's number for what the user asked for. */
  id: number;
  controller: string;
  profile: number;
  /** Undefined: all. */
  include?: TestKey[];
  exclude: TestKey[];
  continuous: boolean;
}

export interface RunData {
  controller: string;
  name?: string;
  /** What the user asked for. Without it, the extension runs tests by itself. */
  request?: number;
  kind?: ProfileKind;
  preserveFocus: boolean;
}

export interface HostTests {
  /** Done when the extension is. */
  run(request: RunRequestData, token?: Token): Promise<void>;
  /** Looks for what is in a test. */
  resolve(key: TestKey): Promise<void>;
  refresh(controller: string, token?: Token): Promise<void>;
  configure(controller: string, profile: number): Promise<void>;
  onDefault(controller: string, profile: number, isDefault: boolean): void;
  /** For a run that the extension began by itself. */
  onCancel(run: number): void;
  coverage(run: number, coverage: number, test?: TestKey, token?: Token): Promise<CoverageDetail[]>;
  /** The window keeps nothing of it any more. */
  onRunGone(run: number): void;
}

export interface WindowTests {
  onController(id: string, data: ControllerData): void;
  onControllerGone(id: string): void;
  onProfiles(controller: string, profiles: ProfileData[]): void;
  onTests(controller: string, changes: TestChange[]): void;
  onRun(run: number, data: RunData): void;
  onEvents(run: number, events: TestEvent[]): void;
  onRunEnd(run: number): void;
  /** Results are of something that has changed since. Without keys: all. */
  onOutdated(controller: string, keys?: TestKey[]): void;
}

/** What commands of menus are given: the kinds of `Reference` to it. */
export const TEST = { item: "testItem", message: "testMessage" } as const;
