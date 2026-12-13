// The performance run (SRS 5.1): measures the app on this computer, and says
// which targets it meets.
//
//   npm run perf                       everything
//   npm run perf -- typing lanes       only these scenarios
//   npm run perf -- --no-build         with the app that was built last
//   npm run perf -- --times 3          each scenario so many times; the worst one counts
//   npm run perf -- --purge            also starts with nothing in the system's file cache (asks for your password)
//   npm run perf -- --settings '{"editor.cursorBlinking": "solid"}' idle   to find out what a setting costs
//   npm run perf -- --docs             writes the result into docs/performance.md
//
// It builds the app as it is released, but under another name and with folders
// of its own, so it touches neither your settings nor the app you use. In this
// build the page can do by itself what a user does (src/perf/).
//
// While it runs, the window has to stay in front: the system draws a covered
// one less often. Leave the computer alone, and plugged in.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, homedir, release, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeExtensions, makeProject, transcript } from "./data.mjs";
import { BY_HAND, report } from "./report.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const cache = join(root, "node_modules/.cache/twominal/perf");
const resultsFile = join(cache, "results.json");
const config = JSON.parse(readFileSync(join(here, "tauri.json"), "utf8"));
const app = join(root, `src-tauri/target/release/bundle/macos/${config.productName}.app`);
const binary = join(app, "Contents/MacOS/twominal-code");
/** Where that app keeps its files. Nothing but this run uses them. */
const library = (folder) => join(homedir(), "Library", folder, config.identifier);
const data = library("Application Support");
const THREAD = "perf-long";
const ITEMS = 10_000;
const EXTENSIONS = 20;
const STARTS = 10;

if (process.platform !== "darwin") throw new Error("This runs on macOS only so far (https://github.com/two-net/twominal-code/issues/18).");

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 && args.splice(at, 1).length > 0;
};
const timesAt = args.indexOf("--times");
const times = timesAt >= 0 ? Number(args.splice(timesAt, 2)[1]) : 1;
const settingsAt = args.indexOf("--settings");
const ownSettings = settingsAt >= 0 ? JSON.parse(args.splice(settingsAt, 2)[1]) : {};
const [noBuild, docs, purge] = ["--no-build", "--docs", "--purge"].map(option);
const ALL = ["start", "start-extensions", "typing", "scrolling", "animations", "lanes", "large", "idle"];
const wanted = args.length ? args : ALL;
const unknown = wanted.filter((name) => !ALL.includes(name));
if (unknown.length) throw new Error(`There is no scenario ${unknown.join(", ")}. There are ${ALL.join(", ")}.`);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- The app ----

/** Processes that run now: number, parent, processor time in seconds, and program. */
function processes() {
  const seconds = (time) => time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return execFileSync("ps", ["-axo", "pid=,ppid=,time=,comm="], { encoding: "utf8", maxBuffer: 2 ** 26 })
    .split("\n")
    .flatMap((line) => {
      const [, pid, parent, time, program] = /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(line) ?? [];
      return pid ? [{ pid: Number(pid), parent: Number(parent), time: seconds(time), program }] : [];
    });
}
const ours = () => processes().filter(({ program }) => program === binary);
const isWebKit = ({ program }) => /\/com\.apple\.WebKit\.[A-Za-z.]+$/.test(program);

/** Ends the app this run has started. */
async function end() {
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    for (const { pid } of ours()) {
      try {
        process.kill(pid, signal);
      } catch {
        // It has just ended.
      }
    }
    for (let i = 0; i < 50 && ours().length; i++) await sleep(100);
  }
  // What it started ends after it.
  await sleep(500);
}

