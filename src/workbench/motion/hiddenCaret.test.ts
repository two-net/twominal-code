// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ screenReaderOn: vi.fn(async () => false) }));
vi.mock("../../platform/ipc", () => ipc);

import { REST_AFTER_MS, watchInput } from "../../base/motion";
import { startHiddenCaret } from "./hiddenCaret";

describe("the caret of a box that is out of sight (PERF-4)", () => {
  let box: HTMLTextAreaElement;
  let stop: () => void;
  const state = () => [box.value, box.selectionStart, box.selectionEnd];
  const rest = () => vi.advanceTimersByTimeAsync(REST_AFTER_MS);
  const make = (name: string) => {
    document.body.innerHTML = `<textarea class="${name}"></textarea>`;
    box = document.querySelector("textarea")!;
    box.focus();
    box.value = "some word";
    box.setSelectionRange(4, 4);
  };
  // The window is watched from its start to its end.
  beforeAll(() => {
    vi.useFakeTimers();
    watchInput();
  });
  afterAll(() => void vi.useRealTimers());
  beforeEach(() => {
    ipc.screenReaderOn.mockResolvedValue(false);
    window.dispatchEvent(new Event("pointermove"));
    stop = startHiddenCaret();
    make("inputarea");
  });
  afterEach(() => stop());

  it.each(["keydown", "compositionstart", "beforeinput", "textInput", "copy", "paste", "pointermove"])("rests as a selection, and is back before anybody hears of a %s", async (type) => {
    for (const name of ["inputarea", "xterm-helper-textarea"]) {
      make(name);
      window.dispatchEvent(new Event("pointermove"));
      await rest();
      expect(state()).toEqual(["\u200b", 0, 1]);
      let heard: unknown;
      box.addEventListener(type, () => (heard = state()), { capture: true });
      box.dispatchEvent(new Event(type, { bubbles: true }));
      expect(heard).toEqual(["some word", 4, 4]);
      box.dispatchEvent(new Event("compositionend", { bubbles: true }));
    }
    // And again, the next time nobody is there.
    await rest();
    expect(state()).toEqual(["\u200b", 0, 1]);
  });

  it("stays as it is where somebody sees it, hears it or has not finished", async () => {
    make("message");
    await rest();
    expect(state()).toEqual(["some word", 4, 4]);

    make("inputarea");
    window.dispatchEvent(new Event("keydown"));
    ipc.screenReaderOn.mockResolvedValue(true);
    await rest();
    expect(state()).toEqual(["some word", 4, 4]);

    ipc.screenReaderOn.mockResolvedValue(false);
    box.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    await rest();
    expect(state()).toEqual(["some word", 4, 4]);
    box.dispatchEvent(new Event("compositionend", { bubbles: true }));

    window.dispatchEvent(new Event("keydown"));
    box.setSelectionRange(0, 4);
    await rest();
    expect(state()).toEqual(["some word", 0, 4]);
  });

  it("does not undo what the editor wrote in it meanwhile", async () => {
    await rest();
    box.value = "other";
    box.setSelectionRange(1, 1);
    box.dispatchEvent(new Event("keydown", { bubbles: true }));
    expect(state()).toEqual(["other", 1, 1]);
  });

  it("rests again after the editor wrote in it, with what is in it now", async () => {
    await rest();
    box.value = "other";
    box.setSelectionRange(1, 1);
    document.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(state()).toEqual(["\u200b", 0, 1]);
    // Its own change is none of the editor's.
    document.dispatchEvent(new Event("selectionchange"));
    expect(vi.getTimerCount()).toBe(0);
    box.dispatchEvent(new Event("keydown", { bubbles: true }));
    expect(state()).toEqual(["other", 1, 1]);
  });

  it("is back if the input comes while it is asked for a screen reader", async () => {
    let answer!: (on: boolean) => void;
    ipc.screenReaderOn.mockReturnValue(new Promise((done) => (answer = done)));
    await rest();
    box.dispatchEvent(new Event("keydown", { bubbles: true }));
    answer(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toEqual(["some word", 4, 4]);
  });
});
