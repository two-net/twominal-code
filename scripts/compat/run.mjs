// The compatibility run (SRS EXT-13): tries the most-downloaded extensions
// of Open VSX in this app's extension host, each in a container of its own.
//
//   npm run compat                     all of them
//   npm run compat -- <id> [<id>...]   only these, with the log
//   npm run compat -- --list           find out anew which ones they are
//   npm run compat -- --docs           write the last result into docs/compatibility.md again
//
// These are other people's programs. So a container has Linux, this app's
// code and the extension, but no network, no folder of this computer and an
// empty home folder. It needs Docker; DOCKER_CONTEXT chooses which.
//
// An extension passes if it is activated, its files and views can be used,
// and nothing goes wrong meanwhile that has no explanation in `notes.json`.
// What is explained there is for example that there is no network.
//
// `extensions.json` says which extensions, in which versions, so that two
// runs can be compared. Downloads are kept in node_modules/.cache.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY = "https://open-vsx.org";
const COUNT = 100;
const IMAGE = "twominal-compat";
/** A trial that takes longer is ended. */
const TIME = 360_000;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const cache = join(root, "node_modules/.cache/twominal/compat");
const listFile = join(here, "extensions.json");
const resultsFile = join(cache, "results.json");
mkdirSync(cache, { recursive: true });
/** What somebody found out about the errors of single extensions: `errors` are parts of what they say, `with` is what else has to be installed. */
const notes = JSON.parse(readFileSync(join(here, "notes.json"), "utf8")).extensions;
/** Titles of the list of those that cannot work here. The app's own words are in src/extension-host/manifest/fits.ts. */
const REASONS = {
  license: "Microsoft allows them only in its own products",
  remote: "They work on another computer or in a container, which this app cannot",
  unstable: "They are built on unstable parts of the extension API",
  maker: "Their makers allow them only in an editor of their own",
  inside: "They load a part of VS Code's own program",
};

const args = process.argv.slice(2);
const key = (id) => id.toLowerCase();
const NOT_TRIED = ", so it was not tried.";
/** Extensions that the app does not install. */
const { extensions: incompatible } = JSON.parse(readFileSync(join(root, "src/extension-host/manifest/incompatible.json"), "utf8"));
const refused = new Set(incompatible.map(({ id }) => key(id)));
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

/** The containers have this computer's processor. */
const arch = process.arch === "x64" ? "x64" : "arm64";

const downloads = new Map();
/** The VSIX file of an extension, with the ids of those it needs. */
function download({ id, version }) {
  if (!downloads.has(key(id))) downloads.set(key(id), fetchVsix(id, version));
  return downloads.get(key(id));
}

async function fetchVsix(id, version) {
  // Some have builds for single platforms, and some have one for all.
  let info;
  for (const platform of [`linux-${arch}`, "universal"]) {
    info ??= await json(`/api/${pathOf(id)}/${platform}/${version}`).catch((error) => (error.status === 404 ? undefined : Promise.reject(error)));
  }
  if (!info) throw new Error(`There is no build of ${id} ${version} for Linux on ${arch}${NOT_TRIED}`);
  const file = join(cache, `${key(id)}-${version}-${info.targetPlatform}.vsix`);
  const ids = (list) => (list ?? []).map((one) => `${one.namespace}.${one.extension}`);
  const others = { needs: ids(info.dependencies), pack: ids(info.bundledExtensions) };
  if (existsSync(file)) return { file, ...others };
  const bytes = Buffer.from(await (await get(info.files.download)).arrayBuffer());
  if (info.files.sha256) {
    const wanted = (await (await get(info.files.sha256)).text()).trim().split(/\s/)[0];
    const is = createHash("sha256").update(bytes).digest("hex");
    if (is !== wanted) throw new Error(`The download of ${id} is not what its publisher released: its checksum is another.`);
  }
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  return { file, ...others };
}

/** The files of an extension, of all that it needs, and of its pack. */
async function filesOf(id, all, found = new Map()) {
  const one = all.get(key(id));
  // Those that come with the app are in the container already, and a pack may name one that nobody has.
  if (!one || found.has(one)) return [...found.values()];
  found.set(one, undefined);
  const { file, needs, pack } = await download(one);
  found.set(one, file);
  for (const other of [...needs, ...(notes[key(id)]?.with ?? [])]) await filesOf(other, all, found);
  // As in the app, the rest of a pack is installed if a member of it cannot be.
  for (const member of pack) {
    if (refused.has(key(member))) continue;
    const before = new Map(found);
    await filesOf(member, all, found).catch(() => {
      for (const extra of found.keys()) if (!before.has(extra)) found.delete(extra);
    });
  }
  return [...found.values()];
}

// ---- Trying them ----

