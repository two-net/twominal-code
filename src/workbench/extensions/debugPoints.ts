// The contribution points for debuggers and for where breakpoints can go
// (SRS EXT-5). How to reach an adapter, the extension's program or the host
// says; here is what the app has to know before that.

import { DisposableStore } from "../../base/event";
import { contributeBreakpoints, contributeDebugger, type ConfigurationSnippet } from "../debug/adapters";
import type { LaunchConfig } from "../debug/launchConfig";
import { contributionPoint, isObject, objects, text, texts } from "./contributions";

export function registerDebugPoints(): void {
  contributionPoint("debuggers", (extension, value) => {
    const store = new DisposableStore();
    for (const entry of objects(value)) {
      const type = text(entry.type);
      if (!type) {
        extension.warn("A debugger needs a type.");
        continue;
      }
      const { configurationAttributes: attributes, initialConfigurations: initial, enableBreakpointsFor: places } = entry;
      store.add(
        contributeDebugger({
          type,
          label: text(entry.label) ?? type,
          extension: extension.id,
          languages: texts(entry.languages),
          when: text(entry.when),
          hiddenWhen: text(entry.hiddenWhen),
          deprecated: text(entry.deprecated),
          // In one text, it is for VS Code's oldest versions.
          configurations: Array.isArray(initial) ? (objects(initial) as LaunchConfig[]) : [],
          snippets: objects(entry.configurationSnippets).flatMap((snippet): ConfigurationSnippet[] => (text(snippet.label) ? [{ label: text(snippet.label)!, description: text(snippet.description), body: snippet.body }] : [])),
          attributes: isObject(attributes) ? Object.fromEntries(Object.entries(attributes).filter((one): one is [string, Record<string, unknown>] => isObject(one[1]))) : undefined,
          variables: isObject(entry.variables) ? Object.fromEntries(Object.entries(entry.variables).map(([name, command]) => [name, String(command)])) : undefined,
          dynamic: extension.startsOn("onDebugDynamicConfigurations") || extension.startsOn(`onDebugDynamicConfigurations:${type}`),
        }),
      );
      for (const language of isObject(places) ? texts(places.languageIds) : []) store.add(contributeBreakpoints(language));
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
