// What a video's tab shows (SRS WB-18): the picture, what there is to know
// about the file, and the controls. Each of them is a command, so that it has
// a key, and is in the palette.

import { useLayoutEffect, useRef } from "preact/hooks";
import { number, t } from "../../base/l10n";
import { timeText } from "../../base/mediaTime";
import { executeCommand } from "../commands";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { cannotPlay, revealTitle } from "../ui/systemWords";
import { scrollSideways } from "../ui/tabStrip";
import "./video.css";
import { fullVideo } from "./fullVideo";
import type { VideoInput } from "./videoInput";
import type { VideoPlayer, VideoProblem } from "./videoPlayer";

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
/** "1.5×" */
export const speedText = (speed: number): string => t("{0}×", number(speed));

export function VideoView({ input }: { input: VideoInput }) {
  const { player } = input;
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => player.show(area.current!), [player]);
  const problem = player.problem.value;
  const full = fullVideo.value === input;
  const playing = player.isPlaying.value;
  return (
    <div class={`video-view${full ? " full" : ""}`} ref={(element) => void (input.element = element)} onKeyDown={full ? stayInside : undefined}>
      {problem && <Problem input={input} problem={problem} />}
      {!problem && player.gone.value && <Note text={t("The file was deleted.")} />}
      {!problem && player.noPicture.value && <Note text={t("Only the sound can be played: the file has no pictures, or they are in a format that this system does not know.")} />}
      <div
        ref={area}
        class="video-area"
        role="button"
        tabIndex={0}
        hidden={!!problem}
        data-autofocus={problem ? undefined : ""}
        aria-label={playing ? t("Pause {0}", input.title) : t("Play {0}", input.title)}
        onClick={() => void executeCommand("twominal.video.playPause")}
        onDblClick={() => void executeCommand("twominal.video.fullScreen")}
        onContextMenu={(e) => {
          e.preventDefault();
          void showContextMenu(menu(player, full));
        }}
      />
      {!problem && <Toolbar input={input} full={full} />}
    </div>
  );
}

/** Over the whole screen, Tab does not lead to what lies behind. */
function stayInside(e: KeyboardEvent & { currentTarget: HTMLElement }): void {
  if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[tabindex='0'], button:enabled, input:enabled")].filter((element) => !element.hidden);
  const [first, last] = [all[0], all.at(-1)];
  if (document.activeElement !== (e.shiftKey ? first : last)) return;
  e.preventDefault();
  (e.shiftKey ? last : first)?.focus();
}

function menu(player: VideoPlayer, full: boolean): ContextMenuItem[] {
  const enabled = player.ready.peek();
  return [
    { label: player.isPlaying.peek() ? t("Pause") : t("Play"), command: "twominal.video.playPause", enabled },
    { label: t("Go to Time..."), command: "twominal.video.goToTime", enabled },
    { label: t("Speed"), items: speeds(player), enabled },
    { label: t("Loop"), command: "twominal.video.toggleLoop", checked: player.settings.peek().loop },
    "-",
    { label: t("Add Frame to Thread"), command: "twominal.agents.addFrame", enabled: enabled && !player.noPicture.peek() },
    { label: t("Add File to Thread"), command: "twominal.agents.addFile", args: [player.path] },
    "-",
    { label: full ? t("Exit Full Screen") : t("Full Screen"), command: "twominal.video.fullScreen" },
  ];
}
const speeds = (player: VideoPlayer): ContextMenuItem[] => SPEEDS.map((speed) => ({ label: speedText(speed), checked: speed === player.settings.peek().speed, choice: () => player.set({ speed }) }));

const Note = ({ text }: { text: string }) => (
  <div class="video-note" role="status">
    <Codicon name="info" />
    <span>{text}</span>
  </div>
);

function Problem({ input, problem }: { input: VideoInput; problem: VideoProblem }) {
  return (
    <div class="video-message" role="alert">
      <p>{problem.kind === "format" ? cannotPlay(input.title) : t("The video cannot be shown: {0}", problem.text)}</p>
      <div class="video-message-actions">
        <button type="button" class="button" data-autofocus onClick={() => void executeCommand("revealFileInOS", input.player.path)}>{revealTitle()}</button>
        <button type="button" class="button secondary" onClick={() => void executeCommand("twominal.video.openAsText")}>{t("Open as Text")}</button>
      </div>
    </div>
  );
}

function Toolbar({ input, full }: { input: VideoInput; full: boolean }) {
  const { player } = input;
  const { speed, volume, muted, loop } = player.settings.value;
  const [time, duration] = [player.time.value, player.duration.value];
  const ready = player.ready.value;
  const playing = player.isPlaying.value;
  const button = (icon: string, title: string, command: string, { off = false, on }: { off?: boolean; on?: boolean } = {}) => (
    <button type="button" class={`action-button${on ? " checked" : ""}`} title={title} aria-label={title} aria-pressed={on} disabled={!ready || off} onClick={() => void executeCommand(command)}>
      <Codicon name={icon} />
    </button>
  );
  return (
    <div class="video-toolbar" role="toolbar" aria-label={t("Video")} onWheel={scrollSideways}>
      {button(playing ? "debug-pause" : "play", playing ? t("Pause") : t("Play"), "twominal.video.playPause")}
      {button("chevron-left", t("Previous Frame"), "twominal.video.previousFrame", { off: player.noPicture.value })}
      {button("chevron-right", t("Next Frame"), "twominal.video.nextFrame", { off: player.noPicture.value })}
      <input
        type="range"
        class="video-place"
        min={0}
        max={duration || 1}
        step="any"
        value={time}
        disabled={!ready}
        aria-label={t("Time")}
        aria-valuetext={t("{0} of {1}", timeText(time), timeText(duration))}
        onInput={(e) => void player.goTo(Number(e.currentTarget.value))}
      />
      <span class="video-time">{t("{0} / {1}", timeText(time), timeText(duration))}</span>
      <span class="video-toolbar-line" />
      <button type="button" class="action-button labelled" title={t("Speed")} aria-label={t("Speed: {0}", speedText(speed))} aria-haspopup="menu" disabled={!ready} onClick={() => void showContextMenu(speeds(player))}>
        {speedText(speed)}
      </button>
      {button(muted || !volume ? "mute" : "unmute", muted ? t("Unmute") : t("Mute"), "twominal.video.toggleMute", { on: muted })}
      <input
        type="range"
        class="video-volume"
        min={0}
        max={1}
        step={0.05}
        value={muted ? 0 : volume}
        disabled={!ready}
        aria-label={t("Volume")}
        aria-valuetext={t("{0}%", Math.round((muted ? 0 : volume) * 100))}
        onInput={(e) => player.set({ volume: Number(e.currentTarget.value), muted: false })}
      />
      {button("sync", t("Loop"), "twominal.video.toggleLoop", { on: loop })}
      <span class="video-toolbar-line" />
      {button("device-camera", t("Add Frame to Thread"), "twominal.agents.addFrame", { off: player.noPicture.value })}
      {button(full ? "screen-normal" : "screen-full", full ? t("Exit Full Screen") : t("Full Screen"), "twominal.video.fullScreen")}
    </div>
  );
}
