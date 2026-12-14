import { useRef } from "preact/hooks";
import { t } from "../../base/l10n";
import { executeCommand } from "../commands";
import { Codicon } from "../ui/labels";
import { useActiveLine } from "../ui/motion";
import { moveBetweenTabs, scrollSideways, tabContentProps, tabProps, useActiveInView } from "../ui/tabStrip";
import { panelViews } from "../views/views";
import { layout } from "./layout";

export function Panel() {
  const views = panelViews.value;
  const active = views.find((v) => v.id === layout.activePanel.value) ?? views[0];
  const tabs = useRef<HTMLDivElement>(null);
  useActiveLine(tabs, active?.id);
  useActiveInView(tabs, `${active?.id} ${views.length}`);
  if (!active) return null;
  const maximized = layout.panelMaximized.value;
  return (
    <section class="panel" data-part="panel" aria-label={t("Panel")}>
      <header class="panel-title">
        <div class="panel-tabs" role="tablist" aria-label={t("Panel Views")} ref={tabs} onWheel={scrollSideways} onKeyDown={moveBetweenTabs}>
          {views.map((view) => (
            <button
              key={view.id}
              {...tabProps("panel", view.id, view.id === active.id)}
              class={`panel-tab${view.id === active.id ? " active" : ""}`}
              onClick={() => (layout.activePanel.value = view.id)}
            >
              {view.title}
              {(() => {
                const count = view.badge?.() ?? 0;
                return count > 0 ? <span class="panel-tab-badge"> {count}</span> : null;
              })()}
            </button>
          ))}
        </div>
        <div class="part-actions">
          {active.actions?.()}
          <button
            class="action-button"
            title={maximized ? t("Restore Panel Size") : t("Maximize Panel Size")}
            onClick={() => void executeCommand("workbench.action.toggleMaximizedPanel")}
          >
            <Codicon name={maximized ? "chevron-down" : "chevron-up"} />
          </button>
          <button class="action-button" title={t("Hide Panel")} onClick={() => void executeCommand("workbench.action.closePanel")}>
            <Codicon name="close" />
          </button>
        </div>
      </header>
      <div class="panel-content" {...tabContentProps("panel", active.id)}>{active.render()}</div>
    </section>
  );
}
