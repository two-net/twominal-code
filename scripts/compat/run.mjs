// The compatibility run (SRS EXT-13): tries the most-downloaded extensions
// of Open VSX in this app's extension host, each in a container of its own.
//
//   npm run compat                     all of them
//   npm run compat -- <id> [<id>...]   only these, with the log
//   npm run compat -- --list           find out anew which ones they are
//
// These are other people's programs. So a container has Linux, this app's
// code and the extension, but no network, no folder of this computer and an
// empty home folder. It needs Docker; DOCKER_CONTEXT chooses which.
//
// `extensions.json` says which extensions, in which versions, so that two
// runs can be compared. Downloads are kept in node_modules/.cache.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY = "https://open-vsx.org";
const COUNT = 100;
const IMAGE = "twominal-compat";
/** A trial that takes longer is ended. */
const TIME = 240_000;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const cache = join(root, "node_modules/.cache/twominal/compat");
const listFile = join(here, "extensions.json");
mkdirSync(cache, { recursive: true });

const args = process.argv.slice(2);
const key = (id) => id.toLowerCase();
/** Text of others, for the terminal. */
const plain = (text) => String(text).replace(/[\x00-\x1f\x7f-\x9f]+/g, " ");

async function get(address) {
  for (let attempt = 1; ; attempt++) {
    const answer = await fetch(address);
    if (answer.ok) return answer;
    if (attempt === 4 || (answer.status !== 429 && answer.status < 500)) throw Object.assign(new Error(`${address}: ${answer.status} ${answer.statusText}`), { status: answer.status });
    await new Promise((done) => setTimeout(done, attempt * 5000));
  }
}
const json = async (path) => (await get(`${REGISTRY}${path}`)).json();

/** Does `what` for each item, a few at a time, and gives the results in order. */
async function each(items, atOnce, what) {
  const results = [];
  let next = 0;
  const work = async () => {
    for (let index = next++; index < items.length; index = next++) results[index] = await what(items[index], index);
  };
  await Promise.all(Array.from({ length: atOnce }, work));
  return results;
}

// ---- Which extensions ----

const pathOf = (id) => id.split(".").map(encodeURIComponent).join("/");

async function makeList() {
  const top = [];
  while (top.length < COUNT) {
    const { extensions } = await json(`/api/-/search?sortBy=downloadCount&sortOrder=desc&size=50&offset=${top.length}`);
    if (!extensions.length) break;
    top.push(...extensions.map(({ namespace, name, version }) => ({ id: `${namespace}.${name}`, version })));
  }
  top.length = Math.min(top.length, COUNT);
  // What those need is installed with them.
  const needed = new Map();
  const known = new Set(top.map(({ id }) => key(id)));
  const queue = [...top];
  while (queue.length) {
    const { id, version } = queue.shift();
    const { dependencies = [] } = await json(`/api/${pathOf(id)}/${version}`);
    for (const one of dependencies) {
      const other = `${one.namespace}.${one.extension}`;
      // Those of VS Code itself come with the app, or will.
      if (known.has(key(other)) || one.namespace === "vscode") continue;
      known.add(key(other));
      const found = { id: other, version: (await json(`/api/${pathOf(other)}`)).version };
      needed.set(key(other), found);
      queue.push(found);
    }
  }
  const list = { registry: REGISTRY, date: new Date().toISOString().slice(0, 10), extensions: top, needed: [...needed.values()] };
  writeFileSync(listFile, `${JSON.stringify(list, null, 2).replace(/\{\s+"id": ("[^"]*"),\s+"version": ("[^"]*")\s+\}/g, '{ "id": $1, "version": $2 }')}\n`);
  console.log(`${top.length} extensions, and ${needed.size} that they need, are in ${listFile}.`);
}

// ---- Getting them ----

const arch = process.arch === "x64" ? "x64" : "arm64";

/** The VSIX file of an extension, with the ids of those it needs. */
async function download({ id, version }) {
  // Some have builds for single platforms, and some have one for all.
  let info;
  for (const platform of [`linux-${arch}`, "universal"]) {
    info ??= await json(`/api/${pathOf(id)}/${platform}/${version}`).catch((error) => (error.status === 404 ? undefined : Promise.reject(error)));
  }
  if (!info) throw new Error(`There is no build of ${id} ${version} for Linux on ${arch}.`);
  const file = join(cache, `${key(id)}-${version}-${info.targetPlatform}.vsix`);
  const needs = (info.dependencies ?? []).map((one) => `${one.namespace}.${one.extension}`);
  if (existsSync(file)) return { file, needs };
  const bytes = Buffer.from(await (await get(info.files.download)).arrayBuffer());
  if (info.files.sha256) {
    const wanted = (await (await get(info.files.sha256)).text()).trim().split(/\s/)[0];
    const is = createHash("sha256").update(bytes).digest("hex");
    if (is !== wanted) throw new Error(`The download of ${id} is not what its publisher released: its checksum is another.`);
  }
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  return { file, needs };
}

// ---- Trying them ----

