import { signal } from "@preact/signals";
import { beforeEach, expect, it, vi } from "vitest";

const dialog = vi.hoisted(() => ({ message: vi.fn() }));
const memento = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("../product", () => ({ product: { name: "Twominal Code" } }));
vi.mock("../session/session", () => ({ workspaceMemento: { get: (key: string) => memento.get(key), set: (key: string, value: unknown) => memento.set(key, value) } }));
vi.mock("../trust/trust", async () => ({ workspaceTrusted: (await import("@preact/signals")).signal(false) }));

import { workspaceTrusted } from "../trust/trust";
import { allowUntrusted, followTrust, forgetUntrusted } from "./untrusted";

const trusted = workspaceTrusted as ReturnType<typeof signal<boolean>>;

beforeEach(() => {
  memento.clear();
  dialog.message.mockReset();
  trusted.value = false;
});

it("asks once for threads that start together, and keeps only a yes (SEC-2)", async () => {
  dialog.message.mockResolvedValueOnce("Cancel");
  expect(await Promise.all([allowUntrusted("grok", "Grok"), allowUntrusted("grok", "Grok")])).toEqual([false, false]);
  expect(dialog.message).toHaveBeenCalledTimes(1);
  expect(dialog.message.mock.calls[0][0]).toContain("Start Grok in a folder that you do not trust?");
  dialog.message.mockResolvedValue("Start Anyway");
  expect(await allowUntrusted("grok", "Grok")).toBe(true);
  expect(await allowUntrusted("grok", "Grok")).toBe(true);
  expect(dialog.message).toHaveBeenCalledTimes(2);
  // Each agent for itself.
  await allowUntrusted("mine", "Mine");
  expect(dialog.message).toHaveBeenCalledTimes(3);
  forgetUntrusted();
  await allowUntrusted("grok", "Grok");
  expect(dialog.message).toHaveBeenCalledTimes(4);
});

it("ends what was allowed with the trust, and only then", async () => {
  const ended = vi.fn();
  const stop = followTrust(ended);
  expect(ended).not.toHaveBeenCalled();
  dialog.message.mockResolvedValue("Start Anyway");
  await allowUntrusted("grok", "Grok");
  trusted.value = true;
  expect(ended).not.toHaveBeenCalled();
  trusted.value = false;
  expect(ended).toHaveBeenCalledTimes(1);
  await allowUntrusted("grok", "Grok");
  expect(dialog.message).toHaveBeenCalledTimes(2);
  stop();
});
