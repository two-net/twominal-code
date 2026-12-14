// Times of keys and frames, as the user sees them.

import Clock from "./clock?worker";

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Resolves when the next frame has been laid out and painted. */
export const painted = () => new Promise<void>((done) => requestAnimationFrame(() => afterPaint(done)));

// A message is a task of its own, which comes once the frame is done. A timer
// would be put off by some milliseconds.
const channel = new MessageChannel();
const waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
const afterPaint = (run: () => void) => {
  waiting.push(run);
  channel.port2.postMessage(0);
};

/** Waits until `is` holds. */
export async function until(is: () => unknown, what: string, limit = 30_000): Promise<void> {
  for (const end = Date.now() + limit; !is(); await sleep(20)) if (Date.now() > end) throw new Error(`Waited too long until ${what}.`);
}

const round = (n: number) => Math.round(n * 10) / 10;
function quantile(sorted: readonly number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? NaN;
}

export interface Spread {
  count: number;
  median: number;
  p95: number;
  p99: number;
  max: number;
}
export function spread(values: readonly number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, median: round(quantile(sorted, 0.5)), p95: round(quantile(sorted, 0.95)), p99: round(quantile(sorted, 0.99)), max: round(sorted.at(-1) ?? NaN) };
}

// ---- Keys ----

/** What Chromium has for an editor: its text goes there, and not into the element. */
interface EditContext extends EventTarget {
  readonly selectionStart: number;
  readonly selectionEnd: number;
  updateText(from: number, to: number, text: string): void;
  updateSelection(from: number, to: number): void;
}
declare const TextUpdateEvent: new (type: string, init: object) => Event;

/** Puts a text where the cursor is, as the web view does after a key. */
function insert(target: Element, text: string): void {
  const { editContext } = target as { editContext?: EditContext | null };
  if (!editContext) return void document.execCommand("insertText", false, text);
  if (text === "\n") return void target.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true }));
  const from = Math.min(editContext.selectionStart, editContext.selectionEnd);
  const to = Math.max(editContext.selectionStart, editContext.selectionEnd);
  const cursor = from + text.length;
  editContext.updateText(from, to, text);
  editContext.updateSelection(cursor, cursor);
  editContext.dispatchEvent(new TextUpdateEvent("textupdate", { text, updateRangeStart: from, updateRangeEnd: to, selectionStart: cursor, selectionEnd: cursor }));
}

/** A key as the web view gives it: the event, and then the text goes into what has the focus. */
function press(text: string): void {
  const target = document.activeElement ?? document.body;
  const key = text === "\n" ? "Enter" : text;
  const keyCode = text === "\n" ? 13 : text.toUpperCase().charCodeAt(0);
  const event = (type: string) => {
    const made = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(made, "keyCode", { value: /^[\w\n ]$/.test(text) ? keyCode : 0 });
    return made;
  };
  if (target.dispatchEvent(event("keydown"))) insert(target, text);
  target.dispatchEvent(event("keyup"));
}

/**
 * Types a text, and gives for each key how long it took from the key to the
 * end of the frame that shows it (SRS PERF-2), and how long the page worked on
 * the key itself. `gap`: milliseconds between keys, at least and at most.
 */
