// The contribution points for views: containers in the activity bar, the
// panel and the secondary side bar, the views in them and beside the app's
// own, and their welcome texts (SRS EXT-5). What a view shows comes from the
// extension's program.

import { signal } from "@preact/signals";
import { h } from "preact";
import { DisposableStore } from "../../base/event";
import { commandIcon, programsRun } from "./commandPoints";
import { contributionPoint, isObject, objects, text, type Contributor, type Json } from "./contributions";
import { PaneActions, Panes } from "../views/Panes";
import { paneBadge, paneTitle, panesIn, possiblePanes, registerPane, registerWelcome, type Pane } from "../views/paneRegistry";
import { registerViewContainer, type ViewContainer, type ViewLocation } from "../views/views";

/** The app's containers, by the names that manifests have for them. */
const OWN_CONTAINERS: Readonly<Record<string, string>> = { explorer: "workbench.view.explorer", scm: "workbench.view.scm", debug: "workbench.view.debug" };
export const containerId = (name: string): string => OWN_CONTAINERS[name] ?? `workbench.view.extension.${name}`;

/** The app's views that have a welcome text, by their other name. */
const OWN_VIEWS: Readonly<Record<string, string>> = { "workbench.explorer.emptyView": "explorer", "workbench.debug.welcome": "debug", "workbench.scm": "scm" };

const PLACES: Readonly<Record<string, ViewLocation>> = { activitybar: "sideBar", panel: "panel", secondarySidebar: "secondarySideBar" };
/** After the app's own. */
const FIRST_ORDER = 100;

/** A container for the views of an extension. It is there as long as it has one to show. */
export function extensionContainer(extension: Contributor, container: Json, location: ViewLocation, order: number): ViewContainer | undefined {
  const id = text(container.id);
  if (!id) return undefined;
  const own = containerId(id);
  const icon = commandIcon(extension, container.icon);
  const only = (): Pane | undefined => {
    const panes = panesIn(own);
    return panes.length === 1 ? panes[0] : undefined;
  };
  const title = text(container.title) ?? id;
  return {
    id: own,
    title,
    subtitle: () => {
      const pane = only();
      const name = pane && paneTitle(pane);
      return name && name !== title ? name : undefined;
    },
    icon: typeof icon === "string" ? icon : icon ? { image: icon.dark } : "extensions",
    order,
    location: signal(location),
    available: () => possiblePanes(own).length > 0,
    render: () => h(Panes, { container: own, key: own }),
    actions: () => {
      const pane = only();
      return pane ? h(PaneActions, { pane, key: pane.id }) : null;
    },
    badge: () => paneBadge(own)?.value ?? 0,
    badgeLabel: (count) => paneBadge(own)?.tooltip || `${count}`,
  };
}

export function registerViewPoints(): void {
  let order = FIRST_ORDER;
  contributionPoint("viewsContainers", (extension, value) => {
    const store = new DisposableStore();
    if (!programsRun()) return store;
    for (const [place, containers] of Object.entries(isObject(value) ? value : {})) {
      const location = PLACES[place];
      if (!location) continue;
      for (const container of objects(containers)) {
        const found = extensionContainer(extension, container, location, order++);
        if (found) store.add(registerViewContainer(found));
        else extension.warn("A view container needs an id.");
      }
    }
    return store;
  });

  contributionPoint("views", (extension, value) => {
    const store = new DisposableStore();
    if (!programsRun()) return store;
    for (const [container, views] of Object.entries(isObject(value) ? value : {})) {
      for (const view of objects(views)) {
        const id = text(view.id);
        if (!id) {
          extension.warn("A view needs an id.");
          continue;
        }
        const visibility = view.visibility === "collapsed" || view.visibility === "hidden" ? view.visibility : "visible";
        const size = typeof view.initialSize === "number" && view.initialSize > 0 ? view.initialSize : undefined;
        store.add(registerPane({ id, container: containerId(container), name: text(view.name) ?? id, when: text(view.when), visibility, size, content: signal(undefined) }));
      }
    }
    return store;
  });

  contributionPoint("viewsWelcome", (_extension, value) => {
    const store = new DisposableStore();
    if (!programsRun()) return store;
    for (const welcome of objects(value)) {
      const view = text(welcome.view);
      const contents = text(welcome.contents);
      if (view && contents) store.add(registerWelcome({ view: OWN_VIEWS[view] ?? view, contents, when: text(welcome.when), enablement: text(welcome.enablement), group: text(welcome.group) }));
    }
    return store;
  });
}