/** Starts the app with a scenario, and gives what the page found out. `stays` gets the app while it runs. */
async function launch(scenario, stays, limit = 480_000) {
  if (ours().length) await end();
  const result = join(cache, "result.json");
  for (const file of [result, `${result}.rest`]) rmSync(file, { force: true });
  writeFileSync(join(project, "perf.json"), JSON.stringify({ scenario, result, thread: THREAD }));
  const before = new Set(processes().filter(isWebKit).map(({ pid }) => pid));
  const launchedAt = Date.now();
  execFileSync("/usr/bin/open", ["-n", app, "--args", project]);
  try {
    while (!existsSync(result)) {
      if (Date.now() - launchedAt > limit) throw new Error(`"${scenario}" gave no result within ${limit / 1000} seconds. See ${library("Logs")}.`);
      await sleep(100);
    }
    await sleep(100);
    const found = JSON.parse(readFileSync(result, "utf8"));
    if (found.error) throw new Error(`"${scenario}" failed: ${found.error}`);
    const kept = await stays?.(before);
    for (let i = 0; !stays && i < 50 && ours().length; i++) await sleep(100);
    return { launchedAt, ...found, ...kept };
  } finally {
    await end();
  }
}

/** The app as somebody has it who has worked with this project before. */
async function fresh({ extensions = false, thread = false } = {}) {
  await end();
  for (const folder of ["Application Support", "Logs", "Caches", "WebKit"]) rmSync(library(folder), { recursive: true, force: true });
  project = makeProject(cache);
  mkdirSync(join(data, "User"), { recursive: true });
  const settings = {
    "extensions.autoCheckUpdates": false,
    "extensions.ignoreRecommendations": true,
    "twominal.appearance.mode": "dark",
    "twominal.motion.level": "full",
    "editor.smoothScrolling": false,
    "twominal.agents.servers": { scripted: { name: "Scripted", command: process.execPath, args: [join(root, "src/agent-host/testing/scriptedAgent.mjs")], askMode: "ask" } },
    ...ownSettings,
  };
  writeFileSync(join(data, "User/settings.json"), JSON.stringify(settings, null, 2));
  writeFileSync(join(data, "state.json"), JSON.stringify({ firstRunCompleted: true }));
  writeFileSync(join(data, "trust.json"), JSON.stringify({ folders: [project] }));
  if (extensions) cpSync(await makeExtensions(cache, EXTENSIONS), join(data, "extensions"), { recursive: true });
  if (thread) {
    const folder = join(data, "workspaceStorage", storageId(project), "agents");
    mkdirSync(folder, { recursive: true });
    const now = Date.now();
    writeFileSync(join(folder, `${THREAD}.json`), JSON.stringify({ version: 1, agent: "scripted", agentName: "Scripted", title: "A long thread", folder: project, created: now, updated: now }));
    writeFileSync(join(folder, `${THREAD}.jsonl`), transcript(ITEMS));
  }
}
let project;

/** As `workspace_id` in src-tauri/src/platform/session.rs. */
function storageId(path) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(path)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}

// ---- The scenarios ----

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];

async function starts(extensions) {
  await fresh({ extensions });
  // The first start of all makes folders and caches; it also leaves a session to restore.
  await launch("prepare");
  const runs = [];
  for (let i = 0; i < STARTS; i++) runs.push(await launch("start"));
  const ms = runs.map(({ launchedAt, started }) => started.drawnAt - launchedAt);
  const result = { median: median(ms), all: ms, after: median(runs.map(({ result: { after } }) => Math.max(0, ...after))), log: startLines().at(-1) };
  if (purge) {
    const cold = [];
    for (let i = 0; i < 3; i++) {
      execFileSync("sudo", ["purge"], { stdio: "inherit" });
      await sleep(3000);
      const { launchedAt, started } = await launch("start");
      cold.push(started.drawnAt - launchedAt);
    }
    Object.assign(result, { cold: median(cold), allCold: cold });
  }
  return result;
}
const startLines = () => [...readFileSync(join(library("Logs"), "main.log"), "utf8").matchAll(/started (\d+ ms after launch.*)/g)].map(([, text]) => text);

