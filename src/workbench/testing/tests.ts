// The tests that extensions found (SRS EXT-6), in a tree for each extension
// that has some, and the ways to run them.

import { signal } from "@preact/signals";
import type { Disposable } from "../../base/event";
import type { monaco } from "../../editor-core/monaco";
import { idsOf, parentKey, type CoverageDetail, type ProfileData, type ProfileKind, type RunRequestData, type TestChange, type TestKey } from "../../extension-host/protocol/tests";

export interface TestInfo {
  label: string;
  description?: string;
  sortText?: string;
  uri?: monaco.Uri;
  range?: monaco.Range;
  tags: readonly string[];
  /** There may be more in it, which is read when it is opened. */
  resolvable: boolean;
  busy: boolean;
  error?: string | monaco.IMarkdownString;
}

export interface TestNode {
  readonly key: TestKey;
  readonly parent: TestNode | undefined;
  readonly controller: TestController;
  readonly children: Map<TestKey, TestNode>;
  info: TestInfo;
}

/** What its extension does. */
interface TestActions {
  run(request: Omit<RunRequestData, "controller">, token: monaco.CancellationToken): Promise<void>;
  resolve(key: TestKey): Promise<void>;
  refresh(token: monaco.CancellationToken): Promise<void>;
  configure(profile: number): Promise<void>;
  setDefault(profile: number, isDefault: boolean): void;
  /** Ends a run that the extension began by itself. */
  cancel(run: number): void;
  coverage(run: number, coverage: number, test?: TestKey): Promise<CoverageDetail[]>;
  forget(run: number): void;
}

/** Grows when something about the tests is different. */
export const testsVersion = signal(0);
export const controllers = signal<readonly TestController[]>([]);

export class TestController {
  label = "";
  refreshable = false;
  profiles: readonly ProfileData[] = [];
  /** By key, all that there are. */
  readonly nodes = new Map<TestKey, TestNode>();
  readonly top = new Map<TestKey, TestNode>();

  constructor(
    readonly id: string,
    readonly extension: string,
    readonly actions: TestActions,
  ) {}

  apply(changes: readonly (Pick<TestChange, "key"> & { info?: TestInfo })[]): void {
    for (const { key, info } of changes) {
      const known = this.nodes.get(key);
      if (!info) {
        if (known) this.remove(known);
      } else if (known) {
        known.info = info;
      } else {
        const above = parentKey(key);
        const parent = above === undefined ? undefined : this.nodes.get(above);
        // Its parent went at the same time.
        if (!parent && above !== this.id) continue;
        const node: TestNode = { key, parent, controller: this, children: new Map(), info };
        this.nodes.set(key, node);
        (parent?.children ?? this.top).set(key, node);
      }
    }
    testsVersion.value++;
  }

  private remove(node: TestNode): void {
    for (const child of node.children.values()) this.remove(child);
    this.nodes.delete(node.key);
    (node.parent?.children ?? this.top).delete(node.key);
  }
}

export function addController(controller: TestController): Disposable {
  controllers.value = [...controllers.peek(), controller];
  testsVersion.value++;
  return {
    dispose: () => {
      controllers.value = controllers.peek().filter((one) => one !== controller);
      testsVersion.value++;
    },
  };
}

export const findTest = (key: TestKey): TestNode | undefined => controllers.peek().find(({ id }) => id === idsOf(key)[0])?.nodes.get(key);

export function* allTests(): Generator<TestNode> {
  for (const controller of controllers.peek()) yield* controller.nodes.values();
}

/** As they are in their file; those of no place by name. */
export function compareTests(a: TestNode, b: TestNode): number {
  const [x, y] = [a.info, b.info];
  if (x.sortText !== undefined || y.sortText !== undefined) return (x.sortText ?? x.label).localeCompare(y.sortText ?? y.label);
  if (x.range && y.range && x.uri?.toString() === y.uri?.toString()) {
    const order = x.range.startLineNumber - y.range.startLineNumber || x.range.startColumn - y.range.startColumn;
    if (order) return order;
  }
  return x.label.localeCompare(y.label, undefined, { numeric: true });
}

/** The tests in a file. Of those in one another, only the outermost, if `outermost`. */
export function testsIn(uri: monaco.Uri, outermost = false): TestNode[] {
  const address = uri.toString();
  const here = [...allTests()].filter((node) => node.info.uri?.toString() === address);
  if (!outermost) return here;
  const keys = new Set(here.map(({ key }) => key));
  return here.filter((node) => {
    for (let above = node.parent; above; above = above.parent) if (keys.has(above.key)) return false;
    return true;
  });
}

/** The innermost test around a line, else the one that starts next before it. */
export function testAt(uri: monaco.Uri, line: number): TestNode[] {
  const placed = testsIn(uri).filter((node) => node.info.range);
  const around = placed.filter(({ info }) => info.range!.startLineNumber <= line && info.range!.endLineNumber >= line);
  const found = around.length ? around : placed.filter(({ info }) => info.range!.startLineNumber <= line);
  const last = Math.max(...found.map(({ info }) => info.range!.startLineNumber));
  const nearest = found.filter(({ info }) => info.range!.startLineNumber === last);
  // A test that is made from others has them on the same line.
  return nearest.filter((node) => !nearest.includes(node.parent!));
}

// ---- Ways to run them ----

export interface Profile extends ProfileData {
  controller: TestController;
}

export const profilesOf = (controller: TestController, kind?: ProfileKind): Profile[] => controller.profiles.filter((profile) => !kind || profile.kind === kind).map((profile) => ({ ...profile, controller }));

/** Those that run when the user names none. */
export function defaultProfiles(controller: TestController, kind: ProfileKind): Profile[] {
  const all = profilesOf(controller, kind);
  const chosen = all.filter(({ isDefault }) => isDefault);
  return chosen.length ? chosen : all.slice(0, 1);
}

/** What of a test a profile can run: all of it, or what in it has the profile's tag. */
export function runnable(node: TestNode, { tag }: Pick<ProfileData, "tag">): TestNode[] {
  if (tag === undefined || node.info.tags.includes(tag)) return [node];
  return [...node.children.values()].flatMap((child) => runnable(child, { tag }));
}

export const canRun = (node: TestNode, kind: ProfileKind): boolean => profilesOf(node.controller, kind).some((profile) => runnable(node, profile).length > 0);

/** Whether any test can be run in this way. */
export const anyProfile = (kind: ProfileKind): boolean => controllers.value.some((controller) => controller.profiles.some((profile) => profile.kind === kind));
