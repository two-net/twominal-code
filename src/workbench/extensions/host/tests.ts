// Tests of extensions (SRS EXT-6), as the Testing view has them.

import type { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import { Reference } from "../../../extension-host/client/sharedTypes";
import { TEST, type PlaceData, type TestData, type TestMessageData, type WindowTests } from "../../../extension-host/protocol/tests";
import { changed, setOutdated, type Place, type TestMessage } from "../../testing/results";
import { controllerGone, covered, printed, runEnded, runStarted, testChanged } from "../../testing/runTests";
import { addController, controllers, TestController, testsVersion, type TestInfo } from "../../testing/tests";
import { monacoRange, monacoUri } from "./documents";

const placeOf = (place: PlaceData | undefined): Place | undefined => place && { uri: monacoUri(place.uri), range: place.range && monacoRange(place.range) };
const infoOf = ({ uri, range, error, ...rest }: TestData): TestInfo => ({ ...rest, uri: uri && monacoUri(uri), range: range && monacoRange(range), error: error as monaco.IMarkdownString | undefined });

const messageOf = ({ message, place, stack, ...rest }: TestMessageData, argument: unknown): TestMessage => ({
  ...rest,
  text: message as monaco.IMarkdownString,
  place: placeOf(place),
  stack: stack?.map(({ uri, line, column, label }) => ({ label, uri: uri && monacoUri(uri), line: line === undefined ? undefined : line + 1, column: column === undefined ? undefined : column + 1 })),
  argument,
});

export function testServices({ host, store }: HostRun): WindowTests {
  const known = new Map<string, TestController & { dispose(): void }>();
  const runs = new Map<number, TestController>();
  const remove = (id: string) => {
    const controller = known.get(id);
    if (!controller) return;
    known.delete(id);
    controller.dispose();
    controllerGone(controller);
  };
  store.add({ dispose: () => [...known.keys()].forEach(remove) });
  return {
    onController: (id, { extension, label, refreshable }) => {
      let controller = known.get(id);
      if (!controller) {
        const { tests } = host;
        const made = new TestController(id, extension, {
          run: (request, token) => tests.run({ ...request, controller: id }, token),
          resolve: (key) => tests.resolve(key),
          refresh: (token) => tests.refresh(id, token),
          configure: (profile) => tests.configure(id, profile),
          setDefault: (profile, isDefault) => tests.onDefault(id, profile, isDefault),
          cancel: (run) => tests.onCancel(run),
          coverage: (run, coverage, test) => tests.coverage(run, coverage, test),
          forget: (run) => tests.onRunGone(run),
        });
        controller = Object.assign(made, addController(made));
        known.set(id, controller);
      }
      controller.label = label;
      controller.refreshable = refreshable;
      testsVersion.value++;
    },
    onControllerGone: remove,
    onProfiles: (id, profiles) => {
      const controller = known.get(id);
      if (!controller) return;
      controller.profiles = profiles;
      // Who looks at which there are looks at the list of controllers.
      controllers.value = [...controllers.peek()];
      testsVersion.value++;
    },
    onTests: (id, changes) => {
      known.get(id)?.apply(changes.map(({ key, data }) => ({ key, info: data && infoOf(data) })));
      changed();
    },
    onRun: (run, { controller: id, ...data }) => {
      const controller = known.get(id);
      if (!controller) return;
      runs.set(run, controller);
      runStarted(run, controller, data);
    },
    onEvents: (run, events) => {
      for (const event of events) {
        if (event.kind === "output") printed(run, event.text, event.key, placeOf(event.place));
        else if (event.kind === "coverage") {
          const { uri, ...rest } = event.coverage;
          covered(run, { ...rest, uri: monacoUri(uri), run, controller: runs.get(run)! });
        } else {
          const { key, state, duration, first, messages } = event;
          testChanged(run, key, state, duration, messages.map((message, i) => messageOf(message, new Reference(TEST.message, [run, key, first + i]))));
        }
      }
    },
    onRunEnd: runEnded,
    onOutdated: setOutdated,
  };
}
