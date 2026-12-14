// How tests went (SRS EXT-6): each run has a result, with the states of its
// tests, their messages, what was printed, and what was covered.

import { batch, signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { t } from "../../base/l10n";
import type { monaco } from "../../editor-core/monaco";
import type { CountData, ProfileKind, TestKey, TestState } from "../../extension-host/protocol/tests";
import { announce } from "../accessibility/announce";
import { findTest, type TestController, type TestNode } from "./tests";

export interface Place {
  uri: monaco.Uri;
  range?: monaco.Range;
}

export interface TestMessage {
  text: string | monaco.IMarkdownString;
  expected?: string;
  actual?: string;
  place?: Place;
  context?: string;
  stack?: readonly { label: string; uri?: monaco.Uri; line?: number; column?: number }[];
  /** What commands of its menu are given. */
  argument: unknown;
}

export interface Outcome {
  key: TestKey;
  /** What it was called then. */
  label: string;
  state: TestState;
  duration?: number;
  messages: readonly TestMessage[];
}

export interface FileCoverage {
  /** The run that knows more of it. */
  run: number;
  controller: TestController;
  id: number;
  uri: monaco.Uri;
  statements: CountData;
  branches?: CountData;
  declarations?: CountData;
  tests?: readonly TestKey[];
}

/** The output of a run is cut at the start beyond this. */
const MOST_OUTPUT = 2_000_000;
/** Older results are forgotten. */
const MOST_RESULTS = 30;

/** Grows when a state or a result is different. */
export const resultsVersion = signal(0);
/** The last one first. */
export const results = signal<readonly TestResult[]>([]);
/** How each test went last. */
const outcomes = new Map<TestKey, { result: TestResult; outcome: Outcome }>();
/** Tests that have changed since. */
const outdated = new Set<TestKey>();

const cancelled = new Emitter<TestResult>();
/** The user ends a run: so does what belongs to it, such as a debug session. */
export const onDidCancel = cancelled.event;

let count = 0;

export class TestResult {
  readonly number = ++count;
  readonly startedAt = new Date();
  readonly tests = new Map<TestKey, Outcome>();
  readonly output: { text: string; key?: TestKey; place?: Place }[] = [];
  readonly coverage = new Map<string, FileCoverage>();
  /** Its runs in the host that go on, with who began them. */
  readonly runs = new Map<number, TestController>();
  /** All that there were. */
  readonly known = new Map<number, TestController>();
  ended = false;
  /** Set by who began it. */
  onCancel: (() => void) | undefined;
  /** More may come, though none of its runs goes on. */
  open = false;
  cancelled = false;
  private size = 0;

  constructor(
    readonly name: string,
    readonly kind: ProfileKind | undefined,
  ) {}

  setState(key: TestKey, state: TestState, duration: number | undefined, messages: readonly TestMessage[]): void {
    if (this.ended) return;
    const before = this.tests.get(key);
    // It can fail in several ways, one after the other.
    const all = before ? [...before.messages, ...messages] : messages;
    const outcome: Outcome = { key, label: findTest(key)?.info.label ?? before?.label ?? key.slice(key.lastIndexOf("\0") + 1), state, duration: duration ?? before?.duration, messages: all };
    this.tests.set(key, outcome);
    const last = outcomes.get(key);
    if (!last || last.result.number <= this.number) outcomes.set(key, { result: this, outcome });
    outdated.delete(key);
  }

  print(text: string, key?: TestKey, place?: Place): void {
    this.output.push({ text, key, place });
    this.size += text.length;
    while (this.size > MOST_OUTPUT && this.output.length > 1) this.size -= this.output.shift()!.text.length;
  }
  /** What was printed, or only for one test. */
  textOf(key?: TestKey): string {
    return this.output
      .filter((one) => key === undefined || one.key === key)
      .map(({ text }) => text)
      .join("");
  }

  cancel(): void {
    if (this.ended) return;
    // The extension did not listen the first time.
    if (this.cancelled) return this.end();
    this.cancelled = true;
    this.onCancel?.();
    for (const [run, controller] of this.runs) controller.actions.cancel(run);
    cancelled.fire(this);
    changed();
  }

  settle(): void {
    if (!this.open && !this.runs.size) this.end();
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    // Those that were never run have what they had before.
    for (const [key, { state }] of [...this.tests]) {
      if (state !== "queued" && state !== "running") continue;
      this.tests.delete(key);
      if (outcomes.get(key)?.result === this) restore(key);
    }
    const { passed, failed, skipped } = this.counts();
    announce(skipped ? t("Tests are done: {0} passed, {1} failed, {2} left out", passed, failed, skipped) : t("Tests are done: {0} passed, {1} failed", passed, failed), { about: "tests" });
    changed();
  }

  counts(): Record<"passed" | "failed" | "skipped" | "running", number> {
    const found = { passed: 0, failed: 0, skipped: 0, running: 0 };
    for (const { key, state } of this.tests.values()) {
      // One that has others in it is their sum.
      const node = findTest(key);
      if (node?.children.size && [...node.children.keys()].some((child) => this.tests.has(child))) continue;
      if (state === "passed" || state === "skipped") found[state]++;
      else if (state === "failed" || state === "errored") found.failed++;
      else found.running++;
    }
    return found;
  }
}

function restore(key: TestKey): void {
  outcomes.delete(key);
  for (const result of results.peek()) {
    const outcome = result.tests.get(key);
    if (!outcome) continue;
    outcomes.set(key, { result, outcome });
    return;
  }
}

/** How long what is drawn may be behind, in ms: thousands of tests may end in a second. */
const PAUSE = 30;
let waiting = false;
export function changed(): void {
  if (waiting) return;
  waiting = true;
  setTimeout(() => {
    waiting = false;
    resultsVersion.value++;
  }, PAUSE);
}

export function addResult(result: TestResult): void {
  const all = [result, ...results.peek()];
  for (const old of all.slice(MOST_RESULTS)) forget(old);
  batch(() => {
    results.value = all.slice(0, MOST_RESULTS);
    changed();
  });
}

function forget(result: TestResult): void {
  for (const [run, controller] of result.known) controller.actions.forget(run);
  for (const [key, one] of [...outcomes]) if (one.result === result) outcomes.delete(key);
}

/** Forgets all that are not going on. */
export function clearResults(): void {
  const [done, going] = [results.peek().filter(({ ended }) => ended), results.peek().filter(({ ended }) => !ended)];
  results.value = going;
  done.forEach(forget);
  outdated.clear();
  changed();
}

export function setOutdated(controller: string, keys: readonly TestKey[] | undefined): void {
  for (const key of outcomes.keys()) if (keys ? keys.some((one) => key === one || key.startsWith(`${one}\0`)) : key.startsWith(`${controller}\0`)) outdated.add(key);
  changed();
}
export const isOutdated = (key: TestKey): boolean => outdated.has(key);

export const lastOutcome = (key: TestKey): { result: TestResult; outcome: Outcome } | undefined => outcomes.get(key);

/** What counts more, when a test has others in it. */
const ORDER: readonly (TestState | undefined)[] = ["running", "errored", "failed", "queued", "passed", "skipped", undefined];

let cache = new Map<TestKey, TestState | undefined>();
let cached = "";
/** How a test went, with all that is in it. `version`: of the tests and the results. */
export function stateOf(node: TestNode, version: string): TestState | undefined {
  if (cached !== version) {
    cache = new Map();
    cached = version;
  }
  if (cache.has(node.key)) return cache.get(node.key);
  let state = outcomes.get(node.key)?.outcome.state;
  for (const child of node.children.values()) {
    const other = stateOf(child, version);
    if (ORDER.indexOf(other) < ORDER.indexOf(state)) state = other;
  }
  cache.set(node.key, state);
  return state;
}

/** Those that failed last, without those that only have such in them. */
export function failedTests(): TestKey[] {
  return [...outcomes].filter(([key, { outcome }]) => (outcome.state === "failed" || outcome.state === "errored") && findTest(key)).map(([key]) => key).filter((key, _, all) => !all.some((other) => other.startsWith(`${key}\0`)));
}

/** Of all tests that have nothing in them. */
export function summary(nodes: Iterable<TestNode>): { passed: number; failed: number; skipped: number; all: number } {
  const found = { passed: 0, failed: 0, skipped: 0, all: 0 };
  for (const { key, children } of nodes) {
    if (children.size) continue;
    found.all++;
    const state = outcomes.get(key)?.outcome.state;
    if (state === "passed" || state === "skipped") found[state]++;
    else if (state === "failed" || state === "errored") found.failed++;
  }
  return found;
}
