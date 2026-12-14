// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const network = vi.hoisted(() => ({ online: true }));
const service = vi.hoisted(() => ({ agentHost: vi.fn(), openLink: vi.fn() }));
vi.mock("monaco-editor/base/browser/markdownRenderer", () => ({ renderMarkdown: vi.fn() }));
vi.mock("../../editor-core/monaco", () => ({ monaco: {} }));
vi.mock("../../editor-core/languages", () => ({ findLanguage: () => undefined }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../platform/ipc", () => ({ errorMessage: String, isPlatformError: () => false, networkOnline: async () => network.online }));
vi.mock("../commands", () => ({ executeCommand: vi.fn() }));
vi.mock("../notifications/notifications", () => ({ notifications: { error: vi.fn() } }));
vi.mock("../product", () => ({ product: { name: "Twominal Code" } }));
vi.mock("../workspace", () => ({ workspaceFolders: signal([]) }));
vi.mock("./agentsService", () => ({ ...service, installErrors: signal(new Map()) }));

import { AgentsPage } from "./AgentsPage";

const catalog = { entries: signal<object[]>([]), loading: signal(false), installing: signal(new Map()), offline: signal<string | null>(null), fetchedAt: signal<number | null>(null), loadRegistry: vi.fn(async () => undefined) };
let root: HTMLElement;
const notes = () => [...root.querySelectorAll("[role=status]")].map((note) => note.textContent);
const look = () =>
  act(async () => {
    dispatchEvent(new Event("focus"));
    await new Promise((done) => setTimeout(done, 0));
  });

beforeEach(async () => {
  vi.clearAllMocks();
  service.agentHost.mockReturnValue({ catalog });
  root = document.createElement("div");
  document.body.append(root);
  await act(() => render(<AgentsPage />, root));
});
afterEach(() => {
  render(null, root);
  root.remove();
});

it("says that there is no network rather than what failed, and reads the registry when it is back (REL-3)", async () => {
  expect(catalog.loadRegistry).toHaveBeenCalledOnce();
  catalog.offline.value = "cannot reach the registry: dns error";
  await look();
  // With a network, it is the server that does not answer.
  expect(notes()).toEqual(["The list of agents could not be updated: cannot reach the registry: dns error. Installed agents are still listed."]);
  network.online = false;
  await look();
  expect(notes()).toEqual([expect.stringMatching(/^You are offline\. Agents cannot reach their models .* Installed agents are still listed\.$/)]);
  expect(catalog.loadRegistry).toHaveBeenCalledOnce();
  network.online = true;
  await look();
  expect(catalog.loadRegistry).toHaveBeenCalledTimes(2);
  expect(catalog.loadRegistry).toHaveBeenLastCalledWith(false);
});

it("says before an agent is installed that its download cannot be checked (SEC-5)", async () => {
  const entry = (id: string, source: object, more: object = {}) => ({ id, name: id, description: "", ready: false, registry: { id, name: id, version: "2", authors: [], source }, ...more });
  const bare = { kind: "binary", archive: "https://example.com/a", cmd: "a", sha256: null };
  await act(
    () =>
      void (catalog.entries.value = [
        entry("bare", bare),
        entry("checked", { ...bare, sha256: "ab" }),
        entry("npm", { kind: "npm", package: "a@1.0.0" }),
        entry("uv", { kind: "uv", package: "a==1" }),
        // It is there, and nothing would be downloaded.
        entry("there", bare, { ready: true, installed: { version: "2" } }),
        entry("older", bare, { ready: true, installed: { version: "1" }, update: "2" }),
        entry("own", bare, { ready: true, setting: { command: "a" } }),
      ]),
  );
  const warned = [...root.querySelectorAll(".agents-card")].flatMap((card) => (card.querySelector(".agent-note-warning") ? [`${card.getAttribute("aria-label")}: ${card.querySelector(".agent-note-warning")!.textContent}`] : []));
  expect(warned.sort()).toEqual([
    "bare: The registry has no checksum for this agent, so its download cannot be verified.",
    "older: The registry has no checksum for this agent, so its download cannot be verified.",
    "uv: This agent is installed with uv, and what uv downloads cannot be verified here.",
  ]);
});
