import { containersIn } from "../views/views";
import { layout } from "./layout";

export function SideBar() {
  const containers = containersIn("sideBar");
  const container = containers.find((c) => c.id === layout.activeViewContainer.value) ?? containers[0];
  if (!container) return null;
  return (
    <aside class="sidebar" data-part="sidebar" aria-label={container.title}>
      <header class="part-title">
        <h2>{container.title}</h2>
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
  if (!container) return null;
  return (
    <aside class="sidebar" data-part="auxiliarybar" aria-label={container.title}>
      <header class="part-title">
        {containers.length === 1 ? (
          <h2>{container.title}</h2>
        ) : (
          <div class="panel-tabs" role="tablist">
            {containers.map(({ id, title }) => (
              <button key={id} role="tab" aria-selected={id === container.id} class={`panel-tab${id === container.id ? " active" : ""}`} onClick={() => (layout.activeAuxiliary.value = id)}>
                {title}
              </button>
            ))}
          </div>
        )}
        <div class="part-actions">{container.actions?.()}</div>
      </header>
      <div class="sidebar-content">{container.render()}</div>
    </aside>
  );
}
