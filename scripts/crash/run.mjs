// The crash run (SRS REL-1 to REL-3): ends the app, or parts of it, while it
// works, and looks at what is left. And it starts the app without a network.
//
//   npm run crash                    everything
//   npm run crash -- typing page     only these
//   npm run crash -- --no-build      with the app that was built last
//
// It uses the same build of the app as `npm run perf`, with folders of its
// own (scripts/perf/app.mjs). The page does what a user does, and asks for
// what is to end (src/perf/crash.ts).
//
// A power loss cannot be tried here: after a SIGKILL the system still writes
// what it was given. Half a file is made by hand where one could be.
//
// Before that, `day` does what somebody does in a day, and quits. With
// `TWOMINAL_APP` all of it uses an app that was installed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT, build, cache, canBeOffline, clear, data, end, fresh, keepTraces, kill, killed, logs, open, ours, pagesOf, picture, processes, sleep, spelled, storageId } from "../perf/app.mjs";
import { makeProject, makeVsix } from "../perf/data.mjs";

/** How long after a change it is in a backup at the latest, in milliseconds (src/editor-core/backups.ts), and what writing one may take. */
const LIMIT = 5000;
const WRITING = 500;

const args = process.argv.slice(2);
const noBuild = args.includes("--no-build");
const named = args.filter((arg) => arg !== "--no-build");

const result = join(cache, "crash.json");
const [asked, progress] = [`${result}.ask`, `${result}.progress`];
let project;

function check(holds, what, found) {
  if (!holds) throw new Error(`${what}${found === undefined ? "" : `: ${JSON.stringify(found)}`}`);
}
async function until(is, what, limit = 60_000) {
  for (const last = Date.now() + limit; ; await sleep(20)) {
    const found = is();
    if (found) return found;
    if (Date.now() > last) throw new Error(`Waited too long until ${what}. See ${logs}.`);
  }
}
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const task = (scenario) => ({ scenario: `crash-${scenario}`, result });
const forget = () => [result, asked, progress].forEach((file) => rmSync(file, { force: true }));

