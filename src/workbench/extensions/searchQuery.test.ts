import { describe, expect, it } from "vitest";
import { parseQuery, shortCount, withPart } from "./searchQuery";

describe("the search box of the Extensions view", () => {
  it.each([
    ["python  lint", { text: "python lint" }],
    ["@installed py", { text: "py", filter: "installed" }],
    ["@outdated", { text: "", filter: "updates" }],
    ["@recommended:workspace", { text: "", filter: "recommended" }],
    ['@category:"programming languages" go', { text: "go", category: "Programming Languages" }],
    ["@category:themes", { text: "", category: "Themes" }],
    ["@category:", { text: "" }],
    ["theme @sort:installs", { text: "theme", sort: "downloadCount" }],
    ["@sort:nonsense x", { text: "x" }],
    ["@popular", { text: "", sort: "downloadCount" }],
    ["@id:ms-python.python @id:a.b", { text: "", ids: ["ms-python.python", "a.b"] }],
    ["@id: x", { text: "x" }],
    ["@someone", { text: "@someone" }],
  ])("%s", (text, expected) => {
    expect(parseQuery(text)).toEqual({ ids: [], filter: undefined, category: undefined, sort: undefined, ...expected });
  });

  it("changes one part", () => {
    expect(withPart("python", "sort", "rating")).toBe("python @sort:rating");
    expect(withPart("python @sort:rating x", "sort", "installs")).toBe("python x @sort:installs");
    expect(withPart('@category:"data science" a', "category", "Extension Packs")).toBe('a @category:"Extension Packs"');
    expect(withPart("a @sort:rating", "sort", undefined)).toBe("a");
  });

  it("shortens counts", () => {
    expect([7, 999, 1500, 999_499, 999_900, 10_157_772, 3_000_000].map(shortCount)).toEqual(["7", "999", "2K", "999K", "1M", "10.2M", "3M"]);
  });
});
