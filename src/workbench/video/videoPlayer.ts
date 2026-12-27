// Plays one video for one tab (SRS WB-18). The web view does the playing;
// here is what it does not do by itself: going from picture to picture, coming
// back to the same place, and taking the file anew when it was made again.

import { batch, signal } from "@preact/signals";
import { os } from "../../base/os";
import type { Version } from "../../editor-core/resources";
import { errorMessage, isPlatformError, stat } from "../../platform/ipc";
import type { VideoFrame } from "../editor/editors";
import { mainLog } from "../output/output";
import { serveFile, type ServedFile } from "../webviews/servedFile";
import { FRAME_PAGE, FRAME_POLICY, frameApart } from "./frameApart";

/** Whose port the videos are on, as extensions have theirs. */
const OWNER = "twominal.videos";
/** A program that makes a video writes for a while. The file has to stay as it is for so long, in milliseconds. */
const SETTLED = 500;
/** How long the web view may take to tell of a new picture after it has gone to its time, in milliseconds. */
const PICTURE = 100;
/** The same if the computer is busy, or the window is hidden. */
const PICTURE_AT_MOST = 1000;
/** A little less than any picture lasts, in seconds. */
const MOMENT = 0.001;
/** The event of a video when the web view has told which picture it shows. */
const TOLD = "twominal-picture";
/** What a picture lasts if the web view does not tell which one is shown, in seconds. */
const USUAL = 1 / 30;

/** How long to wait on Linux until it is clear that there is no picture at a time, in milliseconds. */
const NOTHING = 250;
/** Shorter than any picture, but not by much, in seconds. */
const SHORT = 0.008;
/**
 * The web view of Linux does not tell when a picture begins, but the time that
 * it was asked to go to. So the pictures themselves are compared there. And
 * where there is none, as at the very end, it keeps the one before on the screen.
 */
const byLooks = () => os() === "linux";

/** How it plays. */
export interface VideoSettings {
  /** 1 is as it was recorded. */
  speed: number;
  /** From 0 to 1. */
  volume: number;
  muted: boolean;
  loop: boolean;
}
/** All that a tab keeps. */
export interface VideoLook extends VideoSettings {
  time: number;
}
export const FIRST_LOOK: VideoLook = { time: 0, speed: 1, volume: 1, muted: false, loop: false };

/** Why there is nothing to see. "format": the file is there, but this web view cannot play it. */
export type VideoProblem = { kind: "format" } | { kind: "other"; text: string };

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const sameVersion = (a: Version, b: Version) => a.mtime === b.mtime && a.size === b.size;
const nextFrame = () => new Promise(requestAnimationFrame);
const once = (video: HTMLVideoElement, ...types: string[]) => new Promise<string>((done) => types.forEach((type) => video.addEventListener(type, () => done(type), { once: true })));

/** What it shows now, as large as it was recorded. */
function drawn(video: HTMLVideoElement, willReadFrequently = false): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [video.videoWidth, video.videoHeight];
  canvas.getContext("2d", { willReadFrequently })?.drawImage(video, 0, 0);
  return canvas;
}
/** All points of what it shows now, to compare them. */
function points(video: HTMLVideoElement): Uint32Array {
  const { width, height } = video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : { width: 1, height: 1 };
  return new Uint32Array(drawn(video, true).getContext("2d")!.getImageData(0, 0, width, height).data.buffer);
}
/** Has it let go of the file, and of what it has loaded. */
function end(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute("src");
  video.load();
  video.remove();
}

export class VideoPlayer {
  /** There is something to play. */
  readonly ready = signal(false);
  readonly isPlaying = signal(false);
  /** In seconds, as is `duration`. */
  readonly time;
  readonly duration = signal(0);
  readonly settings;
  /** There is only sound, or the web view knows the sound but not the pictures. */
  readonly noPicture = signal(false);
  /** The file was deleted. What was shown last stays. */
  readonly gone = signal(false);
  readonly problem = signal<VideoProblem | undefined>(undefined);