/** Starts the app with what the page is to do. */
async function launch(scenario, how) {
  if (ours().length) await end();
  forget();
  open(project, task(scenario), how);
  return (await until(() => ours()[0], "the app runs")).pid;
}
async function answer() {
  const { result: found, error } = JSON.parse(await until(() => read(result), "the page gives its result", 120_000));
  if (error) throw new Error(error);
  return found;
}
/** How many times the page has done it. It writes this while it is read here. */
const count = () => Number(/^(\d+) $/.exec(read(progress))?.[1] ?? 0);
const backupFolder = () => join(data, "backups", storageId(project));
/** The app may take the folder away while it is looked at: there is none then. */
function hasBackup() {
  try {
    return readdirSync(backupFolder()).some((name) => /^[0-9a-f]{16}$/.test(name));
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
/** What the page finds after a start. */
async function look(how) {
  await launch("look", how);
  return answer();
}

// ---- What ends ----

/** The app, while somebody types without a pause. */
async function typing() {
  const file = join(project, "src/changed.ts");
  const before = readFileSync(file, "utf8");
  const missing = [];
  // At different times since the last backup.
  for (const after of [3000, 8200, 11_900]) {
    const app = await launch("typing");
    await until(count, "the page types");
    const seen = [];
    for (const last = Date.now() + after; Date.now() < last; await sleep(10)) if (count() > (seen.at(-1)?.count ?? 0)) seen.push({ count: count(), at: Date.now() });
    await killed(app);
    const { files } = await look();
    const found = files.find(({ path }) => path === file);
    const kept = found?.dirty ? /x*$/.exec(found.line100)[0].length : 0;
    missing.push(seen.at(-1).at - (seen.findLast((one) => one.count <= kept)?.at ?? seen[0].at));
    check(after < LIMIT || kept > 0, `Nothing was kept after ${after} ms`);
    check(readFileSync(file, "utf8") === before, "The file on the disk was changed");
    await fresh(project);
  }
  check(Math.max(...missing) <= LIMIT + WRITING, "More than the last five seconds are gone, in milliseconds", missing);
  return `at most the last ${(Math.max(...missing) / 1000).toFixed(1)} s of typing are gone`;
}

/** The app, while it saves a file of 50 MB. */
async function saving() {
  const file = join(project, "large.log");
  const original = readFileSync(file, "utf8");
  const rest = createHash("sha256").update(original.slice(original.indexOf("\n"))).digest("hex");
  const first = (text) => Number(/^saved (\d{6})$/.exec(text)?.[1] ?? NaN);
  const seen = { file: 0, backup: 0, half: 0 };
  for (let round = 0; round < 8; round++) {
    const app = await launch("saving");
    await until(() => count() > 1, "the page saves");
    await sleep(round * 130);
    // In half of them, when there is a backup: the file is about to be written, or is being written.
    if (round % 2) for (const last = Date.now() + 5000; !hasBackup() && Date.now() < last; );
    await killed(app);
    const saved = count();
    await sleep(200);
    const behind = hasBackup();
    if (behind && round % 4 === 3) {
      // As if the power had failed while the file was written.
      truncateSync(file, Math.floor(statSync(file).size / 2));
      seen.half++;
    }
    const { files } = await look();
    const found = files.find(({ path, dirty }) => path === file && dirty);
    const text = found ?? { first: readFileSync(file, "utf8").split("\n", 1)[0], rest: createHash("sha256").update(readFileSync(file, "utf8").replace(/^[^\n]*/, "")).digest("hex") };
    seen[found ? "backup" : "file"]++;
    check(text.rest === rest, `The text is not whole any more in round ${round + 1}`);
    check(first(text.first) >= saved, `The text in round ${round + 1} is an older one than was saved`, { text: text.first, saved });
    await fresh(project);
    writeFileSync(file, original);
  }
  check(seen.half > 0, "No round ended with half a file");
  return `the text was whole each time: ${seen.file} times in the file and ${seen.backup} times in the backup, ${seen.half} of them with half a file`;
}

/** The extension host, three times. */
async function host() {
  const app = await launch("host");
  for (let i = 0; i < 3; i++) {
    await until(() => read(asked), "the page asks for the end of the host", 120_000);
    const hosts = processes().filter(({ parent, program }) => parent === app && /[\\/]node(\.exe)?$/.test(program));
    check(hosts.length === 1, "There is not one extension host", hosts);
    kill(hosts[0].pid);
    rmSync(asked);
  }
  const { saved, said } = await answer();
  check(ours().some(({ pid }) => pid === app), "The app has ended");
  check(saved, "Nothing could be saved without extensions");
  // Two notices that say the same are one.
  check(said.some((text) => text.includes("It has been started again")) && said.some((text) => text.includes("stays off")), "The window did not say what happened", said);
  return "the window stayed, the host came back twice, then stayed off until it was started by hand";
}

/** One of two agents. */
async function agent() {
  // Like the agents of the vendors, it keeps its sessions.
  await fresh(project, { "twominal.agents.servers": { scripted: { ...AGENT, env: { KEEP: join(data, "agent-sessions") } } } });
  const app = await launch("agent");
  const { before, crashed, other, again } = await answer();
  check(ours().some(({ pid }) => pid === app), "The app has ended");
  check(before.every((status) => status === "idle"), "The agents did not work", before);
  check(crashed[0] === "error" && crashed[1] === "ended", "The thread does not say that its agent ended", crashed);
  check(other === "idle", "The other agent did not go on", other);
  check(again[0] === "idle" && !again[1], "The agent did not start again", again);
  return "its thread said so, the other one went on, and the agent was started again in its place";
}

/** The page of the window, three times. */
async function page() {
  const app = await launch("page");
  for (let i = 0; i < 3; i++) {
    if (i === 0) {
      await until(() => read(asked), "the page asks for its end", 120_000);
      // The disk may be busy. The text was typed two seconds ago.
      await until(hasBackup, "there is a backup", LIMIT + WRITING - 2000);
    }
    const pages = pagesOf(app);
    check(pages.length > 0, "The app has no page");
    rmSync(result, { force: true });
    writeFileSync(join(project, "perf.json"), JSON.stringify(task("look")));
    for (const pid of pages) kill(pid);
    // Not before: the page goes on when this is gone.
    rmSync(asked, { force: true });
    if (i === 2) break;
    const { files, said } = await answer();
    const found = files.find(({ path }) => path === join(project, "src/changed.ts"));
    check(found?.dirty && found.line100.endsWith("typed before the page ended"), "The unsaved text is not back", found);
    check(said.some((text) => text.includes("was loaded again")), "The window did not say what happened", said);
  }
  // Now the user is asked, and the window waits.
  await sleep(6000);
  check(!existsSync(result), "The page was loaded again without a question");
  check(ours().some(({ pid }) => pid === app), "The app has ended");
  check(hasBackup(), "The backup is gone");
  const log = read(join(logs, "main.log"));
  check(log.match(/the page of the window w1 ended unexpectedly/g)?.length === 3, "The log does not say three times that the page ended");
  return "the window loaded it again with the unsaved text, and asked the user after the third time";
}

/** The app, whose next start does not mean this window. */
async function windows() {
  const other = join(cache, "other");
  rmSync(other, { recursive: true, force: true });
  mkdirSync(other);
  await fresh(project, { "window.restoreWindows": "none" });
  const app = await launch("typing");
  await until(hasBackup, "there is a backup");
  await killed(app);
  const { files } = await look({ opened: other });
  check(files.some(({ dirty, line100 }) => dirty && line100.endsWith("x")), "The window with the unsaved text is not back", files);
  return 'the window with unsaved text came back, with another folder named and "restoreWindows" off';
}

/** A small project of its own. Gives what runs Git there. */
function smallProject(name) {
  project = join(cache, name);
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project);
  project = spelled(realpathSync(project));
  writeFileSync(join(project, "a.ts"), "export const one = 1;\n");
  const git = (...args) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  for (const [name, value] of [["user.name", "Perf"], ["user.email", "perf@localhost"], ["commit.gpgsign", "false"], ["core.hooksPath", "/dev/null"], ["core.autocrlf", "false"]]) git("config", name, value);
  git("add", "-A");
  git("commit", "-q", "-m", "The project");
  return git;
}
/** What `work` in src/perf/crash.ts leaves behind. */
function checkWork(git, committed) {
  check(readFileSync(join(project, "a.ts"), "utf8").includes("const two"), "The file was not saved");
  // Windows PowerShell writes UTF-16.
  const bytes = readFileSync(join(project, "terminal.txt"));
  check(bytes.toString(bytes[0] === 0xff ? "utf16le" : "utf8").replace(/^\ufeff/, "").trim() === "42", "The terminal does not work");
  check(committed && git("log", "-1", "--format=%s") === "Made by the app", "Nothing was committed");
}

/** A day's work, in an app that `twc` starts and the user quits. */
async function day() {
  const git = smallProject("day");
  makeVsix(join(cache, "toy.vsix"));
  await fresh(project);
  await launch("day", { twc: true });
  await until(() => read(asked), "the page has worked", 240_000);
  picture("day");
  rmSync(asked);
  const { committed, code, greeting, registry, agent: status, size, said } = await answer();
  checkWork(git, committed);
  check(code === 0, "The terminal did not say that its shell has ended", code);
  check(greeting === `Hello you, from ${process.platform}`, "The extension does not work", { greeting, said });
  check(registry === 5, "The registry of extensions does not answer", registry);
  check(status === "idle", "The agent does not work", status);
  await until(() => !ours().length, "the app has quit");
  const { files, size: then } = await look({ twc: true });
  check(files.some(({ path, dirty, first }) => path === join(project, "a.ts") && dirty && first.startsWith("// kept, and not saved")), "What was not saved is not back", files);
  check(then === size, "The window has another size than before", { before: size, then });
  picture("day-after");
  return "a file, a terminal, Git, an extension, the registry and an agent work, and what was not saved came back after quitting";
}

/** Everything, in an app that the system lets reach no other computer. */
async function offline() {
  const git = smallProject("offline");
  await fresh(project);
  await launch("offline", { offline: true });
  const { committed, agent: status, notes } = await answer();
  checkWork(git, committed);
  check(status === "idle", "An agent that needs no network does not work", status);
  for (const [place, note] of Object.entries(notes)) check(note.startsWith("You are offline."), `${place} does not say that there is no network`, note);
  return `editing, a terminal, Git, extensions and an agent on this computer work, and ${Object.keys(notes).length} places say that there is no network`;
}

const ALL = { day, typing, saving, host, agent, page, windows, ...(canBeOffline && { offline }) };
const unknown = named.filter((name) => !ALL[name]);
if (unknown.length) throw new Error(`There is no ${unknown.join(", ")}. There are ${Object.keys(ALL).join(", ")}.`);

build(noBuild);
let failed = false;
try {
  for (const name of named.length ? named : Object.keys(ALL)) {
    process.stdout.write(`${name}... `);
    try {
      await end();
      project = makeProject(cache);
      await fresh(project);
      console.log(`${await ALL[name]()}.`);
    } catch (error) {
      failed = true;
      console.log(`FAILED. ${error.message}`);
      keepTraces(name);
    }
  }
} finally {
  await end();
  forget();
  clear({ keepLogs: true });
}
process.exit(failed ? 1 : 0);
