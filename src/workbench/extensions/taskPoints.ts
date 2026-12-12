// The contribution points for what tasks print and where breakpoints can go
// (SRS EXT-5). Kinds of tasks and debuggers need the extension's program;
// they come with it.

import { DisposableStore } from "../../base/event";
import { contributeBreakpoints } from "../debug/adapters";
import { contributeMatcher, contributePattern } from "../tasks/problemMatcher";
import { contributionPoint, objects, text } from "./contributions";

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

  contributionPoint("breakpoints", (_extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const language = text(entry.language);
      if (language) store.add(contributeBreakpoints(language));
    }
    return store;
  });
}
