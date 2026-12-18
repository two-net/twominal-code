// Draws the views of a container under one another, each with a title that
// folds it, and lets the user share out the height (SRS EXT-5).

import type { Signal } from "@preact/signals";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { followCommandLink } from "../commands";
import { moveDivider } from "../layout/dividers";
import { Sash } from "../layout/Sash";
import { holds, menusVersion } from "../menus";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon, IconLabel } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { commandOfLink, contentOf, isBusy, isCollapsed, isHidden, panesIn, paneShown, paneStates, paneTitle, parseWelcome, possiblePanes, setPaneState, welcomesFor, type Pane, type Welcome } from "./paneRegistry";

/** A part of a container that is the app's own. */
export interface OwnPane {
  id: string;
  title: string;
  expanded: Signal<boolean>;
  actions?: ComponentChildren;
  /** It has a title also when it is the only one. */
  titled?: boolean;
  /** Its share of the height at first; the others have 1. */
  size?: number;
  /** As high as this, under its header, and no higher or lower: as VS Code's Repositories view is as high as its rows. */
  height?: number;
  body: () => ComponentChildren;
}

function follow(target: string): void {
  const command = commandOfLink(target);
  if (command) followCommandLink(command);
  else if (/^https?:/i.test(target)) void openUrl(target);
}

function WelcomeText({ welcome }: { welcome: Welcome }) {
  const enabled = holds(welcome.enablement);
  return (
    <>
      {parseWelcome(welcome.contents).map((line, i) =>
        "button" in line ? (
          <button key={i} type="button" class="button" disabled={!enabled} onClick={() => follow(line.button.target)}>
            <IconLabel text={line.button.label} />
          </button>
        ) : (
          <p key={i}>
            {line.text.map((part, j) =>
              typeof part === "string" ? (
                <IconLabel key={j} text={part} />
              ) : (
                <button key={j} type="button" class="link-button" title={part.target} onClick={() => follow(part.target)}>
                  <IconLabel text={part.label} />
                </button>
              ),
            )}
          </p>
        ),
      )}
    </>
  );
}

/** What extensions say where a view has nothing to show. */
export function Welcomes({ view }: { view: string }) {
  void menusVersion.value;
  return (
    <>
      {welcomesFor(view).map((welcome) => (
        <WelcomeText key={welcome.contents} welcome={welcome} />
      ))}
    </>
  );
}

/** A line at the top that moves while something is going on. */
export function PaneProgress({ id }: { id: string }) {
  return isBusy(id) ? <div class="pane-progress" role="progressbar" aria-label={t("Loading")} /> : null;
}

function PaneBody({ pane }: { pane: Pane }) {
  // At once: extensions ask whether their view can be seen before they go to something in it.
  useLayoutEffect(() => paneShown(pane.id), [pane.id]);
  const content = contentOf(pane.id);
  const message = content?.message?.value;
  const empty = !content || content.isEmpty?.value;
  return (
    <>
      <PaneProgress id={pane.id} />
      {message && <div class="pane-message" role="status">{message}</div>}
      {empty && !message && (
        <div class="view-empty">
          <Welcomes view={pane.id} />
        </div>
      )}
      {content?.render()}
    </>
  );
}

const viewContext = (pane: Pane) => ({ view: pane.id });

export function PaneActions({ pane }: { pane: Pane }) {
  return (
    <MenuActions menu="view/title" context={viewContext(pane)}>
      {contentOf(pane.id)?.actions?.()}
    </MenuActions>
  );
}

/** The menu that says which views a container shows. */
export function showPaneMenu(container: string): void {
  const all = possiblePanes(container);
  const shown = all.filter((pane) => !isHidden(pane)).length;
  void showContextMenu(all.map((pane) => ({ label: pane.name, checked: !isHidden(pane), enabled: isHidden(pane) || shown > 1, command: `${pane.id}.toggleVisibility` })));
}

interface Shown {
  id: string;
  title: string;
  description?: string;
  expanded: boolean;
  /** Its share of the height. Without one it is as small as it gets, as in VS Code. */
  size?: number;
  /** A height of its own, under its header. */
  height?: number;
  toggle: () => void;
  actions: ComponentChildren;
  body: () => ComponentChildren;
  menu?: () => void;
}