const REST = 30;
const IDLE = 60;
/** How much of a processor the app and all that belongs to it use while nobody does anything. */
async function idle() {
  await fresh();
  return launch("idle", async (before) => {
    await sleep(REST * 1000);
    const belongs = () => {
      const all = processes();
      const found = new Map(all.filter((one) => one.program === binary || (isWebKit(one) && !before.has(one.pid))).map((one) => [one.pid, one]));
      for (let more = true; more; ) {
        more = false;
        for (const one of all) {
          if (found.has(one.pid) || !found.has(one.parent)) continue;
          found.set(one.pid, one);
          more = true;
        }
      }
      return found;
    };
    const first = belongs();
    const from = Date.now();
    await sleep(IDLE * 1000);
    const last = belongs();
    const passed = (Date.now() - from) / 1000;
    const each = [...last.values()].map(({ pid, time, program }) => ({ program: program.split("/").at(-1), percent: ((time - (first.get(pid)?.time ?? 0)) / passed) * 100 }));
    const rest = existsSync(join(cache, "result.json.rest")) ? readFileSync(join(cache, "result.json.rest"), "utf8").split("\n") : [];
    return { result: { rest, percent: each.reduce((sum, { percent }) => sum + percent, 0), each: each.sort((a, b) => b.percent - a.percent) } };
  });
}

const RUN = {
  start: () => starts(false),
  "start-extensions": () => starts(true),
  typing: async () => (await fresh(), (await launch("typing")).result),
  scrolling: async () => (await fresh({ thread: true }), (await launch("scrolling")).result),
  animations: async () => (await fresh(), (await launch("animations")).result),
  lanes: async () => (await fresh({ thread: true }), (await launch("lanes")).result),
  large: async () => (await fresh(), (await launch("large")).result),
  idle: async () => (await idle()).result,
};

// ---- All of it ----

mkdirSync(cache, { recursive: true });
if (!noBuild) {
  console.log("Building the app...");
  const built = spawnSync("npx", ["tauri", "build", "--bundles", "app", "--config", join(here, "tauri.json")], { cwd: root, stdio: "inherit", env: { ...process.env, VITE_PERF: "1" } });
  if (built.status !== 0) process.exit(1);
}
if (!existsSync(binary)) throw new Error(`There is no app in ${app}. Run this without --no-build.`);

const power = execFileSync("pmset", ["-g", "batt"], { encoding: "utf8" });
if (!power.includes("AC Power")) console.warn("This computer runs on its battery, which can make it slower.");
const machine = {
  model: execFileSync("sysctl", ["-n", "hw.model"], { encoding: "utf8" }).trim(),
  processor: cpus()[0].model,
  memory: Math.round(totalmem() / 2 ** 30),
  system: `macOS ${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} (Darwin ${release()})`,
  commit: execFileSync("git", ["-C", root, "describe", "--always", "--dirty"], { encoding: "utf8" }).trim(),
};

// Nobody touches the computer meanwhile, and a window on a display that is off draws nothing.
const awake = spawn("caffeinate", ["-disu", "-w", String(process.pid)], { stdio: "ignore" });

const results = {};
let failed = false;
try {
  for (let round = 0; round < times; round++) {
    for (const name of wanted) {
      process.stdout.write(`${name}${times > 1 ? ` (${round + 1} of ${times})` : ""}... `);
      try {
        (results[name] ??= []).push(await RUN[name]());
        console.log("done");
      } catch (error) {
        failed = true;
        console.log(error.message);
      }
    }
  }
} finally {
  awake.kill();
  await end();
  for (const folder of ["Application Support", "Caches", "WebKit"]) rmSync(library(folder), { recursive: true, force: true });
}
// What was measured before stays for the scenarios that were left out.
const known = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, "utf8")) : {};
if (!Object.keys(ownSettings).length) known.scenarios = { ...known.scenarios, ...results };
const all = { machine, date: new Date().toISOString().slice(0, 10), scenarios: known.scenarios };
writeFileSync(resultsFile, `${JSON.stringify(all, null, 2)}\n`);
const { table, missed } = report({ ...all, scenarios: results });
console.log(`\n${table}\n\nAll numbers are in ${resultsFile}.`);
if (docs) {
  const page = join(root, "docs/performance.md");
  const [, byHand = "\n"] = existsSync(page) ? readFileSync(page, "utf8").split(BY_HAND) : [];
  writeFileSync(page, `${report(all).markdown}\n${BY_HAND}${byHand}`);
}
process.exit(failed || missed ? 1 : 0);
