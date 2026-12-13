import { describe, expect, it } from "vitest";
import { decode, describeError, encode, join, MessageReader, restoreError, type SharedTypes } from "./codec";
import { isCancelled, Rpc, type Token } from "./rpc";

class Place {
  constructor(readonly line: number) {}
}
const types: SharedTypes = {
  encode: (value) => (value instanceof Place ? ["place", { l: value.line }] : undefined),
  decode: (type, data) => (type === "place" ? new Place((data as { l: number }).l) : data),
};
const round = (value: unknown) => decode(encode(value, types).subarray(4), types);

describe("messages (EXT-8)", () => {
  it("bring back what JSON has no word for", () => {
    const value = { a: [1, undefined, null, "ü "], place: new Place(3), nested: { places: [new Place(1)] }, $: "mine", v: 1, far: Infinity, date: new Date(0) };
    expect(round(value)).toEqual({ a: [1, undefined, null, "ü "], place: new Place(3), nested: { places: [new Place(1)] }, $: "mine", v: 1, far: 0x7fffffff, date: "1970-01-01T00:00:00.000Z" });
    expect(round(undefined)).toBeNull();
    expect(round([() => 1])).toEqual([undefined]);
    const error = round(Object.assign(new TypeError("no"), { code: "X" })) as Error & { code: string };
    expect([error instanceof Error, error.name, error.message, error.code]).toEqual([true, "TypeError", "no", "X"]);
  });

  it("carry bytes beside the text", () => {
    const sent = round({ one: new Uint8Array([1, 2, 255]), two: [new TextEncoder().encode("hi"), new Uint8Array([9, 8]).buffer], none: new Uint8Array() }) as { one: Uint8Array; two: [Uint8Array, ArrayBuffer]; none: Uint8Array };
    expect([...sent.one]).toEqual([1, 2, 255]);
    expect(new TextDecoder().decode(sent.two[0])).toBe("hi");
    expect(sent.two[1]).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(sent.two[1])]).toEqual([9, 8]);
    expect(sent.none).toHaveLength(0);
  });

  it("do not hold on to the buffer that they came in", () => {
    // That of Node.js shares its memory with its slices, and is used again.
    class Buffer extends Uint8Array {
      override slice(start?: number, end?: number) {
        return this.subarray(start, end) as Uint8Array<ArrayBuffer>;
      }
    }
    const stream = new Buffer(encode({ bytes: new Uint8Array([1, 2, 3]) }));
    const { bytes } = decode(stream.subarray(4)) as { bytes: Uint8Array };
    stream.fill(0);
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("refuse what contains itself, but not what is there twice", () => {
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(() => encode(loop)).toThrow("contains itself");
    const twice = { x: 1 };
    expect(round([twice, twice])).toEqual([twice, twice]);
  });

  it("leave prototypes alone", () => {
    const read = round(JSON.parse(`{"__proto__": {"$": "x"}, "a": {"b": 1}}`)) as object;
    expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
  });

  it("are found in a stream, however it is cut", () => {
    const bytes = join([encode("one"), encode({ two: new Uint8Array([1]) }), encode(3)]);
    for (const size of [1, 3, 7, bytes.length]) {
      const read: unknown[] = [];
      const reader = new MessageReader((message) => read.push(decode(message)));
      for (let at = 0; at < bytes.length; at += size) reader.read(bytes.subarray(at, at + size));
      expect(read).toEqual(["one", { two: new Uint8Array([1]) }, 3]);
    }
  });

  it("are put together once, however many pieces a long one comes in (PERF-6)", () => {
    const long = new Uint8Array(8 * 1024 * 1024).fill(7);
    const bytes = join([encode("one"), encode(long), encode(3)]);
    const read: unknown[] = [];
    const reader = new MessageReader((message) => read.push(decode(message)));
    const before = Uint8Array.prototype.set;
    let copied = 0;
    Uint8Array.prototype.set = function (from, at) {
      copied += from.length;
      before.call(this, from, at);
    };
    try {
      for (let at = 0; at < bytes.length; at += 1000) reader.read(bytes.subarray(at, at + 1000));
    } finally {
      Uint8Array.prototype.set = before;
    }
    expect(read.map((one) => (one instanceof Uint8Array ? one.length : one))).toEqual(["one", long.length, 3]);
    expect(copied).toBeLessThan(bytes.length * 2);
  });
});

