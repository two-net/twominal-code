// @vitest-environment happy-dom
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ networkOnline: vi.fn(async () => true) }));
vi.mock("../platform/ipc", () => ipc);

import { useNetwork } from "./network";

const back = vi.fn();
function Place({ waits = false }: { waits?: boolean }) {
  return <>{useNetwork(waits, back) ? "offline" : "online"}</>;
}

let root: HTMLElement;
const draw = (what: preact.ComponentChild) => act(() => render(what, root));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms).then(() => undefined));
const asked = () => ipc.networkOnline.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  ipc.networkOnline.mockImplementation(async () => true);
  root = document.createElement("div");
});
afterEach(async () => {
  await draw(null);
  vi.useRealTimers();
});

it("asks nothing again at rest (PERF-4)", async () => {
  await draw(<Place />);
  await pass(60_000);
  expect([root.textContent, asked()]).toEqual(["online", 1]);
  await draw(null);
  dispatchEvent(new Event("focus"));
  await pass(60_000);
  expect(asked()).toBe(1);
});

it("notices that the network goes while an agent works, and that it is back", async () => {
  await draw(<Place waits />);
  await pass(0);
  ipc.networkOnline.mockImplementation(async () => false);
  await pass(15_000);
  expect(root.textContent).toBe("offline");
  expect(back).not.toHaveBeenCalled();
  ipc.networkOnline.mockImplementation(async () => true);
  await pass(5000);
  expect(root.textContent).toBe("online");
  expect(back).toHaveBeenCalledOnce();
  // The agent is done.
  await draw(<Place />);
  const before = asked();
  await pass(60_000);
  expect(asked()).toBe(before);
});

it("looks when the system tells of a change, or the user comes back", async () => {
  await draw(<Place />);
  await pass(0);
  ipc.networkOnline.mockImplementation(async () => false);
  dispatchEvent(new Event("offline"));
  await pass(0);
  expect(root.textContent).toBe("offline");
  ipc.networkOnline.mockImplementation(async () => true);
  dispatchEvent(new Event("focus"));
  await pass(0);
  expect(root.textContent).toBe("online");
});

it("does not take the answer to an earlier question, and warns of nothing it does not know", async () => {
  let late!: (online: boolean) => void;
  ipc.networkOnline.mockImplementationOnce(() => new Promise((done) => (late = done)));
  await draw(<Place />);
  dispatchEvent(new Event("focus"));
  await pass(0);
  late(false);
  await pass(0);
  expect(root.textContent).toBe("online");
  ipc.networkOnline.mockImplementation(async () => Promise.reject(new Error("no such command")));
  dispatchEvent(new Event("focus"));
  await pass(0);
  expect(root.textContent).toBe("online");
});