/** As in VS Code: a header of 22px and at least 120px of what is under it. */
const MIN_HEIGHT = 22 + 120;

export function Panes({ container, own = [] }: { container: string; own?: readonly OwnPane[] }) {
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ ids: string[]; heights: number[] } | undefined>(undefined);
  const others = panesIn(container);
  if (own.length + others.length === 1) {
    if (own[0] && !own[0].titled) return <>{own[0].body()}</>;
    if (others[0]) {
      return (
        <div class="panes" data-pane={others[0].id}>
          <div class="pane-body">
            <PaneBody key={others[0].id} pane={others[0]} />
          </div>
        </div>
      );
    }
  }
  const sizeOf = (id: string, usual?: number) => paneStates.value[id]?.size ?? usual;
  const list: Shown[] = [
    ...own.map(({ id, title, expanded, actions, body, size, height }) => ({ id, title, expanded: expanded.value, size: sizeOf(id, size ?? 1), height, toggle: () => (expanded.value = !expanded.value), actions, body })),
    ...others.map((pane) => ({
      id: pane.id,
      title: paneTitle(pane),
      description: contentOf(pane.id)?.description?.value,
      expanded: !isCollapsed(pane),
      // Beside the app's own views, one of an extension starts as small as it gets, as in VS Code.
      size: sizeOf(pane.id, pane.size ?? (own.length ? undefined : 1)),
      toggle: () => setPaneState(pane.id, { collapsed: !isCollapsed(pane) }),
      actions: <PaneActions pane={pane} />,
      body: () => <PaneBody pane={pane} />,
      menu: () => showPaneMenu(container),
    })),
  ];
  // Those with a height of their own have no divider to move.
  const open = list.filter((pane) => pane.expanded && pane.height === undefined);
  // Where none of the open ones has a share, they share the height evenly.
  const shareOf = (pane: Shown) => pane.size ?? (open.some((other) => other.size !== undefined) ? 0 : 1);
  const heightOf = (id: string) => root.current?.querySelector(`[data-pane="${CSS.escape(id)}"]`)?.getBoundingClientRect().height ?? 0;
  /** The divider above the open view `below`. */
  const drag = (below: string) => ({
    onDragStart: () => (start.current = { ids: open.map(({ id }) => id), heights: open.map(({ id }) => heightOf(id)) }),
    onDrag: (delta: number) => {
      const from = start.current;
      if (!from) return;
      const sizes = moveDivider(from.heights, from.ids.indexOf(below), delta, MIN_HEIGHT);
      const states = { ...paneStates.peek() };
      // The sizes are shares, so all of them are written in the same measure.
      from.ids.forEach((id, i) => (states[id] = { ...states[id], size: sizes[i]! }));
      paneStates.value = states;
    },
  });
  return (
    <div class="panes" ref={root}>
      {list.map((pane, i) => {
        const openAbove = pane.height === undefined && list.slice(0, i).some((other) => other.expanded && other.height === undefined);
        const style = !pane.expanded ? undefined : pane.height !== undefined ? { flex: "none", height: `${22 + pane.height + (i ? 1 : 0)}px` } : { flexGrow: shareOf(pane), minHeight: `${MIN_HEIGHT}px` };
        return (
          <section key={pane.id} class={`pane${pane.expanded ? " expanded" : ""}`} data-pane={pane.id} style={style} aria-label={pane.title}>
            {pane.expanded && openAbove && <Sash orientation="horizontal" {...drag(pane.id)} />}
            <div
              class="pane-header"
              onClick={pane.toggle}
              onContextMenu={(e) => {
                if (!pane.menu) return;
                e.preventDefault();
                pane.menu();
              }}
            >
              {/* A click on it is one on the header. */}
              <h3>
                <button type="button" class="header-toggle" aria-expanded={pane.expanded}>
                  <Codicon name={pane.expanded ? "chevron-down" : "chevron-right"} />
                  <span class="pane-title">
                    {pane.title}
                    {pane.description && <span class="pane-description"> {pane.description}</span>}
                  </span>
                </button>
              </h3>
              <div class="pane-actions" onClick={(e) => e.stopPropagation()}>
                {pane.expanded && pane.actions}
              </div>
            </div>
            {pane.expanded && <div class="pane-body">{pane.body()}</div>}
          </section>
        );
      })}
    </div>
  );
}
