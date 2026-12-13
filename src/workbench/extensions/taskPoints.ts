// The contribution points for tasks (SRS EXT-5): what problems look like in
// what they print, and their types. What a task of such a type runs, the
// extension's program says.

import { DisposableStore } from "../../base/event";
import { contributeMatcher, contributePattern } from "../tasks/problemMatcher";
import { contributeTaskType } from "../tasks/taskConfig";
import { contributionPoint, isObject, objects, text, texts } from "./contributions";

export function registerTaskPoints(): void {
  // Matchers name patterns, so the patterns come first.
  contributionPoint("problemPatterns", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const added = contributePattern(entry, (message) => extension.warn(message));
      if (added) store.add(added);
    }
    return store;
  });

  contributionPoint("problemMatchers", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const added = contributeMatcher(entry, (message) => extension.warn(message));
      if (added) store.add(added);
    }
    return store;
  });

  contributionPoint("taskDefinitions", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const type = text(entry.type);
      if (type) store.add(contributeTaskType({ type, properties: isObject(entry.properties) ? Object.keys(entry.properties) : [], required: texts(entry.required) }));
      else extension.warn("A type of tasks needs a name.");
    }
    return store;
  });
}
