// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ errorMessage: (e: Error) => e.message, extensionsSearch: vi.fn(), extensionsInstalled: vi.fn(), networkOnline: vi.fn(async () => true) }));
const service = vi.hoisted(() => ({ installExtension: vi.fn(), updateExtension: vi.fn(), updateAll: vi.fn(), setEnabled: vi.fn(), removeExtension: vi.fn(), installAnotherVersion: vi.fn(), switchPreRelease: vi.fn(), installFromVsix: vi.fn() }));
const menu = vi.hoisted(() => ({ showContextMenu: vi.fn() }));
const pages = vi.hoisted(() => ({ openExtensionPage: vi.fn() }));
const product = vi.hoisted(() => ({ name: "Twominal Code", safeMode: false }));
vi.mock("../../platform/ipc", () => ipc);
vi.mock("../ui/contextMenu", () => menu);
vi.mock("../product", () => ({ product }));
vi.mock("../commands", () => ({ executeCommand: vi.fn() }));
vi.mock("./extensionPages", () => pages);
vi.mock("./pictures", () => ({ iconOf: () => signal(undefined) }));
vi.mock("../workspace", () => ({ workspaceFolders: signal([{ path: "/w", name: "w" }]), workspaceFile: () => undefined }));
vi.mock("./recommendations", () => ({ recommendations: signal([{ id: "rec.one", sources: ["w"] }, { id: "pub.two", sources: ["w"] }]) }));
vi.mock("./extensionsService", async () => {
  const { ExtensionCatalog } = await import("../../extension-host/client/catalog");
  return { ...service, extensionCatalog: new ExtensionCatalog(), installErrors: signal(new Map()), checkingUpdates: signal(false) };
});

import { extensionCatalog, installErrors } from "./extensionsService";
import { extensionMenu, ExtensionsView, ExtensionsViewActions, searchExtensions, searchText, filterBy } from "./ExtensionsView";

const installed = (id: string) => ({
  id,
  version: "1.0.0",
  source: { kind: "registry", address: "" },
  preRelease: false,
  installedAt: 0,
  path: `/${id}`,
  manifest: { publisher: id.split(".")[0], name: id.split(".")[1], version: "1.0.0", displayName: `Name of ${id}`, description: "Does things", engines: { vscode: "*" } },
  nls: null,
  problem: null,
});
const found = (id: string, more: object = {}) => ({ id, name: `Found ${id}`, publisher: "Pub", version: "1.0.0", description: "", downloads: 1_200_000, rating: 4.25, verified: true, deprecated: false, icon: null, ...more });

let root: HTMLElement;
beforeEach(async () => {
  vi.clearAllMocks();
  root = document.createElement("div");
  document.body.append(root);
  ipc.extensionsInstalled.mockResolvedValue({ extensions: [installed("pub.one"), installed("pub.two")], disabled: ["pub.two"] });
  ipc.extensionsSearch.mockResolvedValue({ total: 0, extensions: [] });
  extensionCatalog.restoreUpdates({});
  await extensionCatalog.load();
  await act(() => searchExtensions("", true));
});
afterEach(() => {
  render(null, root);
  root.remove();
});

const draw = (what: preact.ComponentChild = <ExtensionsView />) => act(() => render(what, root));
const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent === label);
const names = () => [...root.querySelectorAll(".extensions-name")].map((e) => e.textContent);