function buildImage() {
  // Only what the trial needs: no folder of this computer is sent whole.
  const parts = ["package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "vite.host.config.ts", "scripts/compat", "src", "src-tauri/resources/extensions"];
  const context = execFileSync("tar", ["-c", "-C", root, ...parts], { maxBuffer: 2 ** 30, env: { ...process.env, COPYFILE_DISABLE: "1" } });
  execFileSync("docker", ["build", "--quiet", "-t", IMAGE, "-f", "scripts/compat/Dockerfile", "-"], { input: context, stdio: ["pipe", "ignore", "inherit"], env: { ...process.env, DOCKER_BUILDKIT: "0" } });
}

const noResult = (id, failure) => ({ id, activated: false, time: 0, errors: [], missing: [], commands: 0, withoutProgram: [], notices: [], failure });

/** Runs one trial, and gives what it found. */
async function tryOne(id, files, showLog) {
  const name = `twominal-compat-${process.pid}-${createHash("sha256").update(key(id)).digest("hex").slice(0, 12)}`;
  const limits = ["--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "1024", "--memory", "3g"];
  const child = spawn("docker", ["run", "--rm", "-i", "--init", "--name", name, ...limits, "-e", `TRIAL_EXTENSION=${id}`, ...(showLog ? ["-e", "TRIAL_LOG=1"] : []), IMAGE, "sh", "scripts/compat/trial.sh"], { stdio: ["pipe", "pipe", "pipe"] });
  const archive = spawn("tar", ["-c", "-C", cache, ...files.map((file) => file.slice(cache.length + 1))], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, COPYFILE_DISABLE: "1" } });
  child.stdin.on("error", () => undefined);
  archive.stdout.pipe(child.stdin);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output = (output + text).slice(-4_000_000)));
  let late = false;
  const clock = setTimeout(() => {
    late = true;
    spawn("docker", ["kill", name], { stdio: "ignore" });
  }, TIME);
  await new Promise((done) => child.once("close", done));
  clearTimeout(clock);
  const line = output.split("\n").findLast((text) => text.startsWith("TRIAL "));
  if (showLog) console.log(output.split("\n").map(plain).join("\n"));
  if (line) return JSON.parse(line.slice(6));
  return noResult(id, late ? "The trial took too long." : `The trial ended without a result: ${plain(output.slice(-1500))}`);
}

const passed = (one) => one.activated && !one.stopped && !one.missing.length && !one.errors.length;

function print(one) {
  const result = passed(one) ? "pass" : one.activated ? "part" : "FAIL";
  const why = [one.off, one.failure, one.stopped && "The host stopped.", one.missing.length && `asks for ${one.missing.join(", ")}`, one.errors.length && `${one.errors.length} errors: ${one.errors[0]}`, one.withoutProgram.length && `${one.withoutProgram.length} of ${one.commands} commands without a program`].filter(Boolean);
  console.log(`${result}  ${plain(one.id).padEnd(48)} ${String(one.time).padStart(6)} ms  ${plain(why.join("; ")).slice(0, 220)}`);
}

async function run(ids) {
  const list = JSON.parse(readFileSync(listFile, "utf8"));
  const all = new Map([...list.extensions, ...list.needed].map((one) => [key(one.id), one]));
  const wanted = ids.length ? ids.map((id) => all.get(key(id)) ?? (console.error(`${id} is not in ${listFile}.`), process.exit(1))) : list.extensions;
  console.log("Building the container's image...");
  buildImage();
  console.log("Getting the extensions...");
  const got = new Map();
  const fetchAll = async (id) => {
    const one = all.get(key(id));
    if (!one || got.has(key(id))) return;
    got.set(key(id), undefined);
    const found = await download(one).catch((error) => ({ needs: [], failure: error.message }));
    got.set(key(id), found);
    for (const other of found.needs) await fetchAll(other);
  };
  await each(wanted, 4, ({ id }) => fetchAll(id));
  const filesOf = (id, seen = new Set()) => {
    const found = got.get(key(id));
    if (!found?.file || seen.has(found.file)) return seen;
    seen.add(found.file);
    for (const other of found.needs) filesOf(other, seen);
    return seen;
  };
  const results = await each(wanted, ids.length ? 1 : Math.max(1, Math.min(3, availableParallelism() >> 1)), async ({ id, version }) => {
    const { failure } = got.get(key(id));
    const found = { ...(failure ? noResult(id, failure) : await tryOne(id, [...filesOf(id)], ids.length > 0)), version };
    print(found);
    return found;
  });
  if (ids.length) return;
  const file = join(cache, "results.json");
  writeFileSync(file, `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), results }, null, 2)}\n`);
  const missing = new Map();
  for (const one of results) for (const name of one.missing) missing.set(name, (missing.get(name) ?? 0) + 1);
  console.log(`\n${results.filter(passed).length} of ${results.length} pass, and ${results.filter((one) => one.activated).length} activate. All that was found is in ${file}.`);
  console.log(`Parts of the API that were asked for and are missing, with how many extensions asked:`);
  for (const [name, count] of [...missing].sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(3)}  ${name}`);
}

await (args[0] === "--list" ? makeList() : run(args));
