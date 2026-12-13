// Protocol messages of debug adapters in a stream of bytes: each has a
// header that says how long it is.

const END = Buffer.from("\r\n\r\n");

export class DapReader {
  private rest: Buffer = Buffer.alloc(0);

  /** The messages that are whole with these bytes. What is no message is passed over. */
  push(bytes: Uint8Array): object[] {
    this.rest = this.rest.length ? Buffer.concat([this.rest, bytes]) : Buffer.from(bytes);
    const found: object[] = [];
    for (;;) {
      const end = this.rest.indexOf(END);
      if (end < 0) return found;
      const length = /content-length:\s*(\d+)/i.exec(this.rest.toString("latin1", 0, end))?.[1];
      const start = end + END.length;
      if (length === undefined) {
        this.rest = this.rest.subarray(start);
        continue;
      }
      const stop = start + Number(length);
      if (this.rest.length < stop) return found;
      const text = this.rest.toString("utf8", start, stop);
      this.rest = this.rest.subarray(stop);
      try {
        found.push(JSON.parse(text) as object);
      } catch {
        // Nobody could answer it.
      }
    }
  }
}

export function dapFrame(message: object): Buffer {
  const body = Buffer.from(JSON.stringify(message));
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
}
