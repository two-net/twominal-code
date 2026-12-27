// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The disk: how long a video is, in seconds, and what a picture in it lasts. One without a length cannot be played. */
interface File {
  mtime: number;
  seconds?: number;
  picture?: number;
  /** When each picture begins, if they do not last equally long. */
  pictures?: number[];
  sound?: boolean;
}
/** How long the web view takes to tell of a picture, in milliseconds. */
let late = 0;
const disk = new Map<string, File>();
/** What the server gives out: a file by its token. */
const served = new Map<string, string>();
vi.mock("../../platform/ipc", async (original) => ({
  ...(await original<object>()),
  stat: async (path: string) => {
    const file = disk.get(path);
    if (!file) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return { kind: "file", size: 100, mtime: file.mtime, readonly: false, symlink: false };
  },
  webviewPort: async () => 5000,
  webviewSet: async (token: string, page: { roots: string[] }) => void served.set(token, page.roots[0]!),
  webviewRemove: async (token: string) => void served.delete(token),
}));
vi.mock("../output/output", () => ({ mainLog: { info: () => undefined, warn: () => undefined, error: () => undefined } }));

const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings({ get: () => undefined as never, onDidChange: () => ({ dispose() {} }) });
const { monaco } = await import("../../editor-core/monaco");
const { textFiles } = await import("../../editor-core/textFiles");
const { editors, registerOwnEditor } = await import("../editor/editors");
const { VideoPlayer, FIRST_LOOK } = await import("./videoPlayer");
const { startVideoInputs, VideoInput } = await import("./videoInput");
startVideoInputs();
registerOwnEditor({ name: "Video Player", extensions: [".mp4", ".mov"], create: (path) => new VideoInput(monaco.Uri.file(path)) });

/** What a web view does with a video, as far as the player can see it. */
interface Web {
  file?: File;
  time: number;
  paused: boolean;
  shown: number;
  callbacks: ((now: number, data: { mediaTime: number }) => void)[];
}
const webs = new WeakMap<HTMLVideoElement, Web>();
const webOf = (video: HTMLVideoElement): Web => {
  if (!webs.has(video)) webs.set(video, { time: 0, paused: true, shown: -1, callbacks: [] });
  return webs.get(video)!;
};
const fire = (video: HTMLVideoElement, type: string) => void video.dispatchEvent(new Event(type));
/** Shows the picture for a time. Only another one is told of, as in WebKit, and maybe only when it has gone elsewhere again. */
function draw(video: HTMLVideoElement): void {
  const web = webOf(video);
  const { picture = 0.1, seconds = 0, pictures } = web.file ?? {};
  const shown = pictures ? pictures.findLast((begins) => begins <= web.time + 1e-9)! : Math.floor(Math.min(web.time, seconds - picture) / picture + 1e-6) * picture;
  if (Math.abs(shown - web.shown) < 1e-6) return;
  web.shown = shown;
  const tell = () => {
    for (const run of web.callbacks.splice(0)) run(0, { mediaTime: shown });
  };
  if (late) setTimeout(tell, late);
  else tell();
}
/** It plays until this time. */
function playTo(video: HTMLVideoElement, time: number): void {
  webOf(video).time = time;
  draw(video);
  fire(video, "timeupdate");
}

beforeEach(() => {
  const properties: Record<string, PropertyDescriptor & ThisType<HTMLVideoElement>> = {
    src: {
      get() {
        return this.getAttribute("src") ?? "";
      },
      set(address: string) {
        this.setAttribute("src", address);
        const [, token] = /^http:\/\/127\.0\.0\.1:5000\/([0-9a-f]+)\/file\//.exec(address)!;
        setTimeout(() => {
          const file = disk.get(served.get(token!)!);
          webOf(this).file = file && { ...file };
          if (!file?.seconds) return fire(this, "error");
          draw(this);
          fire(this, "loadeddata");
        });
      },
    },
    currentTime: {
      get() {
        return webOf(this).time;
      },
      set(time: number) {
        webOf(this).time = time;
        setTimeout(() => {
          fire(this, "seeked");
          draw(this);
        });
      },
    },
    paused: { get() { return webOf(this).paused; } },
    duration: { get() { return webOf(this).file?.seconds ?? NaN; } },
    videoWidth: { get() { return webOf(this).file?.sound ? 0 : 160; } },
    videoHeight: { get() { return webOf(this).file?.sound ? 0 : 90; } },
    error: { get: () => ({ code: 4, message: "" }) },
    play: { value(this: HTMLVideoElement) { webOf(this).paused = false; fire(this, "play"); return Promise.resolve(); } },
    pause: { value(this: HTMLVideoElement) { if (!webOf(this).paused) { webOf(this).paused = true; fire(this, "pause"); } } },
    load: { value(this: HTMLVideoElement) { fire(this, "emptied"); } },
    requestVideoFrameCallback: { value(this: HTMLVideoElement, run: Web["callbacks"][number]) { return webOf(this).callbacks.push(run); } },
  };
  for (const [name, property] of Object.entries(properties)) Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, ...property });
  vi.useFakeTimers();
  late = 0;
  disk.set("/work/a b.mp4", { mtime: 1, seconds: 6 });
});
afterEach(async () => {
  vi.useRealTimers();
  for (const group of editors.groups.peek()) await editors.close(group, group.editors.peek(), async () => true);
  disk.clear();
  served.clear();
  document.body.replaceChildren();
});

