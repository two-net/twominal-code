import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({ readTextFile: async (path: string) => files.get(path) ?? null }));

const { configuration } = await import("../config/configuration");
const { notificationList, notifications } = await import("../notifications/notifications");
const { enabledExtensionsChanged } = await import("./conflicts");
const { VIM_ENABLED, vimActive, vimWanted } = await import("./vimMode");

async function settings(value: object): Promise<void> {
  files.set("/s.json", JSON.stringify(value));
  await configuration.loadUser("/s.json");
}
const messages = () => notificationList.value.map((n) => n.message);
const vim = { id: "VSCodeVim.vim", name: "Vim" };
const other = { id: "esbenp.prettier-vscode", name: "Prettier" };

beforeEach(async () => {
  enabledExtensionsChanged([]);
  notifications.clearAll();
  await settings({});
});

describe("Vim mode", () => {
  it("is on until it is turned off (A3)", async () => {
    expect(vimActive.value).toBe(true);
    await settings({ [VIM_ENABLED]: false });
    expect(vimActive.value).toBe(false);
  });

  it("cannot be turned on or off, or given keys, by a workspace", async () => {
    files.set("/w.json", JSON.stringify({ [VIM_ENABLED]: false }));
    await configuration.loadWorkspace("/w.json");
    expect(vimActive.value).toBe(true);
    await settings({ [VIM_ENABLED]: false });
    files.set("/w.json", JSON.stringify({ [VIM_ENABLED]: true }));
    await configuration.loadWorkspace("/w.json");
    expect(vimActive.value).toBe(false);
    await configuration.loadWorkspace(undefined);
  });
});

describe("an extension with a Vim mode (VIM-11)", () => {
  it("switches the built-in one off and says so, once", () => {
    enabledExtensionsChanged([other, vim]);
    expect(vimActive.value).toBe(false);
    expect(vimWanted.value).toBe(true);
    expect(messages()).toEqual([expect.stringContaining("off because the extension Vim is enabled")]);
    enabledExtensionsChanged([vim]);
    expect(messages()).toHaveLength(1);
  });

  it("gives its place back when disabled", () => {
    enabledExtensionsChanged([vim]);
    enabledExtensionsChanged([other]);
    expect(vimActive.value).toBe(true);
    expect(messages().at(-1)).toContain("on again");
  });

  it("says nothing to someone who turned Vim mode off", async () => {
    await settings({ [VIM_ENABLED]: false });
    enabledExtensionsChanged([vim]);
    expect(messages()).toEqual([]);
  });

  it("leaves Vim mode alone for any other extension", () => {
    enabledExtensionsChanged([other]);
    expect(vimActive.value).toBe(true);
    expect(messages()).toEqual([]);
  });

  it("is said at the start of a window only to someone who turned Vim mode on", async () => {
    /** The modules of a window whose extension host has not said anything yet. */
    async function starting(value: object) {
      vi.resetModules();
      const window = {
        ...(await import("../config/configuration")),
        ...(await import("../notifications/notifications")),
        ...(await import("./conflicts")),
        ...(await import("./vimMode")),
      };
      files.set("/s.json", JSON.stringify(value));
      await window.configuration.loadUser("/s.json");
      return window;
    }
    const byDefault = await starting({});
    byDefault.enabledExtensionsChanged([other, vim]);
    expect([byDefault.vimActive.value, byDefault.notificationList.value]).toEqual([false, []]);
    const chosen = await starting({ [VIM_ENABLED]: true });
    chosen.enabledExtensionsChanged([other, vim]);
    expect(chosen.notificationList.value.map((n) => n.message)).toEqual([expect.stringContaining("off because the extension Vim is enabled")]);
  });
});
