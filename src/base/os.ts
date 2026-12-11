// The operating system this window runs on, as reported by the app at start.

export type OS = "macos" | "windows" | "linux";

let current: OS = guess();

function guess(): OS {
  const platform = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/Mac/.test(platform)) return "macos";
  if (/Win/.test(platform)) return "windows";
  return "linux";
}

export function setOS(os: string): void {
  if (os === "macos" || os === "windows" || os === "linux") {
    current = os;
  }
}

export function os(): OS {
  return current;
}

export const isMac = () => current === "macos";
export const isWindows = () => current === "windows";