const settled = (ms = 50) => vi.advanceTimersByTimeAsync(ms);
const parentOf = () => document.body.appendChild(document.createElement("div"));
const videoIn = (parent: Element) => parent.querySelector("video")!;
async function show(player = new VideoPlayer("/work/a b.mp4")) {
  const parent = parentOf();
  const hide = player.show(parent);
  await settled();
  return { player, parent, hide, video: () => videoIn(parent) };
}
/** Runs it to its end. */
async function done(work: Promise<unknown>): Promise<void> {
  await settled(10_000);
  await work;
}

describe("a video that is played (WB-18)", () => {
  it("comes from the server for pages, under a token of its own, until its tab is closed", async () => {
    const { player, video } = await show();
    expect(video().src).toMatch(/^http:\/\/127\.0\.0\.1:5000\/[0-9a-f]{32}\/file\/work\/a%20b\.mp4\?1-100$/);
    expect([...served.values()]).toEqual(["/work/a b.mp4"]);
    // Else its pictures could not be given to an agent.
    expect(video().crossOrigin).toBe("anonymous");
    expect([player.ready.value, player.isPlaying.value, player.duration.value]).toEqual([true, false, 6]);
    player.dispose();
    await settled();
    expect(served.size).toBe(0);
  });

  it("stops when another tab is shown, and goes on from there as it was", async () => {
    const { player, parent, hide, video } = await show();
    player.set({ speed: 1.5, volume: 0.4, loop: true });
    player.play();
    playTo(video(), 2.5);
    expect([player.isPlaying.value, player.time.value]).toEqual([true, 2.5]);
    hide();
    expect([parent.children.length, player.isPlaying.value, player.ready.value]).toEqual([0, false, false]);
    const again = videoIn((await show(player)).parent);
    expect([again.currentTime, again.playbackRate, again.volume, again.loop, webOf(again).paused]).toEqual([2.5, 1.5, 0.4, true, true]);
  });

  it("opens at a time that somebody asked for while it was loading", async () => {
    const player = new VideoPlayer("/work/a b.mp4");
    const parent = parentOf();
    player.show(parent);
    void player.goTo(4);
    await settled(200);
    expect(videoIn(parent).currentTime).toBe(4);
    // Not after its end.
    void player.goTo(99);
    expect(player.time.value).toBe(6);
  });

  it.each([0.1, 1 / 24, 1 / 30, 1 / 60])("goes from picture to picture, however long one lasts: %d s", async (picture) => {
    disk.set("/work/a b.mp4", { mtime: 1, seconds: 6, picture });
    const { player, video } = await show();
    const shown = () => Math.round(webOf(video()).shown / picture);
    for (const wanted of [1, 2, 3, 4]) {
      await done(player.step(1));
      expect(shown()).toBe(wanted);
    }
    for (const wanted of [3, 2, 1, 0, 0]) {
      await done(player.step(-1));
      expect(shown()).toBe(wanted);
    }
    // From the middle of a picture, and at the end.
    await done(player.goTo(3 + picture / 2));
    await done(player.step(-1));
    expect(shown()).toBe(Math.round(3 / picture) - 1);
    await done(player.goTo(6));
    const last = shown();
    await done(player.step(1));
    expect([shown(), player.time.value]).toEqual([last, 6]);
  });

  it("goes on from the picture that is shown, also if the web view tells late which one that is", async () => {
    late = 80;
    const { player, video } = await show();
    // Its first picture is still to be told of.
    expect(player.ready.value).toBe(false);
    await settled(200);
    expect(player.ready.value).toBe(true);
    const shown = () => Math.round(webOf(video()).shown * 10);
    for (const [time, by, wanted] of [[1.95, 1, 20], [0.55, 1, 6], [3.25, -1, 31], [5.05, 1, 51]] as const) {
      const there = player.goTo(time);
      await settled(1);
      await there;
      await done(player.step(by));
      expect(shown()).toBe(wanted);
    }
    // As when the bar is dragged: what is told is about the times before.
    for (const time of [5.5, 0.35, 4.15, 2.45]) {
      void player.goTo(time);
      await settled(20);
    }
    await done(player.step(1));
    expect(shown()).toBe(25);
  });

  it("leaves none out if they do not last equally long, as in what was recorded of a screen", async () => {
    // Nothing happens for two seconds, twice, and in between everything does.
    const pictures = [0, 2, 2.016, 2.033, 2.05, 2.066, 4.1, 4.116, 4.15, 5];
    disk.set("/work/a b.mp4", { mtime: 1, seconds: 6, pictures });
    const { player, video } = await show();
    for (const wanted of pictures.slice(1)) {
      await done(player.step(1));
      expect(webOf(video()).shown).toBe(wanted);
    }
    for (const wanted of pictures.toReversed().slice(1)) {
      await done(player.step(-1));
      expect(webOf(video()).shown).toBe(wanted);
    }
  });

  it("stops for a step, and takes no second one before the first is done", async () => {
    const { player, video } = await show();
    player.play();
    playTo(video(), 1.05);
    await done(Promise.all([player.step(1), player.step(1), player.step(1)]));
    expect([player.isPlaying.value, Math.round(webOf(video()).shown * 10)]).toEqual([false, 11]);
  });
});