/** Two sides that talk to each other. */
function pair<A extends object, B extends object>(left: A, right: B) {
  const errors: string[] = [];
  const onError = (text: string, error: unknown) => errors.push(`${text}: ${(error as Error).message}`);
  const cut = (to: () => Rpc<unknown>) => new MessageReader((message) => to().receive(message));
  const toRight = cut(() => b);
  const toLeft = cut(() => a);
  const a = new Rpc<B>({ types, onError, send: (bytes) => queueMicrotask(() => toRight.read(bytes)) });
  const b = new Rpc<A>({ types, onError, send: (bytes) => queueMicrotask(() => toLeft.read(bytes)) });
  a.serve(left);
  b.serve(right);
  return { a, b, errors };
}
const settled = () => new Promise((done) => setTimeout(done, 5));

describe("calls", () => {
  it("go both ways, in order", async () => {
    const seen: unknown[] = [];
    const { a, b } = pair({ window: { name: async (n: number) => `w${n}` } }, { host: { add: (x: number, y: Place) => (seen.push(x), x + y.line), onTold: (x: number) => void seen.push(x), fail: () => Promise.reject(Object.assign(new Error("broken"), { code: "E1" })) } });
    a.remote.host.onTold(1);
    const sum = a.remote.host.add(2, new Place(3));
    a.remote.host.onTold(3);
    expect(await sum).toBe(5);
    expect(await b.remote.window.name(4)).toBe("w4");
    expect(seen).toEqual([1, 2, 3]);
    await expect(a.remote.host.fail()).rejects.toMatchObject({ message: "broken", code: "E1" });
    await expect((a.remote.host as unknown as { none(): Promise<void> }).none()).rejects.toThrow("There is no host.none.");
  });

  it("can be cancelled, and end with the connection", async () => {
    let token: Token | undefined;
    const host = { slow: (_x: number, given?: Token) => ((token = given), new Promise<string>(() => undefined)), loop: () => { const o: { o?: unknown } = {}; return (o.o = o); }, onBad: () => { throw new Error("bad"); } };
    const { a, errors } = pair({}, { host });
    const listeners: (() => void)[] = [];
    const mine = { isCancellationRequested: false, onCancellationRequested: (listener: () => void) => (listeners.push(listener), { dispose: () => undefined }) };
    const cancelled = a.remote.host.slow(1, mine);
    await settled();
    expect(token?.isCancellationRequested).toBe(false);
    listeners.forEach((run) => run());
    await expect(cancelled).rejects.toSatisfy(isCancelled);
    await settled();
    expect(token?.isCancellationRequested).toBe(true);

    await expect(a.remote.host.loop()).rejects.toThrow("contains itself");
    a.remote.host.onBad();
    await settled();
    expect(errors).toEqual(["host.onBad failed: bad"]);

    const waiting = a.remote.host.slow(2);
    a.close("It has stopped.");
    await expect(waiting).rejects.toThrow("It has stopped.");
    await expect(a.remote.host.slow(3)).rejects.toThrow("It has stopped.");
    a.remote.host.onBad();
  });
});

describe("errors", () => {
  it("say what is wrong in their stack too, wherever they come from", () => {
    const error = Object.assign(new TypeError("no file"), { code: "ENOENT" });
    const restored = restoreError(describeError(error));
    expect(restored).toMatchObject({ name: "TypeError", message: "no file", code: "ENOENT", stack: error.stack });
    expect(restoreError({ name: "Error", message: "no file", stack: "read@tauri://localhost/main.js:1:2" }).stack).toBe("Error: no file\nread@tauri://localhost/main.js:1:2");
  });
});
