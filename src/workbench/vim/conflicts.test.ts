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
  await settings({ [VIM_ENABLED]: true });
});

describe("Vim mode", () => {
  it("is off until it is turned on (A3)", async () => {
    expect(vimActive.value).toBe(true);
    await settings({});
    expect(vimActive.value).toBe(false);
  });

  it("cannot be turned on, or given keys, by a workspace", async () => {
    await settings({});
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

  it("says nothing to someone who does not use Vim mode", async () => {
    await settings({});
    enabledExtensionsChanged([vim]);
    expect(messages()).toEqual([]);
  });

  it("leaves Vim mode alone for any other extension", () => {
    enabledExtensionsChanged([other]);
    expect(vimActive.value).toBe(true);
    expect(messages()).toEqual([]);
  });
});