  /** Where it is drawn, while it is. */
  private parent: HTMLElement | undefined;
  private video: HTMLVideoElement | undefined;
  /** A newer version that is still loading. */
  private coming: HTMLVideoElement | undefined;
  private served: Promise<ServedFile> | undefined;
  /** The version that was loaded last, or could not be. */
  private tried: Version | undefined;
  /** When the picture that is shown begins, as far as the web view tells. */
  private readonly shown = new WeakMap<HTMLVideoElement, number>();
  /** Those that went to another time, and of which the web view has not told yet which picture is there. */
  private readonly unsure = new WeakSet<HTMLVideoElement>();
  /** Up to when there are pictures, on Linux: the sound may be longer. */
  private readonly last = new WeakMap<HTMLVideoElement, number>();
  /** What the last picture lasted that was gone over. The next one often lasts as long. */
  private length: number | undefined;
  private stepping = false;
  /** On the way to the end, it goes to the last picture first. */
  private passing = false;
  /** Only what was asked for last counts. */
  private goes = 0;
  private loads = 0;
  private looks = 0;
  private disposed = false;

  constructor(
    readonly path: string,
    { time, ...settings }: VideoLook = FIRST_LOOK,
  ) {
    this.time = signal(time);
    this.settings = signal<VideoSettings>(settings);
  }

  get look(): VideoLook {
    return { time: this.time.peek(), ...this.settings.peek() };
  }

  // ---- On the screen ----

  /** Shows the video in `parent`, until the result is called. It then stops, and later goes on from the same place. */
  show(parent: HTMLElement): () => void {
    this.parent = parent;
    void this.load();
    return () => {
      this.parent = undefined;
      this.loads++;
      this.looks++;
      this.tried = undefined;
      const { video, coming } = this;
      this.video = this.coming = undefined;
      for (const one of [video, coming]) if (one) end(one);
      batch(() => {
        this.ready.value = this.isPlaying.value = false;
        this.problem.value = undefined;
      });
    };
  }

  private version(): Promise<Version> {
    return stat(this.path).then(({ mtime, size }) => ({ mtime, size }));
  }
  private address(version: Version): Promise<string> {
    this.served ??= serveFile(OWNER, this.path, { html: FRAME_PAGE, policy: FRAME_POLICY }).then(
      (served) => {
        if (this.disposed) served.dispose();
        return served;
      },
      (error: unknown) => {
        this.served = undefined;
        throw error;
      },
    );
    return this.served.then((served) => served.address(version));
  }

  /** Loads the file behind what is shown, and puts it in that one's place when it is as far. */
  private async load(known?: Version): Promise<void> {
    const turn = ++this.loads;
    const isOld = () => turn !== this.loads;
    if (this.coming) end(this.coming);
    this.coming = undefined;
    try {
      const version = known ?? (await this.version());
      const address = await this.address(version);
      if (isOld()) return;
      this.tried = version;
      const video = document.createElement("video");
      // Else nobody may look at its pictures, not even for an agent.
      video.crossOrigin = "anonymous";
      video.preload = "auto";
      video.playsInline = true;
      video.className = "video-coming";
      this.coming = video;
      // It tells of its first picture as well.
      this.unsure.add(video);
      this.dress(video);
      this.follow(video);
      const loaded = once(video, "loadeddata", "error");
      video.src = address;
      this.parent!.append(video);
      if ((await loaded) === "error") {
        if (isOld()) return;
        this.coming = undefined;
        mainLog.warn(`Cannot play ${this.path}: ${video.error?.message || `error ${video.error?.code}`}`);
        end(video);
        // The one before is better than nothing, and the next change may bring the rest of the file.
        if (!this.video) this.problem.value = { kind: "format" };
        return;
      }
      await this.settled(video);
      const looked = byLooks() && !!video.videoWidth && Number.isFinite(video.duration);
      if (looked) this.last.set(video, await this.findLast(video));
      // Whoever opens it at a time may do so while it is loading.
      for (let time = looked ? NaN : 0; !isOld() && time !== this.time.peek(); ) {
        time = this.time.peek();
        await this.goIn(video, time);
        // Else its first picture would be there for a moment.
        await this.settled(video);
        if (this.video) break;
      }
      if (!isOld()) this.take(video);
    } catch (error) {
      if (!isOld() && !this.video) this.problem.value = { kind: "other", text: errorMessage(error) };
    }
  }

