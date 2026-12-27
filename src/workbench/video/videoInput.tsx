// A video as a tab (SRS WB-18). Nothing in it can be edited, so there is
// nothing to save but how somebody watches it, which comes back with the window.

import type { ComponentChildren } from "preact";
import { basename, isEqualOrParent } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { editors, registerEditorType, type CustomInput, type VideoFrame } from "../editor/editors";
import { VideoPlayer, type VideoLook } from "./videoPlayer";
import { VideoView } from "./VideoView";

/** The `activeEditor` context key. */
export const ACTIVE_EDITOR = "twominal.editor.video";
/** An editor of this kind brings a video back. */
const VIDEO_EDITOR = "videoEditor";

interface SavedVideo {
  resource: string;
  look?: VideoLook;
}

/** Those that are open in this window. */
const open = new Set<VideoInput>();

export class VideoInput implements CustomInput {
  readonly kind = "custom";
  readonly id: string;
  readonly type = ACTIVE_EDITOR;
  readonly player: VideoPlayer;
  /** Where the tab is drawn. */
  element: HTMLElement | null = null;

  constructor(
    readonly resource: monaco.Uri,
    look?: VideoLook,
  ) {
    this.id = `video:${resource.toString()}`;
    this.player = new VideoPlayer(resource.fsPath, look);
    open.add(this);
  }

  get title(): string {
    return basename(this.resource.path);
  }
  get icon() {
    return { path: this.resource.path };
  }
  render(): ComponentChildren {
    return <VideoView input={this} />;
  }
  /** Gives the keyboard to the picture, where the player's keys are. */
  focus(): void {
    const target = () => this.element?.querySelector<HTMLElement>("[data-autofocus]");
    if (target()) target()!.focus();
    // It is not drawn yet.
    else requestAnimationFrame(() => target()?.focus());
  }

  frame(): Promise<VideoFrame | undefined> {
    return this.player.frame();
  }
  showTime(seconds: number): void {
    this.player.pause();
    void this.player.goTo(seconds);
  }

  /** Its file as a text, in its place. */
  async openAsText(): Promise<void> {
    for (const group of editors.groups.peek()) {
      const entry = group.editors.peek().find(({ input }) => input === this);
      if (entry) editors.replace(group, entry, await editors.inputFor(this.resource.fsPath, { forceText: true }));
    }
  }

  copy(): VideoInput {
    return new VideoInput(this.resource, this.player.look);
  }
  moved(to: monaco.Uri): VideoInput {
    return new VideoInput(to, this.player.look);
  }
  save(): { type: string; data: SavedVideo } {
    return { type: VIDEO_EDITOR, data: { resource: this.resource.toString(), look: this.player.look } };
  }
  dispose(): void {
    open.delete(this);
    this.player.dispose();
  }
}

/** Brings tabs back from what `save` gave, and has them follow their files. */
export function startVideoInputs(): void {
  registerEditorType(VIDEO_EDITOR, async (saved) => {
    const { resource, look } = saved as SavedVideo;
    const uri = monaco.Uri.parse(resource);
    await editors.check(uri.fsPath);
    return new VideoInput(uri, look);
  });
  textFiles.onDidChangeDisk((changes) => {
    for (const { player } of open) if (changes.some(({ path }) => isEqualOrParent(player.path, path))) void player.diskChanged();
  });
  // Files outside the project are not watched: they are looked at when the user comes back to the window.
  window.addEventListener("focus", () => {
    for (const { player } of open) void player.diskChanged();
  });
}
