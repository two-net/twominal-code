// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { configuration } from "../config/configuration";
import css from "../workbench.css?raw";
import { EDITOR_MIN_HEIGHT, EDITOR_MIN_WIDTH, MOST_ZOOM, PANEL_MIN, SIDEBAR_MIN, zoomFactor, zoomLevel } from "./layout";
import "./layoutContribution";

const set = (value: unknown) => {
  vi.spyOn(configuration, "get").mockImplementation(((key: string) => (key === "window.zoomLevel" ? value : undefined)) as never);
  configuration.version.value++;
};
afterEach(() => void vi.restoreAllMocks());

/** What the stylesheet says about a class. */
const rule = (selector: string) => [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(".", "\\.")} \\{([^}]*)\\}`, "g"))].map(([, body]) => body).join("");

describe("the zoom of the window (ACC-4)", () => {
  it("is a fifth more for each level, within limits", () => {
    set(0);
    expect([zoomLevel.value, zoomFactor(0)]).toEqual([0, 1]);
    set(2.5);
    expect(zoomLevel.value).toBe(2.5);
    set(40);
    expect(zoomLevel.value).toBe(MOST_ZOOM);
    set(-40);
    expect(zoomLevel.value).toBe(-MOST_ZOOM);
    // A typing error in the file does not make the window unreadable.
    set("large");
    expect(zoomLevel.value).toBe(0);
  });

  it("leaves the editor as much room as dragging does", () => {
    expect(rule(".part-sidebar")).toContain(`min-width: ${SIDEBAR_MIN}px`);
    expect(rule(".part-panel")).toContain(`min-height: ${PANEL_MIN}px`);
    expect(rule(".workbench-main")).toContain(`flex: 1 1 ${EDITOR_MIN_WIDTH}px`);
    expect(rule(".editor-area")).toContain(`flex: 1 1 ${EDITOR_MIN_HEIGHT}px`);
  });

  it("lets Settings scroll where its search and tabs leave no room for the list", () => {
    expect(rule(".settings-editor")).toContain("overflow: hidden auto");
    expect(rule(".settings-header")).toContain("flex: none");
    expect(rule(".settings-body")).toMatch(/min-height: [1-9]\d+px/);
  });
});