  private take(video: HTMLVideoElement): void {
    const { video: before } = this;
    const goesOn = this.isPlaying.peek();
    this.video = video;
    this.coming = undefined;
    if (before) end(before);
    video.classList.remove("video-coming");
    const on = (type: string, run: () => void) => video.addEventListener(type, () => void (this.video === video && run()));
    // What it looks at to find a picture is not for the user.
    const now = () => void (this.stepping || this.passing || (this.time.value = video.currentTime));
    const long = () => void (this.duration.value = Number.isFinite(video.duration) ? video.duration : 0);
    on("play", () => (this.isPlaying.value = true));
    on("pause", () => (this.isPlaying.value = false));
    on("ended", () => (this.isPlaying.value = false));
    on("timeupdate", now);
    on("seeked", now);
    on("durationchange", long);
    on("error", () => void this.broken(video));
    batch(() => {
      this.ready.value = true;
      this.isPlaying.value = false;
      this.noPicture.value = !video.videoWidth;
      this.gone.value = false;
      this.problem.value = undefined;
      now();
      long();
    });
    if (goesOn) this.play();
  }

  /** Notes which picture is shown, for as long as the video is there. */
  private follow(video: HTMLVideoElement): void {
    (video as Partial<HTMLVideoElement>).requestVideoFrameCallback?.call(video, (_, { mediaTime }) => {
      if (video !== this.video && video !== this.coming) return;
      this.shown.set(video, mediaTime);
      // On the way to another time, it is still about the one before.
      if (!video.seeking) {
        this.unsure.delete(video);
        video.dispatchEvent(new Event(TOLD));
      }
      // The web view tells the time four times a second only.
      if (video === this.video && !this.stepping && Math.abs(video.currentTime - this.time.peek()) >= 0.1) this.time.value = video.currentTime;
      this.follow(video);
    });
  }

  /** It cannot go on, as when the file is another one by now. */
  private async broken(video: HTMLVideoElement): Promise<void> {
    await this.diskChanged();
    if (this.video !== video || this.gone.peek()) return;
    this.video = undefined;
    end(video);
    batch(() => {
      this.ready.value = this.isPlaying.value = false;
      this.problem.value = { kind: "format" };
    });
  }

  /** The file may be another one, or gone. While it is not shown nothing has to be done, as it is loaded anew then. */
  async diskChanged(): Promise<void> {
    if (!this.parent) return;
    const turn = ++this.looks;
    const look = () =>
      this.version().catch((error: unknown) => {
        if (!isPlatformError(error, "ENOENT")) mainLog.warn(`Cannot look at ${this.path}: ${errorMessage(error)}`);
        return undefined;
      });
    for (let now = await look(), later: Version | undefined; turn === this.looks; now = later) {
      if (now && this.tried && sameVersion(now, this.tried)) return void (this.gone.value = false);
      // Some programs take the old file away before they put the new one there.
      await sleep(SETTLED);
      later = await look();
      if (turn !== this.looks) return;
      if (!now && !later) return void (this.gone.value = true);
      if (now && later && sameVersion(now, later)) return this.load(later);
    }
  }

  // ---- Playing ----

  private dress(video: HTMLVideoElement): void {
    const { speed, volume, muted, loop } = this.settings.peek();
    // Loading another file sets the first of the two from the second.
    video.playbackRate = video.defaultPlaybackRate = speed;
    video.volume = volume;
    video.muted = muted;
    video.loop = loop;
  }
  set(change: Partial<VideoSettings>): void {
    this.settings.value = { ...this.settings.peek(), ...change };
    for (const video of [this.video, this.coming]) if (video) this.dress(video);
  }

