// How values travel between the window and the extension host (SRS EXT-1,
// EXT-8): JSON, with bytes beside it rather than in it, and with marks for
// what JSON has no word for. Both sides use this file, so it knows neither
// the page nor Node.js.
//
// A message is
//   total     u32  the length of all that follows
//   text      u32 length, then JSON in UTF-8
//   parts     u32 count, then for each a u32 length and its bytes
// with every number little-endian. Messages follow each other without gaps.

/** Objects that both sides have, each in a class of its own: addresses, positions and the like. */
export interface SharedTypes {
  /** A name and plain data for one of them; undefined for any other object. */
  encode(value: object): [type: string, data: unknown] | undefined;
  /** The object again, as this side has it. */
  decode(type: string, data: unknown): unknown;
}

export const NO_TYPES: SharedTypes = { encode: () => undefined, decode: (_type, data) => data };

/** A marked value: `{"$": mark, "v": data}`. An object that has a "$" of its own is marked, too. */
const MARK = "$";
const UNDEFINED = "undefined";
const BYTES = "bytes";
const BUFFER = "buffer";
const ERROR = "error";
const PLAIN = "object";

export interface SentError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
}

export function describeError(error: unknown): SentError {
  if (error instanceof Error || (typeof error === "object" && error !== null && "message" in error)) {
    const { name, message, stack, code } = error as Error & { code?: unknown };
    return { name: String(name ?? "Error"), message: String(message), stack: typeof stack === "string" ? stack : undefined, code: typeof code === "string" || typeof code === "number" ? String(code) : undefined };
  }
  return { name: "Error", message: typeof error === "string" ? error : String(error) };
}

export function restoreError(sent: SentError): Error {
  const error: Error & { code?: string } = new Error(sent.message);
  error.name = sent.name;
  // WebKit's stacks do not begin with the message, and extensions log only the stack.
  if (sent.stack !== undefined) error.stack = sent.stack.includes(sent.message) ? sent.stack : `${sent.name}: ${sent.message}\n${sent.stack}`;
  if (sent.code !== undefined) error.code = sent.code;
  return error;
}

const marked = (mark: string, data: unknown) => ({ [MARK]: mark, v: data });

function pack(value: unknown, types: SharedTypes, parts: Uint8Array[], above: object[]): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.isNaN(value) ? null : Math.sign(value) * 0x7fffffff;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "object" || value === null) return typeof value === "function" || typeof value === "symbol" ? undefined : value;
  if (above.includes(value)) throw new TypeError("This value contains itself, so it cannot be sent.");
  if (ArrayBuffer.isView(value)) return marked(BYTES, parts.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) - 1);
  if (value instanceof ArrayBuffer) return marked(BUFFER, parts.push(new Uint8Array(value)) - 1);
  above.push(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const packed = pack(item, types, parts, above);
        return packed === undefined ? marked(UNDEFINED, 0) : packed;
      });
    }
    const shared = types.encode(value);
    if (shared) return marked(shared[0], pack(shared[1], types, parts, above));
    if (value instanceof Error) return marked(ERROR, pack(describeError(value), types, parts, above));
    const { toJSON } = value as { toJSON?: unknown };
    if (typeof toJSON === "function") return pack((toJSON as () => unknown).call(value), types, parts, above);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const packed = pack((value as Record<string, unknown>)[key], types, parts, above);
      if (packed !== undefined) result[key] = packed;
    }
    return MARK in value ? marked(PLAIN, result) : result;
  } finally {
    above.pop();
  }
}

function unpack(value: unknown, types: SharedTypes, parts: readonly Uint8Array[]): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = unpack(value[i], types, parts);
    return value;
  }
  const object = value as Record<string, unknown>;
  const mark = object[MARK];
  if (mark === undefined) return unpackFields(object, types, parts);
  switch (mark) {
    case UNDEFINED:
      return undefined;
    case BYTES:
      return parts[object.v as number];
    case BUFFER: {
      const part = parts[object.v as number]!;
      return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
    }
    case ERROR:
      return restoreError(object.v as SentError);
    case PLAIN:
      return unpackFields(object.v as Record<string, unknown>, types, parts);
    default:
      return types.decode(String(mark), unpack(object.v, types, parts));
  }
}

function unpackFields(object: Record<string, unknown>, types: SharedTypes, parts: readonly Uint8Array[]): unknown {
  for (const key of Object.keys(object)) {
    const field = object[key];
    if (typeof field !== "object" || field === null) continue;
    const unpacked = unpack(field, types, parts);
    // A plain assignment to "__proto__" would do something else.
    if (unpacked !== field) Object.defineProperty(object, key, { value: unpacked, writable: true, enumerable: true, configurable: true });
  }
  return object;
}

const toUtf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export function encode(message: unknown, types: SharedTypes = NO_TYPES): Uint8Array {
  const parts: Uint8Array[] = [];
  const text = toUtf8.encode(JSON.stringify(pack(message, types, parts, []) ?? null));
  const length = 8 + text.length + parts.reduce((sum, part) => sum + 4 + part.length, 0);
  const bytes = new Uint8Array(4 + length);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const number = (value: number) => (view.setUint32(at, value, true), (at += 4));
  const block = (block: Uint8Array) => (number(block.length), bytes.set(block, at), (at += block.length));
  number(length);
  block(text);
  number(parts.length);
  parts.forEach(block);
  return bytes;
}

/** Reads one message, without its first number. */
export function decode(bytes: Uint8Array, types: SharedTypes = NO_TYPES): unknown {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const number = () => ((at += 4), view.getUint32(at - 4, true));
  const block = () => {
    const length = number();
    if (at + length > bytes.length) throw new RangeError("The message is cut off.");
    return bytes.subarray((at += length) - length, at);
  };
  const text = block();
  const count = number();
  const parts: Uint8Array[] = [];
  // Copies: what is read from the network is used again. `slice()` would not
  // copy the Buffer that Node.js reads into.
  for (let i = 0; i < count; i++) parts.push(new Uint8Array(block()));
  return unpack(JSON.parse(fromUtf8.decode(text)), types, parts);
}

/** Cuts a stream of bytes into messages. */
export class MessageReader {
  /** What has come of a message that is not whole yet, and how much of it there has to be. */
  private chunks: Uint8Array[] = [];
  private length = 0;
  private needed = 4;

  constructor(private readonly onMessage: (bytes: Uint8Array) => void) {}

  read(chunk: Uint8Array): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
    // A long message comes in many chunks: they are put together once, at its end.
    if (this.length < this.needed) return;
    const bytes = join(this.chunks);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    this.needed = 4;
    while (bytes.length - at >= 4) {
      const size = 4 + view.getUint32(at, true);
      if (at + size > bytes.length) {
        this.needed = size;
        break;
      }
      this.onMessage(bytes.subarray(at + 4, at + size));
      at += size;
    }
    this.chunks = at < bytes.length ? [bytes.subarray(at)] : [];
    this.length = bytes.length - at;
  }
}

export function join(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const all = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}
