import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", () => ({ encodeText: vi.fn() }));

import { decode, encode, sniff } from "./encoding";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("decode", () => {
  it("reads UTF-8, with and without a BOM", () => {
    expect(decode(new TextEncoder().encode("héllo"))).toEqual({ text: "héllo", encoding: "utf8" });
    expect(decode(bytes(0xef, 0xbb, 0xbf, 0x61))).toEqual({ text: "a", encoding: "utf8bom" });
  });

  it("lets a BOM win over the preferred encoding", () => {
    expect(decode(bytes(0xff, 0xfe, 0x61, 0x00), "windows1252")).toEqual({ text: "a", encoding: "utf16le" });
    expect(decode(bytes(0xfe, 0xff, 0x00, 0x61))).toEqual({ text: "a", encoding: "utf16be" });
  });

  it("recognises UTF-16 without a BOM", () => {
    expect(decode(bytes(0x61, 0x00, 0x62, 0x00))).toEqual({ text: "ab", encoding: "utf16le" });
  });

  it("uses the preferred legacy encoding", () => {
    expect(decode(bytes(0x63, 0x61, 0x66, 0xe9), "windows1252")).toEqual({ text: "café", encoding: "windows1252" });
  });

  it("keeps a preferred UTF-8 with BOM", () => {
    expect(decode(bytes(0x61), "utf8bom").encoding).toBe("utf8bom");
  });
});

describe("sniff", () => {
  it("calls NUL bytes binary", () => {
    expect(sniff(bytes(0x89, 0x50, 0x4e, 0x47, 0x00, 0x1a, 0x00, 0x00, 0x0d)).binary).toBe(true);
    expect(sniff(new TextEncoder().encode("plain text")).binary).toBe(false);
  });
});

describe("encode", () => {
  it("round-trips the Unicode encodings", async () => {
    for (const encoding of ["utf8", "utf8bom", "utf16le", "utf16be"]) {
      const encoded = await encode("héllo ✓", encoding, true);
      expect(decode(encoded).text).toBe("héllo ✓");
      expect(decode(encoded).encoding).toBe(encoding);
    }
  });

  it("writes no UTF-16 BOM unless the file had one", async () => {
    expect([...(await encode("a", "utf16le", false))]).toEqual([0x61, 0x00]);
  });
});
