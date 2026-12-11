import { describe, expect, it } from "vitest";
import { excludeMatcher, matchGlob } from "./glob";

describe("matchGlob", () => {
  it("stays within one name for * and ?", () => {
    expect(matchGlob("*.ts", "a.ts")).toBe(true);
    expect(matchGlob("*.ts", "src/a.ts")).toBe(false);
    expect(matchGlob("a?c", "abc")).toBe(true);
    expect(matchGlob("a?c", "a/c")).toBe(false);
  });

  it("crosses folders with **", () => {
    expect(matchGlob("**/.git", ".git")).toBe(true);
    expect(matchGlob("**/.git", "a/b/.git")).toBe(true);
    expect(matchGlob("**/.git", "a/b/.github")).toBe(false);
    expect(matchGlob("**/node_modules/*/**", "node_modules/x/index.js")).toBe(true);
    expect(matchGlob("**/node_modules/*/**", "node_modules/x")).toBe(false);
    expect(matchGlob("src/**", "src/a/b.ts")).toBe(true);
    expect(matchGlob("**", "anything/at/all")).toBe(true);
    expect(matchGlob("**/*.js", "a.js")).toBe(true);
  });

  it("supports choices and sets", () => {
    expect(matchGlob("**/*.{js,ts}", "x/y.ts")).toBe(true);
    expect(matchGlob("**/*.{js,ts}", "x/y.css")).toBe(false);
    expect(matchGlob("{src,lib}/**/*.rs", "lib/a/b.rs")).toBe(true);
    expect(matchGlob("file[0-9].txt", "file7.txt")).toBe(true);
    expect(matchGlob("file[!0-9].txt", "file7.txt")).toBe(false);
    expect(matchGlob("file[!0-9].txt", "filex.txt")).toBe(true);
  });

  it("treats regex characters literally", () => {
    expect(matchGlob("a+b(c).txt", "a+b(c).txt")).toBe(true);
    expect(matchGlob("a.b", "axb")).toBe(false);
  });
});

describe("excludeMatcher", () => {
  it("honours true, false and when-clauses", () => {
    const excluded = excludeMatcher({
      "**/.git": true,
      "**/*.log": false,
      "**/*.js": { when: "$(basename).ts" },
    });
    expect(excluded(".git")).toBe(true);
    expect(excluded("debug.log")).toBe(false);
    expect(excluded("src/a.js", () => ["a.js", "a.ts"])).toBe(true);
    expect(excluded("src/b.js", () => ["b.js"])).toBe(false);
  });
});
