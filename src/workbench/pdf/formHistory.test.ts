import { describe, expect, it } from "vitest";
import { FormHistory, type FieldValue } from "./formHistory";

const values = (all: Record<string, FieldValue>) => new Map(Object.entries(all));

describe("what was filled in in a PDF", () => {
  it("makes one step of what is typed in a field", () => {
    const history = new FormHistory();
    for (const text of ["A", "An", "Ann"]) history.record(values({ name: text }), "name");
    history.record(values({ name: "Ann", city: "R" }), "city");
    expect(history.undo()).toEqual(new Map([["city", undefined]]));
    expect(history.undo()).toEqual(new Map([["name", undefined]]));
    expect(history.undo()).toBeUndefined();
    expect(history.redo()).toEqual(new Map([["name", "Ann"]]));
    expect(history.redo()).toEqual(new Map([["city", "R"]]));
    expect(history.redo()).toBeUndefined();
  });

  it("starts another step when the user has left the field", () => {
    const history = new FormHistory();
    history.record(values({ name: "A" }), "name");
    history.close();
    history.record(values({ name: "AB" }), "name");
    expect(history.undo()).toEqual(new Map([["name", "A"]]));
  });

  it("takes back everything that one click has changed", () => {
    const history = new FormHistory();
    history.settle(values({ blue: false }));
    history.record(values({ red: false, blue: true }));
    expect(history.undo()).toEqual(new Map<string, FieldValue | undefined>([["red", undefined], ["blue", false]]));
  });

  it("has no step for what drawing a form notes, or for no change", () => {
    const history = new FormHistory();
    history.settle(values({ blue: false }));
    expect(history.record(values({ blue: false }))).toBe(false);
    history.record(values({ tags: ["a", "b"] }));
    expect(history.record(values({ tags: ["a", "b"] }))).toBe(false);
    expect(history.undo()).toEqual(new Map<string, FieldValue | undefined>([["blue", false], ["tags", undefined]]));
    expect(history.canUndo.value).toBe(false);
  });

  it("forgets what was undone when something else is filled in", () => {
    const history = new FormHistory();
    history.record(values({ name: "A" }), "name");
    history.undo();
    history.record(values({ name: "B" }), "name");
    expect(history.canRedo.value).toBe(false);
  });

  it("knows whether it is saved, also when a save is undone", () => {
    const history = new FormHistory();
    expect(history.dirty.value).toBe(false);
    history.record(values({ name: "A" }), "name");
    expect(history.dirty.value).toBe(true);
    history.markSaved();
    expect(history.dirty.value).toBe(false);
    // The user never left the field.
    history.record(values({ name: "AB" }), "name");
    expect(history.dirty.value).toBe(true);
    expect(history.undo()).toEqual(new Map([["name", "A"]]));
    expect(history.dirty.value).toBe(false);
    history.undo();
    expect(history.dirty.value).toBe(true);
    history.redo();
    expect(history.dirty.value).toBe(false);
  });

  it("is not saved with what was typed while it was", () => {
    const history = new FormHistory();
    history.record(values({ name: "A" }), "name");
    const { state } = history;
    history.record(values({ name: "AB" }), "name");
    history.markSaved(state);
    expect(history.dirty.value).toBe(true);
  });

  it("stays unsaved when it comes from a backup", () => {
    const history = new FormHistory();
    history.settle(values({ name: "A" }));
    history.markUnsaved();
    expect(history.dirty.value).toBe(true);
    history.record(values({ name: "B" }), "name");
    history.undo();
    expect(history.dirty.value).toBe(true);
    history.markSaved();
    expect(history.dirty.value).toBe(false);
  });
});
