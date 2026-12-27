// A picture of a video that the web view does not let this page look at (SRS
// WB-18): on macOS 26 that is any .webm, whatever the server allows. A page
// from where the video comes from may look. So the server has one, and it is
// asked for the picture, in a frame that nobody sees.

import program from "./frameProgram.js?raw";

/** How long that may take, in milliseconds. */
const AT_MOST = 15_000;

export const FRAME_PAGE = `<!doctype html><video muted playsinline preload="auto"></video><script>${program}</script>`;
export const FRAME_POLICY = "default-src 'none'; script-src 'unsafe-inline'; media-src 'self'";

/** What the video at `address` shows at a time. `page`: where `FRAME_PAGE` is. */
export async function frameApart(parent: HTMLElement, page: string, address: string, time: number): Promise<Blob | null> {
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts", "allow-same-origin");
  frame.ariaHidden = "true";
  frame.tabIndex = -1;
  frame.src = page;
  const { port1, port2 } = new MessageChannel();
  try {
    const picture = await new Promise<ArrayBuffer | undefined>((done) => {
      setTimeout(done, AT_MOST);
      port1.onmessage = ({ data }: MessageEvent<ArrayBuffer | undefined>) => done(data);
      frame.onload = () => frame.contentWindow!.postMessage({ address, time }, new URL(page).origin, [port2]);
      parent.append(frame);
    });
    return picture ? new Blob([picture], { type: "image/png" }) : null;
  } finally {
    port1.close();
    frame.remove();
  }
}