export async function type(text: string, gap: readonly [number, number] = [45, 125]): Promise<{ latency: Spread; work: Spread; slowest: { at: number; ms: number }[] }> {
  const clock = new Clock();
  const latency: number[] = [];
  const work: number[] = [];
  // The same gaps each time, and none that goes with the frames.
  let seed = 7;
  // Now and then the user thinks for a second, which is when backups are
  // written, or for a moment, which is when changes are compared with Git's.
  const pause = (i: number) => (i % 20 === 19 ? 950 : i % 20 === 9 ? 160 : 0);
  const gaps = [...text].map((_, i) => pause(i) + gap[0] + ((seed = (seed * 16807) % 2147483647) / 2147483647) * (gap[1] - gap[0]));
  let index = 0;
  let left = text.length;
  await new Promise<void>((done) => {
    clock.onmessage = ({ data: pressedAt }: MessageEvent<number | undefined>) => {
      if (pressedAt === undefined) return;
      const mine = index++;
      const from = performance.now();
      press(text[mine]);
      work[mine] = performance.now() - from;
      void painted().then(() => {
        latency[mine] = Date.now() - pressedAt;
        if (--left === 0) done();
      });
    };
    clock.postMessage(gaps);
  });
  clock.terminate();
  const slowest = latency.map((ms, at) => ({ at, ms })).sort((a, b) => b.ms - a.ms).slice(0, 5);
  return { latency: spread(latency), work: spread(work), slowest };
}

// ---- Frames ----

/** One frame at 60 a second, and from when on one counts as late: the next one was due. */
const FRAME = 1000 / 60;
const LATE = FRAME * 1.5;

export interface Frames {
  /** Over the whole time. */
  fps: number;
  /** In the worst second. */
  worstSecond: number;
  frames: number;
  /** Frames that came a whole one too late, in percent. */
  late: number;
  longest: number;
}

export function frames(times: readonly number[]): Frames {
  const gaps = times.slice(1).map((time, i) => time - times[i]);
  return summary(gaps, worst(times));
}
function worst(times: readonly number[]): number {
  let least = Infinity;
  for (let from = 0, to = 0; to < times.length; to++) {
    while (times[to] - times[from] >= 1000) least = Math.min(least, ((to - from) * 1000) / (times[to] - times[from++]));
  }
  return least;
}
function summary(gaps: readonly number[], worstSecond: number): Frames {
  const total = gaps.reduce((sum, gap) => sum + gap, 0);
  const fps = (gaps.length * 1000) / total;
  return { fps: round(fps), worstSecond: round(Number.isFinite(worstSecond) ? worstSecond : fps), frames: gaps.length, late: round((gaps.filter((gap) => gap > LATE).length / gaps.length) * 100), longest: round(Math.max(...gaps)) };
}

/** Calls `step` in each frame until it gives false or the time is up, and says how the frames came. */
export async function during(ms: number, step: (elapsed: number) => unknown): Promise<Frames> {
  const times: number[] = [];
  await new Promise<void>((done) => {
    const frame = () => {
      const now = performance.now();
      times.push(now);
      const elapsed = now - times[0];
      if (elapsed >= ms || step(elapsed) === false) return done();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  if (times.length < 2) throw new Error("No frames were recorded.");
  return frames(times);
}

/**
 * Frames of something that moves after each `act`: from the first one that
 * shows it on. How long that one takes is given apart, as `response`.
 */
export async function moving(acts: readonly (() => unknown)[], ms = 200): Promise<Frames & { response: Spread }> {
  const gaps: number[] = [];
  const response: number[] = [];
  for (const act of acts) {
    await sleep(250);
    const from = performance.now();
    void act();
    await painted();
    response.push(performance.now() - from);
    const times: number[] = [];
    await new Promise<void>((done) => {
      const frame = () => {
        times.push(performance.now());
        if (times.at(-1)! - times[0] >= ms) return done();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    gaps.push(...times.slice(1).map((time, i) => time - times[i]));
  }
  return { ...summary(gaps, Infinity), response: spread(response) };
}

/** Times in which the page could do nothing else, of 50 ms or more, while `run` runs. */
export async function blocks<T>(run: () => Promise<T>): Promise<{ result: T; blocks: number[] }> {
  const found: number[] = [];
  let last = performance.now();
  let on = true;
  const beat = () => {
    const now = performance.now();
    if (now - last >= 50) found.push(Math.round(now - last));
    last = now;
    if (on) setTimeout(beat, 4);
  };
  setTimeout(beat, 4);
  try {
    return { result: await run(), blocks: found };
  } finally {
    on = false;
  }
}