  play(): void {
    // It also fails if it is stopped at once, which is nothing to tell of.
    this.video?.play().catch((error: unknown) => (error as Error).name === "AbortError" || mainLog.warn(`Cannot play ${this.path}: ${errorMessage(error)}`));
  }
  pause(): void {
    this.video?.pause();
  }
  toggle(): void {
    if (this.isPlaying.peek()) this.pause();
    else this.play();
  }

  private async goIn(video: HTMLVideoElement, time: number): Promise<void> {
    this.unsure.add(video);
    const there = once(video, "seeked", "error", "emptied");
    video.currentTime = Math.max(0, Number.isFinite(video.duration) ? Math.min(time, video.duration) : time);
    await there;
  }
  /** Goes to a time, also if there is nothing to play yet. */
  async goTo(time: number): Promise<void> {
    const { video } = this;
    const longest = video ? this.duration.peek() || Infinity : Infinity;
    this.time.value = Math.max(0, Math.min(longest, time));
    if (!video) return;
    const to = this.time.peek();
    const last = this.last.get(video) ?? Infinity;
    const turn = ++this.goes;
    if (to > last) {
      // Else it would stay at the picture that is shown now.
      this.passing = true;
      await this.goIn(video, last);
      this.passing = false;
      if (turn !== this.goes) return;
    }
    await this.goIn(video, to);
  }
  goBy(seconds: number): void {
    void this.goTo((this.video?.currentTime ?? this.time.peek()) + seconds);
  }

  /** Until the web view tells of a picture. If it stays the same one, it tells of none, and this ends by itself. */
  private told(video: HTMLVideoElement): Promise<unknown> {
    // It is told when the window is drawn, which takes longer on a computer that is busy.
    const never = async () => {
      await sleep(PICTURE);
      for (let i = 0; i < 3; i++) await nextFrame();
    };
    return Promise.race([once(video, TOLD), never(), sleep(PICTURE_AT_MOST)]);
  }

  /** When the picture begins that is shown now. */
  private async which(video: HTMLVideoElement): Promise<number> {
    const known = () => this.shown.get(video) ?? 0;
    const isLate = () => known() > video.currentTime + MOMENT;
    for (let tries = 0; (this.unsure.has(video) || isLate()) && tries < 3; tries++) {
      await this.told(video);
      this.unsure.delete(video);
    }
    return isLate() ? video.currentTime : known();
  }

  /** The same after others may have gone from time to time, without waiting for what is told of each. */
  private async settled(video: HTMLVideoElement): Promise<number> {
    for (let tries = 0; ; tries++) {
      const picture = await this.which(video);
      // As long as the window is drawn, or it is hidden.
      await Promise.race([nextFrame().then(nextFrame), sleep(PICTURE)]);
      if ((this.shown.get(video) ?? 0) === picture || tries > 5) return picture;
    }
  }

  /**
   * Goes to the next picture, or the one before, and stops there. No web view
   * says how long a picture lasts, but which one is shown at a time. Until the
   * right one is there, a still of the one before lies over it.
   */
  async step(by: 1 | -1): Promise<void> {
    const { video } = this;
    // A key that is held comes faster than pictures do.
    if (!video || this.stepping) return;
    video.pause();
    if (!(video as Partial<HTMLVideoElement>).requestVideoFrameCallback) return this.goTo(video.currentTime + by * USUAL);
    this.stepping = true;
    const still = drawn(video);
    this.parent?.append(still);
    try {
      const from = await this.settled(video);
      const to = byLooks() ? await this.other(video, by) : by < 0 ? from - MOMENT : await this.after(video, from);
      if (this.video !== video) return;
      await this.goTo(to);
      await this.which(video);
    } finally {
      still.remove();
      this.stepping = false;
    }
  }

  /** Goes to a time, and says whether there is a picture (on Linux). */
  private async hasPicture(video: HTMLVideoElement, time: number): Promise<boolean> {
    this.shown.delete(video);
    await this.goIn(video, time);
    const has = () => this.shown.has(video);
    for (const until = performance.now() + NOTHING; !has() && performance.now() < until; ) await sleep(5);
    this.unsure.delete(video);
    return has();
  }

