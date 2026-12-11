import { describe, expect, it } from "vitest";
import { BreakpointModel, breakpointIcon, breakpointMessage } from "./breakpoints";

describe("breakpoints", () => {
  it("toggles, edits and sends what is enabled", () => {
    const model = new BreakpointModel();
    const changes: unknown[] = [];
    model.onChange = (c) => changes.push(c);
    const a = model.toggle("/w/a.c", 10)!;
    model.toggle("/w/a.c", 4);
    model.add("/w/b.c", 1, { logMessage: "x is {x}" });
    expect(model.source.value.map((b) => `${b.path}:${b.line}`)).toEqual(["/w/a.c:4", "/w/a.c:10", "/w/b.c:1"]);
    model.update(a, { condition: "i > 3", hitCondition: "" });
    expect(model.at("/w/a.c", 10)).toMatchObject({ condition: "i > 3" });
    expect(model.at("/w/a.c", 10)).not.toHaveProperty("hitCondition");
    model.setEnabled([model.at("/w/a.c", 4)!], false);
    expect(model.sourceArgs("/w/a.c", { conditions: true, hitConditions: true, logPoints: true }).args).toEqual([{ line: 10, condition: "i > 3" }]);
    expect(model.sourceArgs("/w/a.c", { conditions: false, hitConditions: true, logPoints: true }).args).toEqual([{ line: 10 }]);
    model.toggle("/w/a.c", 10);
    expect(model.at("/w/a.c", 10)).toBeUndefined();
    expect(changes).toContainEqual({ paths: ["/w/a.c"], functions: false });
  });

  it("sends nothing while deactivated", () => {
    const model = new BreakpointModel();
    model.add("/w/a.c", 3);
    model.addFunction("main");
    model.setExceptionFilters([{ filter: "uncaught", label: "Uncaught Exceptions", default: true }, { filter: "raised", label: "Raised Exceptions" }]);
    expect(model.exceptionArgs().filters).toEqual(["uncaught"]);
    model.setActivated(false);
    expect(model.sourceArgs("/w/a.c", { conditions: true, hitConditions: true, logPoints: true }).args).toEqual([]);
    expect(model.functionArgs().args).toEqual([]);
    expect(model.exceptionArgs().filters).toEqual([]);
  });

  it("follows edits and merges breakpoints that meet", () => {
    const model = new BreakpointModel();
    const changes: unknown[] = [];
    model.onChange = (c) => changes.push(c);
    const a = model.add("/w/a.c", 3);
    const b = model.add("/w/a.c", 8);
    model.moveLines("/w/a.c", new Map([[a.id, 5], [b.id, 10]]));
    expect(model.forPath("/w/a.c").map((x) => x.line)).toEqual([5, 10]);
    model.moveLines("/w/a.c", new Map([[a.id, 7], [b.id, 7]]));
    expect(model.forPath("/w/a.c").map((x) => x.line)).toEqual([7]);
    expect(changes.at(-1)).toEqual({ paths: ["/w/a.c"], moved: true });
  });

  it("keeps what the adapter reports", () => {
    const model = new BreakpointModel();
    const a = model.add("/w/a.c", 3);
    const b = model.add("/w/a.c", 9);
    model.setStatus([a, b], [{ id: 1, verified: true, line: 4 }, { id: 2, verified: false, message: "No code at this line" }]);
    expect(breakpointIcon(a, model.status.value.get(a.id), true)).toBe("debug-breakpoint");
    expect(breakpointIcon(b, model.status.value.get(b.id), true)).toBe("debug-breakpoint-unverified");
    expect(breakpointMessage(b, model.status.value.get(b.id), true)).toBe("No code at this line");
    model.changedByAdapter({ id: 2, verified: true, line: 10 });
    expect(model.status.value.get(b.id)).toMatchObject({ verified: true, line: 10 });
    expect(breakpointIcon({ enabled: true, condition: "x" }, undefined, false)).toBe("debug-breakpoint-conditional-disabled");
  });

  it("saves and restores", () => {
    const model = new BreakpointModel();
    model.add("/w/a.c", 3, { condition: "x" });
    model.addFunction("main");
    model.setExceptionFilters([{ filter: "uncaught", label: "Uncaught", default: true }]);
    model.setActivated(false);
    const copy = new BreakpointModel();
    copy.restore(JSON.parse(JSON.stringify(model.save())));
    expect(copy.source.value).toMatchObject([{ path: "/w/a.c", line: 3, condition: "x", enabled: true }]);
    expect(copy.functions.value).toMatchObject([{ name: "main", enabled: true }]);
    expect(copy.exceptions.value).toMatchObject([{ filter: "uncaught", enabled: true }]);
    expect(copy.activated.value).toBe(false);
  });
});
