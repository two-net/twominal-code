// Says when a key is to be pressed. It runs beside the page, so that its time
// does not depend on what the page does: a key that comes while the page is
// busy counts from when it came, as the user's would.

/** The gaps between keys, in milliseconds. */
self.onmessage = ({ data }: MessageEvent<number[]>) => {
  const gaps = [...data];
  const next = () => {
    const gap = gaps.shift();
    if (gap === undefined) return self.postMessage(undefined);
    setTimeout(() => {
      self.postMessage(Date.now());
      next();
    }, gap);
  };
  next();
};
