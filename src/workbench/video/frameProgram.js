// The page that takes a picture of a video (frameApart.ts). It gets an
// address, a time and a port, and answers there with a PNG, or with nothing.

const video = document.querySelector("video");

/** Which picture is there is told a moment after it has loaded, or has gone to a time. */
const told = () => new Promise((done) => video.requestVideoFrameCallback(done));
/** If it is the same one, nothing is told. */
const soon = (what) => Promise.race([what, new Promise((done) => setTimeout(done, 1000))]);

onmessage = ({ data: { address, time }, ports: [port] }) => {
  const first = told();
  video.onerror = () => port.postMessage(undefined);
  video.onloadeddata = async () => {
    await soon(first);
    if (time) {
      const next = told();
      const there = new Promise((done) => (video.onseeked = done));
      video.currentTime = time;
      await there;
      await soon(next);
    }
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [video.videoWidth, video.videoHeight];
    canvas.getContext("2d").drawImage(video, 0, 0);
    canvas.toBlob(async (picture) => port.postMessage(await picture?.arrayBuffer()), "image/png");
  };
  video.src = address;
};
