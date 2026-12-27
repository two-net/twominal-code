// Videos in the workbench (SRS WB-18): which files open in the player, and its
// commands and keys. What can be played is up to the system's web view.

import { effect, untracked } from "@preact/signals";
import { t } from "../../base/l10n";
import { parseTime, timeText } from "../../base/mediaTime";
import { monaco } from "../../editor-core/monaco";
import { registerCommand } from "../commands";
import { createContextKey } from "../context";
import { editors, registerOwnEditor } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { quickInput } from "../quickinput/quickinput";
import { enterFull, followFull, fullVideo, leaveFull } from "./fullVideo";
import { ACTIVE_EDITOR, startVideoInputs, VideoInput } from "./videoInput";
import type { VideoPlayer } from "./videoPlayer";
import { SPEEDS, speedText } from "./VideoView";

const EXTENSIONS = [".mp4", ".m4v", ".mov", ".webm"];
const ACTIVE = `activeEditor == '${ACTIVE_EDITOR}'`;
/** Above the workbench's own keys. */
const WEIGHT = 210;
/** Seconds that an arrow key goes. */
const JUMP = 5;
const LOUDER = 0.1;

/** The active editor, if it is a video. */
function activeVideo(): VideoInput | undefined {
  const input = editors.activeEntry.value?.input;
  return input instanceof VideoInput ? input : undefined;
}

export function startVideo(): void {
  registerOwnEditor({ name: t("Video Player"), extensions: EXTENSIONS, create: (path) => new VideoInput(monaco.Uri.file(path)) });
  startVideoInputs();
  registerCommands();
  followFocus();
  followFull(activeVideo);
}

function registerCommands(): void {
  const add = (id: string, title: string, run: (player: VideoPlayer, input: VideoInput) => unknown, precondition = ACTIVE) =>
    registerCommand({
      id: `twominal.video.${id}`,
      title,
      category: t("Video"),
      precondition,
      run: () => {
        const input = untracked(activeVideo);
        return input && run(input.player, input);
      },
    });

  add("playPause", t("Play or Pause"), (player) => player.toggle());
  add("back", t("Go Back {0} Seconds", JUMP), (player) => player.goBy(-JUMP));
  add("forward", t("Go Forward {0} Seconds", JUMP), (player) => player.goBy(JUMP));
  add("previousFrame", t("Previous Frame"), (player) => player.step(-1));
  add("nextFrame", t("Next Frame"), (player) => player.step(1));
  add("start", t("Go to Start"), (player) => player.goTo(0));
  add("end", t("Go to End"), (player) => player.goTo(player.duration.peek()));
  add("goToTime", t("Go to Time..."), async (player, input) => {
    const longest = player.duration.peek();
    const wrong = (text: string) => {
      const time = parseTime(text);
      return time !== undefined && time <= longest ? undefined : t("Type a time from 0:00 to {0}, such as 1:23.5.", timeText(longest));
    };
    const text = await quickInput.input({ title: t("Go to Time"), value: timeText(player.time.peek()), prompt: t("The video takes {0}.", timeText(longest)), validate: wrong });
    if (text === undefined) return;
    void player.goTo(parseTime(text)!);
    input.focus();
  });

  const speed = (step: 1 | -1) => (player: VideoPlayer) => {
    const now = player.settings.peek().speed;
    const next = step > 0 ? SPEEDS.find((one) => one > now) : SPEEDS.findLast((one) => one < now);
    if (next !== undefined) player.set({ speed: next });
  };
  add("slower", t("Slower"), speed(-1));
  add("faster", t("Faster"), speed(1));
  add("setSpeed", t("Set Speed..."), async (player, input) => {
    const items = SPEEDS.map((one) => ({ label: speedText(one), speed: one }));
    const picked = await quickInput.pick(items, { placeholder: t("How fast the video plays"), keepOrder: true, activeItem: items.find((item) => item.speed === player.settings.peek().speed) });
    if (picked) player.set({ speed: picked.speed });
    input.focus();
  });

  const louder = (by: number) => (player: VideoPlayer) => {
    const { volume, muted } = player.settings.peek();
    // From where one hears it now, which is nothing if it is muted.
    player.set({ volume: Math.round(Math.max(0, Math.min(1, (muted ? 0 : volume) + by)) * 100) / 100, muted: false });
  };
  add("volumeUp", t("Volume Up"), louder(LOUDER));
  add("volumeDown", t("Volume Down"), louder(-LOUDER));
  add("toggleMute", t("Mute or Unmute"), (player) => player.set({ muted: !player.settings.peek().muted }));
  add("toggleLoop", t("Toggle Loop"), (player) => player.set({ loop: !player.settings.peek().loop }));
  add("fullScreen", t("Toggle Full Screen of the Video"), (_, input) => (fullVideo.peek() === input ? leaveFull() : enterFull(input)));
  add("exitFullScreen", t("Exit Full Screen of the Video"), () => leaveFull(), `${ACTIVE} && videoFullScreen`);
  add("openAsText", t("Open Video as Text"), (_, input) => input.openAsText());

  const keys: [command: string, key: string][] = [
    ["playPause", "space"],
    ["playPause", "enter"],
    ["back", "left"],
    ["forward", "right"],
    ["previousFrame", ","],
    ["nextFrame", "."],
    ["start", "home"],
    ["end", "end"],
    ["slower", "shift+,"],
    ["faster", "shift+."],
    ["volumeUp", "up"],
    ["volumeDown", "down"],
    ["toggleMute", "m"],
    ["fullScreen", "f"],
    ["goToTime", "ctrl+g"],
  ];
  registerDefaultKeybindings([
    ...keys.map(([command, key]) => ({ command: `twominal.video.${command}`, key, when: "videoFocus", weight: WEIGHT })),
    // In a box, such as the palette's, it closes that.
    { command: "twominal.video.exitFullScreen", key: "escape", when: `${ACTIVE} && videoFullScreen && !inputFocus`, weight: WEIGHT },
  ]);
}

/** The context keys about the video that is active. */
function followFocus(): void {
  const focus = createContextKey("videoFocus", false);
  const full = createContextKey("videoFullScreen", false);
  // Not on a button, which has its own use for the space bar.
  const update = () => focus.set(!!document.activeElement?.closest(".video-area, .video-place"));
  window.addEventListener("focusin", update, true);
  // The next element is not active yet.
  window.addEventListener("focusout", () => queueMicrotask(update), true);
  effect(() => {
    full.set(!!fullVideo.value);
    activeVideo();
    update();
  });
}
