// The app that `npm run perf` and `npm run crash` run: built as it is
// released, but under another name and with folders of its own, so it touches
// neither your settings nor the app you use. In this build the page can do by
// itself what a user does (src/perf/).

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, "../..");
export const cache = join(root, "node_modules/.cache/twominal/perf");
const config = JSON.parse(readFileSync(join(here, "tauri.json"), "utf8"));
const app = join(root, `src-tauri/target/release/bundle/macos/${config.productName}.app`);
export const binary = join(app, "Contents/MacOS/twominal-code");
/** Where that app keeps its files. Nothing but these runs use them. */
const library = (folder) => join(homedir(), "Library", folder, config.identifier);
export const data = library("Application Support");
export const logs = library("Logs");

if (process.platform !== "darwin") throw new Error("This runs on macOS only so far (https://github.com/two-net/twominal-code/issues/18).");

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Builds it, unless `last`: then the one that was built last has to do. */
export function build(last) {
  mkdirSync(cache, { recursive: true });
  if (!last) {
    console.log("Building the app...");
    const built = spawnSync("npx", ["tauri", "build", "--bundles", "app", "--config", join(here, "tauri.json")], { cwd: root, stdio: "inherit", env: { ...process.env, VITE_PERF: "1" } });
    if (built.status !== 0) process.exit(1);
  }
  if (!existsSync(binary)) throw new Error(`There is no app in ${app}. Run this without --no-build.`);
}

/** Processes that run now: number, parent, processor time in seconds, and program. */
export function processes() {
  const seconds = (time) => time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return execFileSync("ps", ["-axo", "pid=,ppid=,time=,comm="], { encoding: "utf8", maxBuffer: 2 ** 26 })
    .split("\n")
    .flatMap((line) => {
      const [, pid, parent, time, program] = /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(line) ?? [];
      return pid ? [{ pid: Number(pid), parent: Number(parent), time: seconds(time), program }] : [];
    });
}
export const ours = () => processes().filter(({ program }) => program === binary);
/** The parts of the system's web views, of any app. */
export const isWebKit = ({ program }) => /\/com\.apple\.WebKit\.[A-Za-z.]+$/.test(program);

export function kill(pid, signal = "SIGKILL") {
  try {
    process.kill(pid, signal);
  } catch {
    // It has just ended.
  }
}

/** Ends the app that these runs have started. */
export async function end() {
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    for (const { pid } of ours()) kill(pid, signal);
    for (let i = 0; i < 50 && ours().length; i++) await sleep(100);
  }
  // What it started ends after it.
  await sleep(500);
}

/** What sandbox-exec lets a program do: everything but reaching another computer. */
const NO_NETWORK = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))';

/**
 * Starts it with a folder, as `twc` does, or with `opened` instead of that.
 * `task` is for src/perf/measure.ts in the window with the folder. `offline`:
 * without a network, also for all that it starts. Gives the web processes that
 * were there before.
 */
export function open(project, task, { opened = project, offline = false } = {}) {
  writeFileSync(join(project, "perf.json"), JSON.stringify(task));
  const before = new Set(processes().filter(isWebKit).map(({ pid }) => pid));
  if (offline) spawn("/usr/bin/sandbox-exec", ["-p", NO_NETWORK, binary, opened], { detached: true, stdio: "ignore" }).unref();
  else execFileSync("/usr/bin/open", ["-n", app, "--args", opened]);
  return before;
}

/** Removes all that it has kept. */
export function clear(folders = ["Application Support", "Logs", "Caches", "WebKit"]) {
  for (const folder of folders) rmSync(library(folder), { recursive: true, force: true });
}

/** An agent that does what its prompts say. */
export const AGENT = { name: "Scripted", command: process.execPath, args: [join(root, "src/agent-host/testing/scriptedAgent.mjs")], askMode: "ask" };

/** The app as somebody has it who has worked with this project before. */
export async function fresh(project, settings = {}) {
  await end();
  clear();
  mkdirSync(join(data, "User"), { recursive: true });
  const all = {
    "extensions.autoCheckUpdates": false,
    "extensions.ignoreRecommendations": true,
    "twominal.appearance.mode": "dark",
    "twominal.motion.level": "full",
    "editor.smoothScrolling": false,
    "twominal.agents.servers": { scripted: AGENT },
    ...settings,
  };
  writeFileSync(join(data, "User/settings.json"), JSON.stringify(all, null, 2));
  writeFileSync(join(data, "state.json"), JSON.stringify({ firstRunCompleted: true }));
  writeFileSync(join(data, "trust.json"), JSON.stringify({ folders: [project] }));
}

/** As `workspace_id` in src-tauri/src/platform/session.rs. */
export function storageId(path) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(path)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}