describe("a picture of a video (WB-18)", () => {
  const drawn: (number | undefined)[] = [];
  beforeEach(() => {
    drawn.length = 0;
    const context = { drawImage: (video: HTMLVideoElement) => void drawn.push(webOf(video).shown) };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => void setTimeout(() => done(new Blob(["picture"])), 100));
  });
  afterEach(() => vi.restoreAllMocks());

  it("comes with its own time, also while it plays", async () => {
    const { player, video } = await show();
    const paused = player.goTo(2.45).then(() => player.frame());
    await settled(500);
    expect([(await paused)!.time, drawn]).toEqual([2.45, [2.4000000000000004]]);
    player.play();
    playTo(video(), 3.05);
    const playing = player.frame();
    // It goes on while the picture is made.
    await settled(10);
    playTo(video(), 4.05);
    await settled(500);
    expect((await playing)!.time).toBe(3.05);
  });
});

describe("a file that changes while it is shown (WB-18)", () => {
  it("is taken anew once it is whole, at the same time", async () => {
    const { player, parent, video } = await show();
    player.play();
    playTo(video(), 2.5);
    const before = video();
    disk.set("/work/a b.mp4", { mtime: 2, seconds: 8 });
    void player.diskChanged();
    await settled(300);
    // It is still written.
    disk.set("/work/a b.mp4", { mtime: 3, seconds: 8 });
    void player.diskChanged();
    await settled(400);
    expect(video()).toBe(before);
    await settled(700);
    expect(parent.querySelectorAll("video")).toHaveLength(1);
    expect(video()).not.toBe(before);
    expect([player.duration.value, player.time.value, player.isPlaying.value, video().src.endsWith("?3-100")]).toEqual([8, 2.5, true, true]);
  });

  it("stays as it was if the new one cannot be played, until there is another", async () => {
    const { player, video } = await show();
    await done(player.goTo(2));
    const before = video();
    disk.set("/work/a b.mp4", { mtime: 2 });
    void player.diskChanged();
    await settled(2000);
    expect([video() === before, player.problem.value, player.ready.value]).toEqual([true, undefined, true]);
    disk.set("/work/a b.mp4", { mtime: 3, seconds: 1 });
    void player.diskChanged();
    await settled(2000);
    // It is shorter now.
    expect([player.duration.value, player.time.value]).toEqual([1, 1]);
  });

  it("is not loaded again if nothing has changed, or while nobody sees it", async () => {
    const { player, hide, video } = await show();
    const before = video();
    void player.diskChanged();
    await settled(2000);
    expect(video()).toBe(before);
    hide();
    disk.set("/work/a b.mp4", { mtime: 2, seconds: 8 });
    void player.diskChanged();
    await settled(2000);
    expect(player.ready.value).toBe(false);
    await show(player);
    expect(player.duration.value).toBe(8);
  });

  it("says that it is gone and keeps the picture, but not for one that is only replaced", async () => {
    const { player, video } = await show();
    const before = video();
    disk.delete("/work/a b.mp4");
    void player.diskChanged();
    await settled(300);
    expect(player.gone.value).toBe(false);
    await settled(700);
    expect([player.gone.value, video() === before]).toEqual([true, true]);
    disk.set("/work/a b.mp4", { mtime: 5, seconds: 3 });
    void player.diskChanged();
    await settled(1000);
    expect([player.gone.value, player.duration.value]).toEqual([false, 3]);
  });
});

