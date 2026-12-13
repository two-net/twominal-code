import { describe, expect, it } from "vitest";
import { fileOfPage, packMessage, pageOrigin, pagePath, unpackMessage } from "./webviews";

const trip = (message: unknown) => unpackMessage(packMessage(message));

describe("messages between a page and its extension", () => {
  it("are JSON", () => {
    class Point {
      constructor(
        readonly x: number,
        readonly y: number,
      ) {}
    }
    expect(trip({ text: "ü", list: [1, null, true], at: new Point(1, 2), none: undefined, run: () => 1 })).toEqual({ text: "ü", list: [1, null, true], at: { x: 1, y: 2 } });
    expect(trip("text")).toBe("text");
    expect(trip(null)).toBeNull();
    expect(trip(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
  });

  it("keep bytes as what they were", () => {
    const bytes = new Uint8Array([9, 1, 2, 3, 4]);
    const back = trip({ bytes: bytes.subarray(1), floats: new Float32Array([1.5, -2]), buffer: bytes.buffer, big: new BigInt64Array([-5n]) }) as Record<string, unknown>;
    expect(back.bytes).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(back.floats).toEqual(new Float32Array([1.5, -2]));
    expect(back.big).toEqual(new BigInt64Array([-5n]));
    expect(new Uint8Array(back.buffer as ArrayBuffer)).toEqual(bytes);
  });

  it("read numbers that do not start where a number can", () => {
    const { text, parts } = packMessage([new Float64Array([0.25])]);
    const shifted = new Uint8Array(9);
    shifted.set(parts[0]!, 1);
    expect(unpackMessage({ text, parts: [shifted.subarray(1)] })).toEqual([new Float64Array([0.25])]);
  });
});

it("finds the file that an address of a page is for", () => {
  const token = "0123456789abcdef0123456789abcdef";
  const at = (origin: string, path: string) => ({ scheme: origin.split(":")[0]!, authority: origin.split("//")[1]!, path, query: "", fragment: "" }) as never;
  expect(pagePath(token, "/a b/c.png")).toBe(`/${token}/file/a b/c.png`);
  expect(fileOfPage(at(pageOrigin(5000), pagePath(token, "/a b/c.png")))).toBe("/a b/c.png");
  expect(fileOfPage(at(pageOrigin(5000), `/${token}/page`))).toBeUndefined();
  expect(fileOfPage(at("http://example.org", pagePath(token, "/a")))).toBeUndefined();
});
