// The performance run (SRS 5.1): measures the app on this computer, and says
// which targets it meets.
//
//   npm run perf                       everything
//   npm run perf -- typing lanes       only these scenarios
//   npm run perf -- --no-build         with the app that was built last
//   npm run perf -- --times 3          each scenario so many times; the worst one counts
//   npm run perf -- --purge            also starts with nothing in the system's file cache (asks for your password)
//   npm run perf -- --settings '{"editor.cursorBlinking": "solid"}' idle   to find out what a setting costs
//   npm run perf -- --docs             writes the result into this system's part of docs/performance.md, and keeps it for docs/acceptance.md
//
// It builds the app under another name and with folders of its own (app.mjs).
//
// While it runs, the window has to stay in front: the system draws a covered
// one less often. Leave the computer alone, and plugged in.

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { keep, tried, writePage } from "../acceptance/status.mjs";
import { build, cache, clear, data, end, fresh as freshApp, isOurs, isWebKit, logs, open, ours, processes, root, sleep, storageId } from "./app.mjs";
import { makeExtensions, makeProject, transcript } from "./data.mjs";
import { makePdf } from "./pdf.mjs";
import { thisComputer } from "./computer.mjs";
import { report } from "./report.mjs";

const resultsFile = join(cache, "results.json");
const THREAD = "perf-long";
const ITEMS = 10_000;
const EXTENSIONS = 20;
const STARTS = 10;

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
if (purge && process.platform === "win32") throw new Error("Windows has nothing that empties its file cache. Leave out --purge.");
const ALL = ["start", "start-extensions", "typing", "scrolling", "animations", "lanes", "large", "idle"];
const wanted = args.length ? args : ALL;
const unknown = wanted.filter((name) => !ALL.includes(name));
if (unknown.length) throw new Error(`There is no scenario ${unknown.join(", ")}. There are ${ALL.join(", ")}.`);

// ---- The app ----

/** Starts the app with a scenario, and gives what the page found out. `stays` gets the app while it runs. */
async function launch(scenario, stays, limit = 480_000) {
  if (ours().length) await end();
  const result = join(cache, "result.json");
  for (const file of [result, `${result}.rest`]) rmSync(file, { force: true });
  const launchedAt = Date.now();
  const before = open(project, { scenario, result, thread: THREAD });
  try {
    while (!existsSync(result)) {
      if (Date.now() - launchedAt > limit) throw new Error(`"${scenario}" gave no result within ${limit / 1000} seconds. See ${logs}.`);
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
  project = makeProject(cache);
  // The targets are for the app as it comes, with Vim mode on (A3). Typing
  // text turns it off where the scenario says so (src/perf/measure.ts).
  await freshApp(project, { "twominal.vim.enabled": true, ...ownSettings });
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
      execFileSync("sudo", computer.purge, { stdio: "inherit" });
      await sleep(3000);
      const { launchedAt, started } = await launch("start");
      cold.push(started.drawnAt - launchedAt);
    }
    Object.assign(result, { cold: median(cold), allCold: cold });
  }
  return result;
}
const startLines = () => [...readFileSync(join(logs, "main.log"), "utf8").matchAll(/started (\d+ ms after launch.*)/g)].map(([, text]) => text);

const REST = 30;
const IDLE = 60;
/** How much of a processor the app and all that belongs to it use while nobody does anything. */
async function idle() {
  await fresh();
  return launch("idle", async (before) => {
    await sleep(REST * 1000);
    const belongs = () => {
      const all = processes();
      const found = new Map(all.filter((one) => isOurs(one) || (isWebKit(one) && !before.has(one.pid))).map((one) => [one.pid, one]));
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
    const each = [...last.values()].map(({ pid, time, program }) => ({ program: program.split(/[\\/]/).at(-1), percent: ((time - (first.get(pid)?.time ?? 0)) / passed) * 100 }));
    const rest = existsSync(join(cache, "result.json.rest")) ? readFileSync(join(cache, "result.json.rest"), "utf8").split("\n") : [];
    return { result: { rest, percent: each.reduce((sum, { percent }) => sum + percent, 0), each: each.sort((a, b) => b.percent - a.percent) } };
  });
}

const RUN = {
  start: () => starts(false),
  "start-extensions": () => starts(true),
  typing: async () => (await fresh(), (await launch("typing")).result),
  scrolling: async () => {
    await fresh({ thread: true });
    const line = "A line of a long document, as a specification or a book has them on each of its pages.";
    writeFileSync(join(project, "document.pdf"), makePdf({ pages: Array.from({ length: 500 }, (_, i) => [`Page ${i + 1}`, ...Array.from({ length: 38 }, () => line)]) }));
    return (await launch("scrolling")).result;
  },
  animations: async () => (await fresh(), (await launch("animations")).result),
  lanes: async () => (await fresh({ thread: true }), (await launch("lanes")).result),
  large: async () => (await fresh(), (await launch("large")).result),
  idle: async () => (await idle()).result,
};

// ---- All of it ----

const what = tried();
build(noBuild);

const computer = thisComputer();
if (computer.onBattery) console.warn("This computer runs on its battery, which can make it slower.");
const machine = {
  model: computer.model,
  processor: cpus()[0].model.trim(),
  memory: Math.round(totalmem() / 2 ** 30),
  system: computer.system,
  commit: what.commit,
};

// Nobody touches the computer meanwhile, and a window on a display that is off draws nothing.
const awake = computer.stayAwake && spawn(computer.stayAwake[0], computer.stayAwake.slice(1), { stdio: "ignore" }).on("error", () => console.warn("This computer may turn its display off meanwhile."));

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
  awake?.kill();
  await end();
  clear({ keepLogs: true });
}
// What was measured before stays for the scenarios that were left out, if it was the same app.
const before = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, "utf8")) : {};
const known = before.machine?.commit === what.commit ? before : {};
if (!Object.keys(ownSettings).length) known.scenarios = { ...known.scenarios, ...results };
const all = { machine, date: new Date().toLocaleDateString("sv"), scenarios: known.scenarios ?? {} };
writeFileSync(resultsFile, `${JSON.stringify(all, null, 2)}\n`);
const { table, missed } = report({ ...all, scenarios: results });
console.log(`\n${table}\n\nAll numbers are in ${resultsFile}.`);
if (docs) {
  const full = report(all);
  const page = join(root, "docs/performance.md");
  const text = readFileSync(page, "utf8");
  // Only this system's part: the others were measured on other computers.
  const [from, to] = [`<!-- ${process.platform} -->`, `<!-- /${process.platform} -->`].map((mark) => [text.indexOf(mark), mark.length]);
  if (from[0] < 0 || to[0] < from[0]) throw new Error(`${page} has no place for ${process.platform}.`);
  writeFileSync(page, `${text.slice(0, from[0] + from[1])}\n${full.markdown}\n${text.slice(to[0])}`);
  keep("perf", what, { computer: `${machine.model}, ${machine.system}`, missed: full.missed, scenarios: Object.keys(all.scenarios).filter((name) => all.scenarios[name]?.length) });
  writePage();
}
process.exit(failed || missed.length ? 1 : 0);
