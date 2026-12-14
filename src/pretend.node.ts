// Before each test of a window that is only simulated (`*.test.ts`): what it
// runs on is simulated too, or it would do something else on each computer.
// Monaco takes it for a Mac. A test for another system calls `pretend` before
// it loads anything of the window. What the app itself goes by is `setOS`.
//
// Tests that start real programs (`*.node.test.ts`) run on what is there.

export type Platform = "darwin" | "linux" | "win32";

/** Has Monaco take this for another system. Only what is loaded after it hears of it. */
export function pretend(platform: Platform): void {
  Object.assign(globalThis, { vscode: { process: { platform, arch: "arm64", env: {}, versions: {}, cwd: () => "/" } } });
}

pretend("darwin");