function buildImage() {
  // Only what the trial needs: no folder of this computer is sent whole.
  const parts = ["package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "vite.host.config.ts", "scripts/compat", "src", "src-tauri/resources/extensions"];
  const context = execFileSync("tar", ["-c", "-C", root, ...parts], { maxBuffer: 2 ** 30, env: { ...process.env, COPYFILE_DISABLE: "1" } });
  execFileSync("docker", ["build", "-t", IMAGE, "-f", "scripts/compat/Dockerfile", "-"], { input: context, stdio: ["pipe", openSync(join(cache, "image.log"), "w"), "inherit"], env: { ...process.env, DOCKER_BUILDKIT: "0" } });
}

const noResult = (id, failure) => ({ id, activated: false, time: 0, errors: [], proposals: [], commands: 0, withoutProgram: [], tried: { files: 0, views: 0 }, notices: [], failure });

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

/** What went wrong and has no explanation that somebody looked into (notes.json). */
const unexplained = ({ id, errors }) => errors.filter((error) => !(notes[key(id)]?.errors ?? []).some((known) => error.includes(known)));
const passed = (one) => one.activated && !one.stopped && !unexplained(one).length;

function print(one) {
  const result = passed(one) ? "pass" : one.activated ? "part" : "FAIL";
  const errors = unexplained(one);
  const why = [one.off, one.failure, one.stopped && "The host stopped.", errors.length && `${errors.length} errors: ${errors[0]}`, one.withoutProgram.length && `${one.withoutProgram.length} of ${one.commands} commands without a program`].filter(Boolean);
  console.log(`${result}  ${plain(one.id).padEnd(48)} ${String(one.time).padStart(6)} ms  ${one.tried.files} files, ${one.tried.views} views  ${plain(why.join("; ")).slice(0, 220)}`);
}

async function run(ids) {
  const list = JSON.parse(readFileSync(listFile, "utf8"));
  const all = new Map([...list.extensions, ...list.needed].map((one) => [key(one.id), one]));
  const wanted = ids.length ? ids.map((id) => all.get(key(id)) ?? (console.error(`${id} is not in ${listFile}.`), process.exit(1))) : list.extensions;
  console.log("Getting the extensions...");
  const plans = await each(wanted, 4, ({ id }) =>
    filesOf(id, all).then(
      (files) => ({ files }),
      (error) => ({ failure: error.message }),
    ),
  );
  console.log("Building the container's image...");
  buildImage();
  const results = await each(wanted, ids.length ? 1 : Math.max(1, Math.min(3, availableParallelism() >> 1)), async ({ id, version }, index) => {
    const { failure, files } = plans[index];
    const found = { ...(failure ? noResult(id, failure) : await tryOne(id, files, ids.length > 0)), version };
    print(found);
    return found;
  });
  if (ids.length) return;
  writeFileSync(resultsFile, `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), results }, null, 2)}\n`);
  console.log(`\n${results.filter(passed).length} of ${results.length} pass, and ${results.filter((one) => one.activated).length} activate. All that was found is in ${resultsFile}.`);
  writeDocs();
}

// ---- The document ----

const docs = join(root, "docs/compatibility.md");

/** Puts the last results into docs/compatibility.md, between the marks there. */
function writeDocs() {
  const { date, results } = JSON.parse(readFileSync(resultsFile, "utf8"));
  const cell = (text) => plain(text).replace(/[|\\<>]/g, "\\$&");
  const outcome = (one) => (passed(one) ? "passes" : refused.has(key(one.id)) ? "**cannot work**" : one.failure?.endsWith(NOT_TRIED) ? "**not tried**" : "**does not pass**");
  const row = (one, index) => {
    const { why } = notes[key(one.id)] ?? {};
    const words = why ?? (passed(one) ? "" : (one.off ?? one.failure ?? unexplained(one)[0] ?? "The extension host stopped."));
    return `| ${index + 1} | [${cell(one.id)}](https://open-vsx.org/extension/${pathOf(one.id)}) | ${cell(one.version)} | ${outcome(one)} | ${cell(words)} |`;
  };
  const parts = {
    result: `**${results.filter(passed).length} of ${results.length} pass** (${date}). ${results.filter((one) => passed(one) && !one.errors.length).length} of them do so without any error, and ${results.filter((one) => passed(one) && one.errors.length).length} with errors that the remarks explain.`,
    table: ["| | Extension | Version | Result | Remarks |", "| --- | --- | --- | --- | --- |", ...results.map(row)].join("\n"),
    incompatible: Object.entries(Object.groupBy(incompatible, ({ reason }) => reason))
      .map(([reason, ones]) => `**${REASONS[reason]}**\n\n${ones.map(({ id, name, instead }) => `- ${name} (\`${id}\`)${instead.length ? `. Similar: ${instead.map((other) => `\`${other}\``).join(", ")}` : ""}`).join("\n")}`)
      .join("\n\n"),
  };
  let text = readFileSync(docs, "utf8");
  for (const [name, value] of Object.entries(parts)) {
    const [from, to] = [`<!-- ${name} -->`, `<!-- /${name} -->`];
    const [start, end] = [text.indexOf(from), text.indexOf(to)];
    if (start < 0 || end < start) throw new Error(`${docs} has no place for "${name}".`);
    text = `${text.slice(0, start + from.length)}\n${value}\n${text.slice(end)}`;
  }
  writeFileSync(docs, text);
  console.log(`${docs} has the result.`);
}

if (args[0] === "--list") await makeList();
else if (args[0] === "--docs") writeDocs();
else await run(args);
