// The text of a model as UTF-8. A long one is read piece by piece, and the
// window gets its turn in between, so that typing in it does not wait (SRS
// PERF-6). What comes out is the text as it was when this was called.

import type { monaco } from "./monaco";

/** How long it works before the window gets its turn, in milliseconds. */
const SLICE = 4;

// A timer would wait longer, and for a whole second in a window that is hidden.
const channel = new MessageChannel();
const waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
// Node.js, in the tests, would not end.
(channel.port1 as { unref?: () => void }).unref?.();
const turn = () =>
  new Promise<void>((done) => {
    waiting.push(done);
    channel.port2.postMessage(0);
  });

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** `head` comes before the text. */
export async function textBytes(model: Pick<monaco.editor.ITextModel, "createSnapshot">, head = ""): Promise<Uint8Array> {
  const snapshot = model.createSnapshot();
  const utf8 = new TextEncoder();
  const parts = [utf8.encode(head)];
  // The first half of a character whose other half is in the next piece.
  let half = "";
  let from = performance.now();
  for (let piece = snapshot.read(); piece !== null; piece = snapshot.read()) {
    const text = half + piece;
    half = isHighSurrogate(text.charCodeAt(text.length - 1)) ? text.slice(-1) : "";
    parts.push(utf8.encode(half ? text.slice(0, -1) : text));
    if (performance.now() - from < SLICE) continue;
    await turn();
    from = performance.now();
  }
  if (half) parts.push(utf8.encode(half));
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
