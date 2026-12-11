import { viewContainers } from "../views/views";
import { layout } from "./layout";

export function SideBar() {
  const container = viewContainers.value.find((c) => c.id === layout.activeViewContainer.value) ?? viewContainers.value[0];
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