describe("the Extensions view (EXT-2)", () => {
  it("shows what is installed and what is recommended", async () => {
    await draw();
    expect(names()).toEqual(["Name of pub.one", "Name of pub.two", "one"]);
    expect(root.textContent).toContain("Disabled.");
    button("Enable Name of pub.two")!.click();
    expect(service.setEnabled).toHaveBeenCalledWith(expect.objectContaining({ id: "pub.two" }), true, "everywhere");
    button("Install one")!.click();
    expect(service.installExtension).toHaveBeenCalledWith("rec.one");
    root.querySelector<HTMLElement>(".extensions-row-open")!.click();
    expect(pages.openExtensionPage).toHaveBeenCalledWith("pub.one", true, "Name of pub.one");
  });

  it("searches the registry, and goes on where it stopped", async () => {
    ipc.extensionsSearch.mockResolvedValueOnce({ total: 3, extensions: [found("x.a"), found("Pub.one")] });
    await draw();
    await act(() => searchExtensions("theme @sort:rating", true));
    await vi.waitFor(() => expect(names()).toEqual(["Found x.a", "Found Pub.one"]));
    expect(ipc.extensionsSearch).toHaveBeenLastCalledWith("theme", { category: undefined, sort: "rating", offset: 0, size: 30 });
    expect(root.textContent).toContain("1.2M");
    expect(button("Install Found x.a")).toBeDefined();
    // This one is installed, whatever the case of its id.
    expect(button("Install Found Pub.one")).toBeUndefined();
    ipc.extensionsSearch.mockResolvedValueOnce({ total: 3, extensions: [found("Pub.one"), found("x.b")] });
    await act(() => button("Show More")!.click());
    await vi.waitFor(() => expect(names()).toEqual(["Found x.a", "Found Pub.one", "Found x.b"]));
    expect(button("Show More")).toBeUndefined();
  });

  it("says that a search needs the network, and makes it again when there is one (REL-3)", async () => {
    const look = () =>
      act(async () => {
        dispatchEvent(new Event("focus"));
        await new Promise((done) => setTimeout(done, 0));
      });
    const alert = () => root.querySelector("[role=alert]")?.textContent;
    ipc.networkOnline.mockResolvedValue(false);
    ipc.extensionsSearch.mockRejectedValueOnce(new Error("cannot reach open-vsx.org"));
    await draw();
    await act(async () => searchExtensions("theme", true));
    // Once for the note to come, and once for what it finds.
    await look();
    await look();
    expect(alert()).toBe("You are offline. The registry can be searched when the network is back. Installed extensions go on working.");
    ipc.networkOnline.mockResolvedValue(true);
    ipc.extensionsSearch.mockResolvedValueOnce({ total: 1, extensions: [found("x.a")] });
    await look();
    await look();
    expect(alert()).toBeUndefined();
    expect(names()).toEqual(["Found x.a"]);
    expect(ipc.extensionsSearch).toHaveBeenCalledTimes(2);
  });

  it("shows only the last search's answer, and says when there is none", async () => {
    let answer: (value: unknown) => void = () => undefined;
    ipc.extensionsSearch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await draw();
    await act(() => searchExtensions("slow", true));
    ipc.extensionsSearch.mockRejectedValueOnce(new Error("no network"));
    await act(() => searchExtensions("fast", true));
    await act(() => answer({ total: 1, extensions: [found("x.slow")] }));
    expect(names()).toEqual([]);
    expect(root.querySelector('[role="alert"]')!.textContent).toContain("no network");
  });

  it("filters what is installed without asking the registry", async () => {
    await draw();
    ipc.extensionsSearch.mockClear();
    await act(() => searchExtensions("@disabled", true));
    expect(names()).toEqual(["Name of pub.two"]);
    await act(() => searchExtensions("@installed pub.one things", true));
    expect(names()).toEqual(["Name of pub.one"]);
    await act(() => searchExtensions("@recommended", true));
    expect(names()).toEqual(["one", "Name of pub.two"]);
    expect(ipc.extensionsSearch).not.toHaveBeenCalled();
  });

  it("refuses what cannot run here, and says why (EXT-12)", async () => {
    ipc.extensionsSearch.mockResolvedValueOnce({ total: 1, extensions: [found("ms-python.vscode-pylance")] });
    await draw();
    await act(() => searchExtensions("pylance", true));
    await vi.waitFor(() => expect(button("Install Found ms-python.vscode-pylance")!.disabled).toBe(true));
    expect(root.textContent).toContain("Microsoft's license");
  });

  it("shows updates and what went wrong", async () => {
    extensionCatalog.restoreUpdates({ "pub.one": "2.0.0" });
    installErrors.value = new Map([["pub.one", "disk full"]]);
    await draw();
    expect(root.textContent).toContain("1 extension has an update.");
    expect(root.querySelector('[role="alert"]')!.textContent).toBe("disk full");
    button("Update Name of pub.one")!.click();
    expect(service.updateExtension).toHaveBeenCalled();
  });

  it("offers what makes sense for an extension", async () => {
    const enabled = (id: string) => Object.fromEntries(extensionMenu(extensionCatalog.entry(id)!).flatMap((item) => (item === "-" || "group" in item ? [] : [[item.label, item.enabled ?? true]])));
    expect(enabled("pub.one")).toMatchObject({ Enable: false, Disable: true, "Disable (Workspace)": true, "Enable (Workspace)": false });
    expect(enabled("pub.two")).toMatchObject({ Enable: true, Disable: false, "Disable (Workspace)": false, "Enable (Workspace)": true, Uninstall: true });
    extensionCatalog.safeMode.value = true;
    expect(enabled("pub.one")).toMatchObject({ Enable: false, Disable: false, Uninstall: true });
    extensionCatalog.safeMode.value = false;
  });

  it("changes the search from the filter menu", async () => {
    await draw(<ExtensionsViewActions />);
    button("Filter Extensions…")!.click();
    const items = () => menu.showContextMenu.mock.lastCall![0] as { label: string; checked?: boolean; choice?: () => void; command?: string }[];
    items().find((i) => i.label === "Themes")!.choice!();
    // What the command does that the menu names.
    expect(items().find((i) => i.label === "Sort by Installs")!.command).toBe("extensions.sort.installs");
    filterBy("sort", "installs");
    expect(searchText.value).toBe("@category:themes @sort:installs");
    button("Filter Extensions…")!.click();
    expect(items().filter((i) => i.checked).map((i) => i.label)).toEqual(["Sort by Installs", "Themes"]);
  });
});