describe("what cannot be played (WB-18)", () => {
  it("is said, until there is a file that can be", async () => {
    disk.set("/work/a b.mp4", { mtime: 1 });
    const { player, parent } = await show();
    expect([player.problem.value, player.ready.value, parent.children.length]).toEqual([{ kind: "format" }, false, 0]);
    disk.set("/work/a b.mp4", { mtime: 2, seconds: 2 });
    void player.diskChanged();
    await settled(1000);
    expect([player.problem.value, player.ready.value]).toEqual([undefined, true]);
  });

  it("is said if it breaks in the middle", async () => {
    const { player, video } = await show();
    fire(video(), "error");
    await settled(1000);
    expect([player.problem.value, player.ready.value]).toEqual([{ kind: "format" }, false]);
  });

  it("is said of the pictures, if there is only sound", async () => {
    disk.set("/work/a b.mp4", { mtime: 1, seconds: 6, sound: true });
    const { player } = await show();
    expect([player.noPicture.value, player.ready.value, await player.frame()]).toEqual([true, true, undefined]);
  });
});

describe("the tab of a video (WB-18)", () => {
  const tabs = () => editors.groups.peek().flatMap((group) => group.editors.peek().map(({ input }) => input));
  type Input = InstanceType<typeof VideoInput>;

  it("opens for its files, and reads none of them", async () => {
    disk.set("/work/b.MOV", { mtime: 1, seconds: 1 });
    for (const path of ["/work/a b.mp4", "/work/b.MOV"]) expect((await editors.openFile(path, { preview: false })).input).toBeInstanceOf(VideoInput);
    expect(tabs().map((input) => (input as Input).title)).toEqual(["a b.mp4", "b.MOV"]);
  });

  it("is back after the next start, if its file is still there", async () => {
    const input = (await editors.openFile("/work/a b.mp4", { preview: false })).input as Input;
    input.showTime(3.25);
    input.player.set({ speed: 2, muted: true });
    const state = JSON.parse(JSON.stringify(editors.serialize()));
    await editors.restore(state, new Map());
    const [again] = tabs() as Input[];
    expect(again).not.toBe(input);
    expect(again!.player.look).toEqual({ ...FIRST_LOOK, time: 3.25, speed: 2, muted: true });
    disk.clear();
    await editors.restore(state, new Map());
    expect(tabs()).toEqual([]);
  });

  it("goes along when its file is renamed, and a copy goes its own way", async () => {
    const input = (await editors.openFile("/work/a b.mp4", { preview: false })).input as Input;
    input.showTime(2);
    await editors.follow((one) => (one === input ? monaco.Uri.file("/work/c.mp4") : undefined), false);
    const [moved] = tabs() as Input[];
    expect([moved!.player.path, moved!.player.look.time]).toEqual(["/work/c.mp4", 2]);
    const copy = moved!.copy();
    copy.showTime(5);
    expect(moved!.player.look.time).toBe(2);
    copy.dispose();
  });

  it("hears of changes on the disk, also of the folder it is in", async () => {
    const input = (await editors.openFile("/work/a b.mp4", { preview: false })).input as Input;
    const looks = vi.spyOn(input.player, "diskChanged");
    textFiles.diskChanged([{ kind: "changed", path: "/work/other.mp4" }]);
    expect(looks).not.toHaveBeenCalled();
    textFiles.diskChanged([{ kind: "changed", path: "/work/a b.mp4" }]);
    textFiles.diskChanged([{ kind: "deleted", path: "/work" }]);
    window.dispatchEvent(new Event("focus"));
    expect(looks).toHaveBeenCalledTimes(3);
  });
});
