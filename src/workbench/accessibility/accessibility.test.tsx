// @vitest-environment happy-dom
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const system = vi.hoisted(() => ({ screenReaderOn: vi.fn(async (): Promise<boolean | null> => null) }));
vi.mock("../../platform/ipc", async (original) => ({ ...(await original<object>()), ...system }));
const monacoTold = vi.hoisted(() => vi.fn());
vi.mock("../services", async (original) => ({ ...(await original<object>()), optimizeMonacoForScreenReader: monacoTold }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

const { announce, startAnnouncing } = await import("./announce");
const { useAnnounced } = await import("./useAnnounced");
const { screenReaderActive, screenReaderMayRead, startScreenReader } = await import("./screenReader");
const { findReadable, registerReadable } = await import("./readable");
const { configuration } = await import("../config/configuration");

describe("what is announced (ACC-3)", () => {
  const told = (role: string) => [...document.querySelectorAll(`.announcements [role=${role}]`)].map((place) => place.textContent).join("");
  beforeEach(() => {
    vi.useFakeTimers();
    startAnnouncing();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });
  const later = () => vi.advanceTimersByTime(1000);

  it("is said once it stays, and only the last of the same thing", () => {
    announce("1 result", { about: "search" });
    announce("12 results", { about: "search" });
    announce("Saved");
    expect(told("status")).toBe("");
    later();
    expect(told("status")).toBe("12 results\nSaved");
    // The same once more is something new, so it is written elsewhere.
    const before = [...document.querySelectorAll("[role=status]")].map((place) => place.textContent);
    announce("12 results\nSaved");
    later();
    expect([...document.querySelectorAll("[role=status]")].map((place) => place.textContent)).toEqual(before.reverse());
  });

  it("is not said when there is nothing to say any more, and at once when it cannot wait", () => {
    announce("3 results", { about: "search" });
    announce("", { about: "search" });
    later();
    expect(told("status")).toBe("");
    announce("Cannot save", { urgent: true });
    expect(told("alert")).toBe("Cannot save");
  });

  it("is what changes in a view, not what it opens with", () => {
    const root = document.createElement("div");
    const View = ({ text }: { text: string }) => {
      useAnnounced(text, "view");
      return <p>{text}</p>;
    };
    act(() => render(<View text="No results" />, root));
    later();
    expect(told("status")).toBe("");
    act(() => render(<View text="2 results" />, root));
    later();
    expect(told("status")).toBe("2 results");
    act(() => render(null, root));
  });
});

describe("whether a screen reader reads (ACC-3)", () => {
  const set = (value: string | undefined) => {
    vi.spyOn(configuration, "get").mockImplementation((key: string) => (key === "editor.accessibilitySupport" ? (value ?? "auto") : undefined) as never);
    configuration.version.value++;
  };
  afterEach(() => void vi.restoreAllMocks());

  it("is what the system says, asked again when the window gets the focus", async () => {
    set("auto");
    startScreenReader();
    await vi.waitFor(() => expect(system.screenReaderOn).toHaveBeenCalled());
    // Linux does not say: nothing is made slower, but nobody is made silent either.
    expect(screenReaderActive.value).toBe(false);
    expect(await screenReaderMayRead()).toBe(true);

    system.screenReaderOn.mockResolvedValue(true);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(screenReaderActive.value).toBe(true));
    expect(monacoTold).toHaveBeenLastCalledWith(true);

    system.screenReaderOn.mockResolvedValue(false);
    expect(await screenReaderMayRead()).toBe(false);
    expect(monacoTold).toHaveBeenLastCalledWith(false);
  });

  it("is what the user chose, whatever the system says", async () => {
    system.screenReaderOn.mockResolvedValue(false);
    set("on");
    expect(screenReaderActive.value).toBe(true);
    expect(await screenReaderMayRead()).toBe(true);
    system.screenReaderOn.mockResolvedValue(true);
    set("off");
    expect(screenReaderActive.value).toBe(false);
    expect(await screenReaderMayRead()).toBe(false);
  });
});

it("finds the first thing that is only drawn", () => {
  let terminal = false;
  registerReadable(() => (terminal ? { name: "Output", text: "$ ls" } : undefined));
  registerReadable(() => ({ name: "Proposal", text: "Added:" }));
  expect(findReadable()?.name).toBe("Proposal");
  terminal = true;
  expect(findReadable()?.name).toBe("Output");
});