  /** A time in the last picture (on Linux). */
  private async findLast(video: HTMLVideoElement): Promise<number> {
    const { duration } = video;
    let nothing = duration;
    for (let way = MOMENT; way < duration; way *= 4) {
      let last = duration - way;
      if (await this.hasPicture(video, last)) {
        while (nothing - last > SHORT) {
          const middle = (last + nothing) / 2;
          if (await this.hasPicture(video, middle)) last = middle;
          else nothing = middle;
        }
        return last;
      }
      nothing = last;
    }
    // It tells nothing, as when the window is hidden.
    return duration - MOMENT;
  }

  /**
   * A time in the next picture, or in the one before, found by how they look
   * (on Linux). One that looks the same is gone over.
   */
  private async other(video: HTMLVideoElement, by: 1 | -1): Promise<number> {
    const before = points(video);
    const last = this.last.get(video) ?? Infinity;
    const from = Math.min(video.currentTime, last);
    // No further than an hour if it is not known how long the file is.
    const end = by > 0 ? Math.min(last, from + 3600) : 0;
    const isOther = async (time: number) => (await this.hasPicture(video, time)) && this.video === video && points(video).some((point, i) => point !== before[i]);
    // Right before and after where it is, if it lasts as long as the last one.
    const guesses = this.length ? [this.length - MOMENT * 2, this.length + MOMENT * 2].filter((way) => way > 0) : [];
    let [same, other] = [from, end];
    for (let way = guesses.shift() ?? 1 / 60; ; way = guesses.shift() ?? way * 2) {
      const time = by > 0 ? Math.min(from + way, end) : Math.max(from - way, end);
      if (await isOther(time)) {
        other = time;
        break;
      }
      if (this.video !== video || time === end) return by > 0 ? this.duration.peek() : 0;
      same = time;
    }
    while (this.video === video && Math.abs(other - same) > MOMENT) {
      const middle = (same + other) / 2;
      if (await isOther(middle)) other = middle;
      else same = middle;
    }
    this.length = Math.abs(other - from);
    return other;
  }

  /**
   * A time in the picture after the one that begins at `from`, or the end if
   * that is the last. They need not last equally long: a recorded screen may
   * stay the same for seconds, and then change with every picture. So this
   * first goes far enough for another one, and then looks whether there are
   * others in between.
   */
  private async after(video: HTMLVideoElement, from: number): Promise<number> {
    const at = async (time: number) => {
      await this.goIn(video, time);
      return this.which(video);
    };
    const end = this.duration.peek();
    let [same, next] = [from, from];
    for (let way = this.length ? this.length * 1.5 : 1 / 60; next <= from; way *= 2) {
      const time = Math.min(from + way, end);
      next = await at(time);
      if (this.video !== video || (next <= from && time >= end)) return end;
      if (next <= from) same = time;
    }
    for (let before = await at(next - MOMENT); this.video === video && before > from; before = await at(next - MOMENT)) {
      next = before;
      const middle = (same + next) / 2;
      const found = await at(middle);
      if (found > from) next = found;
      else same = middle;
    }
    this.length = next - from;
    return next + MOMENT;
  }

  /** The picture that is shown, as large as it was recorded, and its time. */
  async frame(): Promise<VideoFrame | undefined> {
    const { video } = this;
    if (!video?.videoWidth) return undefined;
    // Right after going to a time, it is still the one before.
    if (video.paused) await this.settled(video);
    const time = video.currentTime;
    const picture = await new Promise<Blob | null>((done) => drawn(video).toBlob(done, "image/png")).catch(async (error: unknown) => {
      // The web view of macOS 26 does not see that the server lets others look at a .webm.
      const served = await this.served;
      if ((error as Error).name !== "SecurityError" || !served || !this.parent) throw error;
      return frameApart(this.parent, served.page, video.src, time);
    });
    return picture ? { time, picture } : undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    void this.served?.then((served) => served.dispose()).catch(() => undefined);
  }
}
