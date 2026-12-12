// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../commands", () => ({ registerCommand: () => undefined }));
vi.mock("../config/configuration", () => ({ configuration: { version: { value: 0 }, get: () => undefined } }));

const { layout } = await import("../layout/layout");
const { containersIn, hideViewContainer, openViewContainer, panelViews, registerPanelView, registerViewContainer, viewContainerVisible } = await import("./views");
type ViewLocation = import("./views").ViewLocation;

const location = signal<ViewLocation>("secondarySideBar");
registerPanelView({ id: "terminal", title: "Terminal", order: 40, render: () => null });
registerViewContainer({ id: "explorer", title: "Explorer", icon: "files", order: 0, render: () => null });
registerViewContainer({ id: "agents", title: "Agents", icon: "hubot", order: 5, location, render: () => null });

beforeEach(() => {
  location.value = "secondarySideBar";
  layout.sideBarVisible.value = true;
  layout.activeViewContainer.value = "explorer";
  layout.auxiliaryBarVisible.value = false;
  layout.panelVisible.value = false;
  layout.activePanel.value = "terminal";
});

const ids = (of: ViewLocation) => containersIn(of).map((c) => c.id);

describe("where a view container is (AP-1)", () => {
  it("opens and closes beside what is in the other parts", () => {
    expect([ids("sideBar"), ids("secondarySideBar")]).toEqual([["explorer"], ["agents"]]);
    expect(viewContainerVisible("agents")).toBe(false);
    openViewContainer("agents", false);
    expect([viewContainerVisible("agents"), viewContainerVisible("explorer"), layout.activeViewContainer.value]).toEqual([true, true, "explorer"]);
    hideViewContainer("agents");
    expect([viewContainerVisible("agents"), viewContainerVisible("explorer")]).toEqual([false, true]);
  });

  it("moves with its setting, and stays in view if it was", () => {
    openViewContainer("agents", false);
    location.value = "panel";
    expect(panelViews.value.map((view) => view.id)).toEqual(["terminal", "agents"]);
    expect([layout.panelVisible.value, layout.activePanel.value, viewContainerVisible("agents")]).toEqual([true, "agents", true]);
    location.value = "sideBar";
    expect([viewContainerVisible("agents"), layout.activeViewContainer.value, layout.activePanel.value]).toEqual([true, "agents", undefined]);
    expect(panelViews.value.map((view) => view.id)).toEqual(["terminal"]);
  });

  it("does not come into view by moving", () => {
    location.value = "panel";
    expect([layout.panelVisible.value, layout.activePanel.value]).toEqual([false, "terminal"]);
    location.value = "sideBar";
    expect(layout.activeViewContainer.value).toBe("explorer");
  });
});
