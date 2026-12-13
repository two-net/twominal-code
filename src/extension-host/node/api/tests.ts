// The `tests` namespace (SRS EXT-6): controllers with tests in a tree,
// profiles that run them, and runs that say how it went.

import type * as vscode from "vscode";
import { idsOf, TEST, testKey, type CountData, type CoverageDetail, type HostTests, type PlaceData, type ProfileData, type ProfileKind, type TestChange, type TestData, type TestEvent, type TestKey, type TestMessageData, type TestState } from "../../protocol/tests";
import type { RangeData } from "../../protocol/services";
import { asUri, fromMarkdown, fromRange, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import { registerReference } from "../references";
import { TestRunProfileKind } from "./enums";
import { CancellationTokenSource, EventEmitter, reportError } from "./events";
import { StatementCoverage, TestRunRequest } from "./objects";
import { extend, observed, soon } from "./observed";

const KINDS: Record<number, ProfileKind> = { [TestRunProfileKind.Run]: "run", [TestRunProfileKind.Debug]: "debug", [TestRunProfileKind.Coverage]: "coverage" };

const rangeOf = (place: vscode.Position | vscode.Range): RangeData => ("start" in place ? fromRange(place) : [place.line, place.character, place.line, place.character]);
const placeOf = (location: vscode.Location | undefined): PlaceData | undefined => location && { uri: location.uri, range: location.range && rangeOf(location.range) };
const countOf = (count: vscode.TestCoverageCount): CountData => [count.covered, count.total];

// ---- Tests ----

/** What the host knows about a test beside its object. */
interface Entry {
  readonly object: vscode.TestItem;
  readonly controller: Controller;
  readonly children: Collection;
  /** Where it is. Undefined while it is nowhere. */
  within: Collection | undefined;
  data(): TestData;
}

const entries = new WeakMap<vscode.TestItem, Entry>();
function entryOf(item: vscode.TestItem): Entry {
  const entry = entries.get(item);
  if (!entry) throw new Error("A test item has to come from `createTestItem` of its controller.");
  return entry;
}

/** Undefined while the test is nowhere. */
function keyOf(item: vscode.TestItem): TestKey | undefined {
  const above = entryOf(item).within?.key();
  return above && testKey([...above, item.id]);
}

class Collection implements vscode.TestItemCollection {
  private items = new Map<string, vscode.TestItem>();

  constructor(
    private readonly controller: Controller,
    /** The test that has it. None: the controller does. */
    readonly owner: vscode.TestItem | undefined,
  ) {}

  get size(): number {
    return this.items.size;
  }
  [Symbol.iterator](): Iterator<[id: string, testItem: vscode.TestItem]> {
    return this.items[Symbol.iterator]();
  }
  get(id: string): vscode.TestItem | undefined {
    return this.items.get(id);
  }
  forEach(callback: (item: vscode.TestItem, collection: vscode.TestItemCollection) => unknown, thisArg?: unknown): void {
    for (const item of this.items.values()) callback.call(thisArg, item, this);
  }

  /** The key of what it belongs to. Undefined if that is nowhere. */
  key(): TestKey[] | undefined {
    if (!this.owner) return [this.controller.id];
    const above = entryOf(this.owner).within?.key();
    return above && [...above, this.owner.id];
  }

  private checked(item: vscode.TestItem): Entry {
    const entry = entryOf(item);
    if (entry.controller !== this.controller) throw new Error(`The test item '${item.id}' is of another controller.`);
    for (let above = this.owner; above; above = above.parent) if (above === item) throw new Error(`The test item '${item.id}' cannot be in itself.`);
    return entry;
  }

  add(item: vscode.TestItem): void {
    const entry = this.checked(item);
    const before = this.items.get(item.id);
    if (before === item) return;
    if (before) this.leave(before);
    entry.within?.delete(item.id);
    this.items.set(item.id, item);
    entry.within = this;
    this.touch(item);
  }
  delete(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    this.leave(item);
    this.items.delete(id);
  }
  replace(items: readonly vscode.TestItem[]): void {
    const next = new Set<string>();
    for (const item of items) {
      this.checked(item);
      if (next.has(item.id)) throw new Error(`There are two test items with the id '${item.id}'.`);
      next.add(item.id);
    }
    for (const id of [...this.items.keys()]) if (!next.has(id)) this.delete(id);
    for (const item of items) this.add(item);
    // In the order that was given.
    this.items = new Map(items.map((item) => [item.id, item]));
  }

  private leave(item: vscode.TestItem): void {
    this.touch(item);
    entryOf(item).within = undefined;
  }
  /** A test and all that is in it may be another than the window knows. */
  private touch(item: vscode.TestItem): void {
    const above = this.key();
    if (!above) return;
    const visit = (one: vscode.TestItem, ids: readonly string[]) => {
      const own = [...ids, one.id];
      this.controller.touch(testKey(own));
      for (const [, child] of one.children) visit(child, own);
    };
    visit(item, above);
  }
}

// ---- Controllers ----

interface Profile {
  readonly handle: number;
  readonly object: vscode.TestRunProfile;
  readonly changed: EventEmitter<boolean>;
  readonly fields: { isDefault: boolean };
}

class Controller {
  readonly items = new Collection(this, undefined);
  readonly profiles = new Map<number, Profile>();
  gone = false;
  /** What may have changed since the window was told. */
  private readonly touched = new Set<TestKey>();
  /** What the window knows, as text. */
  private readonly sent = new Map<TestKey, string>();
  private readonly later = soon(() => this.flush());

  constructor(
    private readonly host: Host,
    readonly extension: Extension,
    readonly id: string,
  ) {}

  find(key: TestKey): vscode.TestItem | undefined {
    const [, ...ids] = idsOf(key);
    let items: vscode.TestItemCollection = this.items;
    let found: vscode.TestItem | undefined;
    for (const id of ids) {
      found = items.get(id);
      if (!found) return undefined;
      items = found.children;
    }
    return found;
  }

  touch(key: TestKey): void {
    this.touched.add(key);
    this.later();
  }

  /** Extensions often replace all their tests, with most of them as they were. Only what is different goes to the window. */
  flush(): void {
    if (this.gone || !this.touched.size) return;
    const changes: TestChange[] = [];
    for (const key of this.touched) {
      const item = this.find(key);
      if (!item) {
        if (this.sent.delete(key)) changes.push({ key });
        continue;
      }
      const data = entryOf(item).data();
      const text = JSON.stringify(data);
      if (this.sent.get(key) === text) continue;
      this.sent.set(key, text);
      changes.push({ key, data });
    }
    this.touched.clear();
    if (changes.length) this.host.window.tests.onTests(this.id, changes);
  }

  createItem(id: string, label: string, uri?: vscode.Uri): vscode.TestItem {
    const fields = {
      label: String(label),
      description: undefined as string | undefined,
      sortText: undefined as string | undefined,
      range: undefined as vscode.Range | undefined,
      error: undefined as string | vscode.MarkdownString | undefined,
      tags: [] as readonly vscode.TestTag[],
      canResolveChildren: false,
      busy: false,
    };
    const item = observed(fields, () => {
      const key = keyOf(item);
      if (key !== undefined) this.touch(key);
    }) as vscode.TestItem;
    const children = new Collection(this, item);
    const entry: Entry = {
      object: item,
      controller: this,
      children,
      within: undefined,
      data: () => ({
        label: String(fields.label),
        description: fields.description,
        sortText: fields.sortText ?? undefined,
        uri,
        range: fields.range && fromRange(fields.range),
        tags: (fields.tags ?? []).map((tag) => tag.id),
        resolvable: !!fields.canResolveChildren,
        busy: !!fields.busy,
        error: fields.error ? fromMarkdown(fields.error) : undefined,
      }),
    };
    entries.set(item, entry);
    return extend(item, {
      id: String(id),
      uri,
      children: children as vscode.TestItemCollection,
      get parent() {
        return entry.within?.owner;
      },
    });
  }
}

// ---- Runs ----

interface Run {
  readonly controller: Controller;
  readonly object: vscode.TestRun;
  readonly profile: vscode.TestRunProfile | undefined;
  readonly cancel: () => void;
  readonly disposed: EventEmitter<void>;
  /** For the menus of messages. */
  readonly messages: Map<TestKey, readonly vscode.TestMessage[]>;
  readonly coverage: Map<number, vscode.FileCoverage>;
}

export class Tests {
  private readonly controllers = new Map<string, Controller>();
  private readonly handlers = new WeakMap<Controller, { resolve: () => vscode.TestController["resolveHandler"]; refresh: () => vscode.TestController["refreshHandler"] }>();
  /** What the user asked for, by the object that the extension got. */
  private readonly requests = new WeakMap<vscode.TestRunRequest, { id: number; token: vscode.CancellationToken }>();
  private readonly runs = new Map<number, Run>();
  private readonly runIds = new WeakMap<vscode.TestRun, number>();
  private nextId = 0;

  constructor(private readonly host: Host) {
    registerReference(TEST.item, (data) => this.itemOf(data as TestKey));
    registerReference(TEST.message, (data) => {
      const [run, key, index] = data as [number, TestKey, number];
      const message = this.runs.get(run)?.messages.get(key)?.[index];
      return message && { test: this.itemOf(key), message };
    });
  }

  /** The window's number for a run, for a debug session that belongs to it. */
  idOfRun = (run: vscode.TestRun | undefined): number | undefined => run && this.runIds.get(run);

  private itemOf(key: TestKey): vscode.TestItem | undefined {
    return this.controllers.get(idsOf(key)[0]!)?.find(key);
  }
  private controllerOf(id: string): Controller {
    const controller = this.controllers.get(id);
    if (!controller) throw new Error(`The test controller '${id}' is not there any more.`);
    return controller;
  }
  private profileOf(controller: Controller, handle: number): Profile {
    const profile = controller.profiles.get(handle);
    if (!profile) throw new Error("This way to run tests is not there any more.");
    return profile;
  }

  readonly service: HostTests = {
    run: async ({ id, controller: controllerId, profile: handle, include, exclude, continuous }, token) => {
      const controller = this.controllerOf(controllerId);
      const { object: profile } = this.profileOf(controller, handle);
      const found = (keys: readonly TestKey[]) => keys.flatMap((key) => controller.find(key) ?? []);
      const included = include && found(include);
      // They went while the user clicked.
      if (included && !included.length) return;
      const request = Object.freeze(new TestRunRequest(included, exclude.length ? found(exclude) : undefined, profile, continuous));
      const given = tokenFor(token);
      this.requests.set(request, { id, token: given });
      await controller.extension.run(() => profile.runHandler(request, given));
    },
    resolve: async (key) => {
      const controller = this.controllerOf(idsOf(key)[0]!);
      const item = controller.find(key);
      const handler = this.handlers.get(controller)?.resolve();
      if (item && handler) await controller.extension.run(() => handler(item));
    },
    refresh: async (id, token) => {
      const controller = this.controllerOf(id);
      const handler = this.handlers.get(controller)?.refresh();
      if (handler) await controller.extension.run(() => handler(tokenFor(token)));
    },
    configure: async (id, handle) => {
      const controller = this.controllerOf(id);
      const { object } = this.profileOf(controller, handle);
      await controller.extension.run(() => object.configureHandler?.());
    },
    onDefault: (id, handle, isDefault) => {
      const profile = this.controllers.get(id)?.profiles.get(handle);
      if (!profile || profile.fields.isDefault === isDefault) return;
      profile.fields.isDefault = isDefault;
      profile.changed.fire(isDefault);
    },
    onCancel: (id) => this.runs.get(id)?.cancel(),
    coverage: async (id, coverage, test, token) => {
      const run = this.runs.get(id);
      const file = run?.coverage.get(coverage);
      if (!run || !file) return [];
      const { controller, profile, object } = run;
      const item = test === undefined ? undefined : controller.find(test);
      const details = await controller.extension.run(() =>
        item && profile?.loadDetailedCoverageForTest ? profile.loadDetailedCoverageForTest(object, file, item, tokenFor(token)) : profile?.loadDetailedCoverage?.(object, file, tokenFor(token)),
      );
      return (details ?? []).map(detailOf);
    },
    onRunGone: (id) => {
      const run = this.runs.get(id);
      this.runs.delete(id);
      run?.disposed.fire();
      run?.disposed.dispose();
    },
  };

  private create(extension: Extension, id: string, label: string): vscode.TestController {
    if (this.controllers.has(id)) throw new Error(`There is a test controller with the id '${id}' already.`);
    const { tests } = this.host.window;
    const controller = new Controller(this.host, extension, id);
    this.controllers.set(id, controller);

    const fields = { label: String(label), refreshHandler: undefined as vscode.TestController["refreshHandler"] };
    const tell = () => !controller.gone && tests.onController(id, { extension: extension.id, label: String(fields.label), refreshable: !!fields.refreshHandler });
    let resolveHandler: vscode.TestController["resolveHandler"];
    let asked = false;
    // At first the handler is asked for what is at the top.
    const askOnce = soon(() => {
      if (asked || controller.gone || !resolveHandler) return;
      asked = true;
      void (async () => extension.run(() => resolveHandler?.(undefined)))().catch(reportError);
    });
    this.handlers.set(controller, { resolve: () => resolveHandler, refresh: () => fields.refreshHandler });
    tell();

    return extend(observed(fields, soon(tell)), {
      id,
      items: controller.items as vscode.TestItemCollection,
      get resolveHandler() {
        return resolveHandler;
      },
      set resolveHandler(handler: vscode.TestController["resolveHandler"]) {
        resolveHandler = handler;
        askOnce();
      },
      createTestItem: (item: string, itemLabel: string, uri?: vscode.Uri) => controller.createItem(String(item), itemLabel, uri && asUri(uri)),
      createRunProfile: (profileLabel: string, kind: vscode.TestRunProfileKind, runHandler: vscode.TestRunProfile["runHandler"], isDefault = false, tag?: vscode.TestTag, supportsContinuousRun = false) =>
        this.createProfile(controller, { label: profileLabel, kind, runHandler, isDefault, tag, supportsContinuousRun }),
      createTestRun: (request: vscode.TestRunRequest, name?: string, persist = true) => this.createRun(controller, request, name, persist),
      invalidateTestResults: (items?: vscode.TestItem | readonly vscode.TestItem[]) => {
        controller.flush();
        const keys = items && [items].flat().flatMap((item: vscode.TestItem) => keyOf(item) ?? []);
        tests.onOutdated(id, keys);
      },
      dispose: () => {
        if (controller.gone) return;
        controller.gone = true;
        this.controllers.delete(id);
        tests.onControllerGone(id);
      },
    });
  }

  private createProfile(controller: Controller, given: Pick<vscode.TestRunProfile, "label" | "kind" | "runHandler" | "isDefault" | "tag" | "supportsContinuousRun">): vscode.TestRunProfile {
    const { kind, ...rest } = given;
    if (!KINDS[kind]) throw new Error("Illegal argument: kind must be a TestRunProfileKind");
    const handle = ++this.nextId;
    const changed = new EventEmitter<boolean>();
    const fields = { ...rest, configureHandler: undefined as vscode.TestRunProfile["configureHandler"] };
    const send = soon(() => {
      if (controller.gone) return;
      this.host.window.tests.onProfiles(
        controller.id,
        [...controller.profiles].map(([number, { object: one }]): ProfileData => ({ handle: number, label: String(one.label), kind: KINDS[one.kind]!, isDefault: !!one.isDefault, continuous: !!one.supportsContinuousRun, tag: one.tag?.id, configurable: !!one.configureHandler })),
      );
    });
    const object: vscode.TestRunProfile = extend(observed(fields, send), {
      kind,
      onDidChangeDefault: controller.extension.event(changed.event),
      dispose: () => {
        if (controller.profiles.delete(handle)) send();
      },
    });
    controller.profiles.set(handle, { handle, object, changed, fields });
    send();
    return object;
  }

  private createRun(controller: Controller, request: vscode.TestRunRequest, name: string | undefined, persist: boolean): vscode.TestRun {
    const { tests } = this.host.window;
    const id = ++this.nextId;
    const asked = this.requests.get(request);
    const source = new CancellationTokenSource(asked?.token);
    const messages: Run["messages"] = new Map();
    const coverage: Run["coverage"] = new Map();
    const disposed = new EventEmitter<void>();
    let ended = false;
    let events: TestEvent[] = [];
    const flush = () => {
      if (!events.length) return;
      // First the tests that the events are about.
      controller.flush();
      tests.onEvents(id, events);
      events = [];
    };
    const later = soon(flush);
    const send = (event: TestEvent) => {
      events.push(event);
      later();
    };
    const state = (item: vscode.TestItem, now: TestState, duration?: number, given?: vscode.TestMessage | readonly vscode.TestMessage[]) => {
      const key = keyOf(item);
      if (ended || key === undefined) return;
      const list = given === undefined ? [] : ([given].flat() as vscode.TestMessage[]);
      const before = messages.get(key) ?? [];
      if (list.length) messages.set(key, [...before, ...list]);
      send({ kind: "state", key, state: now, duration, first: before.length, messages: list.map(messageOf) });
    };
    const object: vscode.TestRun = Object.freeze({
      name,
      token: source.token,
      isPersisted: persist,
      onDidDispose: controller.extension.event(disposed.event),
      enqueued: (item: vscode.TestItem) => state(item, "queued"),
      started: (item: vscode.TestItem) => state(item, "running"),
      skipped: (item: vscode.TestItem) => state(item, "skipped"),
      passed: (item: vscode.TestItem, duration?: number) => state(item, "passed", duration),
      failed: (item: vscode.TestItem, message: vscode.TestMessage | readonly vscode.TestMessage[], duration?: number) => state(item, "failed", duration, message),
      errored: (item: vscode.TestItem, message: vscode.TestMessage | readonly vscode.TestMessage[], duration?: number) => state(item, "errored", duration, message),
      appendOutput: (text: string, location?: vscode.Location, item?: vscode.TestItem) => {
        if (!ended) send({ kind: "output", text: String(text), key: item && keyOf(item), place: placeOf(location) });
      },
      addCoverage: (file: vscode.FileCoverage) => {
        if (ended) return;
        // The same file again: it replaces what was said before.
        const known = [...coverage].find(([, one]) => one === file)?.[0];
        const number = known ?? ++this.nextId;
        coverage.set(number, file);
        const { uri, statementCoverage, branchCoverage, declarationCoverage, includesTests } = file;
        send({
          kind: "coverage",
          coverage: {
            id: number,
            uri,
            statements: countOf(statementCoverage),
            branches: branchCoverage && countOf(branchCoverage),
            declarations: declarationCoverage && countOf(declarationCoverage),
            tests: includesTests?.length ? includesTests.flatMap((item) => keyOf(item) ?? []) : undefined,
          },
        });
      },
      end: () => {
        if (ended) return;
        flush();
        ended = true;
        tests.onRunEnd(id);
      },
    });
    this.runs.set(id, { controller, object, profile: request.profile, cancel: () => source.cancel(), disposed, messages, coverage });
    this.runIds.set(object, id);
    tests.onRun(id, { controller: controller.id, name, request: asked?.id, kind: request.profile && KINDS[request.profile.kind], preserveFocus: request.preserveFocus !== false });
    return object;
  }

  api(extension: Extension): Api["tests"] {
    return { createTestController: (id, label) => this.create(extension, String(id), label) };
  }
}

function messageOf({ message, expectedOutput, actualOutput, location, contextValue, stackTrace }: vscode.TestMessage): TestMessageData {
  return {
    message: fromMarkdown(message ?? ""),
    expected: expectedOutput,
    actual: actualOutput,
    place: placeOf(location),
    context: contextValue,
    stack: stackTrace?.map(({ label, uri, position }) => ({ label, uri, line: position?.line, column: position?.character })),
  };
}

function detailOf(detail: vscode.FileCoverageDetail): CoverageDetail {
  const { executed, location } = detail;
  if (detail instanceof StatementCoverage || "branches" in detail) {
    const branches = (detail as vscode.StatementCoverage).branches ?? [];
    return { kind: "statement", executed, range: rangeOf(location), branches: branches.map((branch) => ({ executed: branch.executed, range: branch.location && rangeOf(branch.location), label: branch.label })) };
  }
  return { kind: "declaration", executed, range: rangeOf(location), name: (detail as vscode.DeclarationCoverage).name };
}
