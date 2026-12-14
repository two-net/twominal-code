import { useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { moveBetweenTabs, scrollSideways, tabContentProps, tabProps, useActiveInView } from "../ui/tabStrip";
import { containersIn, type ViewContainer } from "../views/views";
import { layout } from "./layout";

function ContainerTitle({ container }: { container: ViewContainer }) {
  const subtitle = container.subtitle?.();
  return (
    <h2>
      {container.title}
      {subtitle && `: ${subtitle}`}
    </h2>
  );
}

export function SideBar() {
  const containers = containersIn("sideBar");
  const container = containers.find((c) => c.id === layout.activeViewContainer.value) ?? containers[0];
  if (!container) return null;
  return (
    <aside class="sidebar" data-part="sidebar" aria-label={container.title}>
      <header class="part-title">
        <ContainerTitle container={container} />
        <div class="part-actions">{container.actions?.()}</div>
      </header>
      <div class="sidebar-content">{container.render()}</div>
    </aside>
  );
}

/** The secondary side bar. Its containers are tabs if there are several, for it has no activity bar. */
export function AuxiliaryBar() {
  const containers = containersIn("secondarySideBar");
  const container = containers.find((c) => c.id === layout.activeAuxiliary.value) ?? containers[0];
  const tabs = useRef<HTMLDivElement>(null);
  useActiveInView(tabs, `${container?.id} ${containers.length}`);
  if (!container) return null;
  return (
    <aside class="sidebar" data-part="auxiliarybar" aria-label={container.title}>
      <header class="part-title">
        {containers.length === 1 ? (
          <ContainerTitle container={container} />
        ) : (
          <div class="panel-tabs" role="tablist" aria-label={t("Secondary Side Bar Views")} ref={tabs} onWheel={scrollSideways} onKeyDown={moveBetweenTabs}>
            {containers.map(({ id, title }) => (
              <button key={id} {...tabProps("auxiliarybar", id, id === container.id)} class={`panel-tab${id === container.id ? " active" : ""}`} onClick={() => (layout.activeAuxiliary.value = id)}>
                {title}
              </button>
            ))}
          </div>
        )}
        <div class="part-actions">{container.actions?.()}</div>
      </header>
      <div class="sidebar-content" {...(containers.length > 1 ? tabContentProps("auxiliarybar", container.id) : {})}>{container.render()}</div>
    </aside>
  );
}
