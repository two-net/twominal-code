// Times in a video, as people write them: "0:12.4", "1:02:03.4".

/** In tenths of a second, cut off: what is shown at 12.49 is not yet what is shown at 12.5. */
export function timeText(seconds: number): string {
  // 12.3 * 10 is a little less than 123.
  const tenths = Math.max(0, Math.floor(seconds * 10 + 1e-6));
  const two = (n: number) => String(n).padStart(2, "0");
  const [hours, minutes, rest] = [Math.floor(tenths / 36_000), Math.floor(tenths / 600) % 60, tenths % 600];
  const last = `${two(Math.floor(rest / 10))}.${rest % 10}`;
  return hours ? `${hours}:${two(minutes)}:${last}` : `${minutes}:${last}`;
}

/** The seconds in "83.5", "1:23.5" or "1:02:03"; nothing if it is no time. */
export function parseTime(text: string): number | undefined {
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:[.,]\d+)?)$/.exec(text.trim());
  if (!match) return undefined;
  const [, hours = "0", minutes = "0", seconds] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds!.replace(",", "."));
}
