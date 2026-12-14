// Runs tests (SRS EXT-6): finds out which ways of running them apply, asks
// their extensions, and takes in what these say of it.

import { signal } from "@preact/signals";
import { plural, t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import type { ProfileKind, TestKey, TestState } from "../../extension-host/protocol/tests";
import { isCancelled } from "../../extension-host/protocol/rpc";
import { errorMessage } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { saveFile } from "../editor/editorActions";
import { unsaved } from "../editor/documents";
import { notifications } from "../notifications/notifications";
import { requestTrust } from "../trust/trust";
import { shownCoverage } from "./coverage";
import { addResult, changed, TestResult, type FileCoverage, type Place, type TestMessage } from "./results";
import { controllers, defaultProfiles, findTest, profilesOf, runnable, type Profile, type TestController, type TestNode } from "./tests";

/** What was asked for, so that it can be again. */
interface Wish {
  kind: ProfileKind;
  /** Undefined: all. */
  tests?: readonly TestKey[];
  profiles?: readonly { controller: string; handle: number }[];
}
const lastWish = signal<Wish | undefined>(undefined);

/** Tests that run again whenever something changes, until the user ends that. */
interface Continuous {
  /** Undefined: all. */
  test: TestKey | undefined;
  stop(): void;
}
export const continuous = signal<readonly Continuous[]>([]);

/** What a request becomes: its result, or a new one for each run. */
const requests = new Map<number, { result: TestResult } | { each: () => TestResult }>();
/** The results of the runs that go on. */
const runs = new Map<number, TestResult>();
let nextRequest = 0;

/** A run began, or a test failed: the views may come up. */
export const hooks = { started: (_result: TestResult) => undefined as void, failed: (_result: TestResult) => undefined as void };

const TITLES: Record<ProfileKind, string> = { run: t("Run"), debug: t("Debug"), coverage: t("Run with Coverage") };

interface Part {
  profile: Profile;
  include: readonly TestNode[] | undefined;
}

function partsOf(kind: ProfileKind, tests: readonly TestNode[] | undefined, profiles: readonly Profile[] | undefined): Part[] {
  const asked = tests ? [...new Set(tests.map(({ controller }) => controller))] : controllers.peek();
  return asked.flatMap((controller) => {
    const own = tests?.filter((test) => test.controller === controller) ?? [...controller.top.values()];
    const all = profiles ? profiles.filter((profile) => profile.controller === controller) : defaultProfiles(controller, kind);
    return all.flatMap((profile): Part[] => {
      if (!tests && profile.tag === undefined) return [{ profile, include: undefined }];
      const include = own.flatMap((test) => runnable(test, profile));
      return include.length ? [{ profile, include }] : [];
    });
  });
}

async function mayRun(): Promise<boolean> {
  if (!(await requestTrust("Tests are programs of this workspace."))) return false;
  if (settingValue("testing.saveBeforeTest", true)) for (const file of unsaved.peek()) if (!file.isUntitled) await saveFile(file);
  return true;
}

function nameOf(kind: ProfileKind, tests: readonly TestNode[] | undefined): string {
  const what = !tests ? t("all tests") : tests.length === 1 ? tests[0]!.info.label : plural(tests.length, "1 test", "{0} tests");
  return `${TITLES[kind]}: ${what}`;
}

async function ask({ profile, include }: Part, id: number, again: boolean, token: monaco.CancellationToken): Promise<void> {
  await profile.controller.actions.run({ id, profile: profile.handle, include: include?.map(({ key }) => key), exclude: [], continuous: again }, token);
}

/** Done when they are. Undefined if nothing could be run. */
export async function runTests(kind: ProfileKind, tests?: readonly TestNode[], profiles?: readonly Profile[]): Promise<TestResult | undefined> {
  const parts = partsOf(kind, tests, profiles);
  if (!parts.length) {
    notifications.info(kind === "run" ? t("No tests can be run here.") : kind === "debug" ? t("No tests can be debugged here.") : t("No tests can be run with coverage here."), { source: t("Testing") });
    return undefined;
  }
  if (!(await mayRun())) return undefined;
  lastWish.value = { kind, tests: tests?.map(({ key }) => key), profiles: profiles?.map(({ controller, handle }) => ({ controller: controller.id, handle })) };
  const result = new TestResult(nameOf(kind, tests), kind);
  const source = new monaco.CancellationTokenSource();
  result.onCancel = () => source.cancel();
  result.open = true;
  addResult(result);
  hooks.started(result);
  await Promise.all(
    parts.map(async (part) => {
      const id = ++nextRequest;
      requests.set(id, { result });
      try {
        await ask(part, id, false, source.token);
      } catch (error) {
        // Its runs end when the extension is done with them.
        if (isCancelled(error)) return;
        result.print(`${errorMessage(error)}\r\n`);
        notifications.error(t("The tests of {0} cannot be run: {1}", part.profile.controller.label, errorMessage(error)), { source: t("Testing") });
      }
      requests.delete(id);
    }),
  );
  result.open = false;
  result.settle();
  changed();
  return result;
}

/** Those that are still there of what was asked for last. */
export async function runAgain(kind?: ProfileKind): Promise<void> {
  const wish = lastWish.peek();
  if (!wish) return void (await runTests(kind ?? "run"));
  const tests = wish.tests?.flatMap((key) => findTest(key) ?? []);
  const same = kind === undefined || kind === wish.kind;
  const profiles = same ? wish.profiles?.flatMap(({ controller, handle }) => controllers.peek().flatMap((one) => (one.id === controller ? profilesOf(one).filter((profile) => profile.handle === handle) : []))) : undefined;
  await runTests(kind ?? wish.kind, tests, profiles?.length ? profiles : undefined);
}

export async function startContinuous(test?: TestNode): Promise<void> {
  const parts = partsOf("run", test && [test], undefined).flatMap((part) => {
    if (part.profile.continuous) return [part];
    // Another way to run them may be able to.
    const other = profilesOf(part.profile.controller, "run").find((profile) => profile.continuous);
    return other ? [{ ...part, profile: other }] : [];
  });
  if (!parts.length) return void notifications.info(t("No tests here can be run again by themselves."), { source: t("Testing") });
  if (!(await mayRun())) return;
  const source = new monaco.CancellationTokenSource();
  const one: Continuous = {
    test: test?.key,
    stop: () => {
      source.cancel();
      continuous.value = continuous.peek().filter((other) => other !== one);
    },
  };
  continuous.value = [...continuous.peek(), one];
  const each = () => {
    const result = new TestResult(t("{0} (continuous)", nameOf("run", test && [test])), "run");
    addResult(result);
    return result;
  };
  for (const part of parts) {
    const id = ++nextRequest;
    requests.set(id, { each });
    source.token.onCancellationRequested(() => requests.delete(id));
    void ask(part, id, true, source.token).catch((error: unknown) => {
      if (isCancelled(error)) return;
      notifications.error(t("The tests of {0} cannot be run: {1}", part.profile.controller.label, errorMessage(error)), { source: t("Testing") });
      one.stop();
    });
  }
}

export const continuousFor = (key: TestKey | undefined): Continuous | undefined => continuous.value.find(({ test }) => test === key);

// ---- What extensions say ----

export function runStarted(run: number, controller: TestController, { name, request, kind }: { name?: string; request?: number; kind?: ProfileKind }): void {
  const asked = request === undefined ? undefined : requests.get(request);
  let result = asked && ("result" in asked ? asked.result : asked.each());
  // It began only after the user had ended it.
  if (result?.ended && result.cancelled) return;
  if (!result || result.ended) {
    result = new TestResult(name ?? controller.label, kind);
    addResult(result);
    hooks.started(result);
  }
  result.runs.set(run, controller);
  result.known.set(run, controller);
  runs.set(run, result);
  changed();
}

export function testChanged(run: number, key: TestKey, state: TestState, duration: number | undefined, messages: readonly TestMessage[]): void {
  const result = runs.get(run);
  if (!result) return;
  result.setState(key, state, duration, messages);
  if (state === "failed" || state === "errored") hooks.failed(result);
  changed();
}

export function printed(run: number, text: string, key: TestKey | undefined, place: Place | undefined): void {
  runs.get(run)?.print(text, key, place);
  changed();
}

export function covered(run: number, coverage: FileCoverage): void {
  const result = runs.get(run);
  if (!result) return;
  result.coverage.set(coverage.uri.toString(), coverage);
  shownCoverage.value = result;
  changed();
}

export function runEnded(run: number): void {
  const result = runs.get(run);
  runs.delete(run);
  if (!result) return;
  result.runs.delete(run);
  result.settle();
  changed();
}

/** The extension is gone, and its runs with it. */
export function controllerGone(controller: TestController): void {
  for (const [run, result] of [...runs]) if (result.known.get(run) === controller) runEnded(run);
  for (const one of continuous.peek()) if (one.test?.startsWith(`${controller.id}\0`)) one.stop();
}
