import { describe, expect, it, vi } from "vitest";

vi.mock("../../editor-core/monaco", () => ({ monaco: {} }));
vi.mock("../../editor-core/textFiles", () => ({ textFiles: {} }));
vi.mock("./debugService", () => ({}));
vi.mock("../editor/editors", () => ({ editors: {} }));
vi.mock("../quickinput/quickinput", () => ({ quickInput: {} }));
vi.mock("../ui/contextMenu", () => ({ showContextMenu: () => undefined }));
vi.mock("../menus", () => ({ contextMenu: () => [], contextOfEditor: () => undefined }));

const { expressionAt } = await import("./debugEditor");

describe("debug hover", () => {
  it("evaluates up to the hovered part, as VS Code does", () => {
    const line = "  total = order.items[0].price + p->next->value;";
    const at = (text: string, offset = 0) => expressionAt(line, line.indexOf(text) + 1 + offset);
    expect(at("total")?.expression).toBe("total");
    expect(at("order")?.expression).toBe("order");
    expect(at("items", 2)?.expression).toBe("order.items");
    expect(at("price")?.expression).toBe("order.items[0].price");
    expect(at("next")?.expression).toBe("p->next");
    expect(at("value")?.expression).toBe("p->next->value");
    expect(at("=")).toBeUndefined();
    expect(at("order")).toMatchObject({ start: line.indexOf("order") + 1, end: line.indexOf("order") + 6 });
  });
});
