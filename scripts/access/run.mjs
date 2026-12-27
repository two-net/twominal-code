// The accessibility run (SRS ACC-1 to ACC-5): starts the app, opens each view
// and looks at it (src/perf/access.ts).
//
//   npm run access                         everything
//   npm run access -- keys zoom            only these checks
//   npm run access -- --view=Search        only this view, also more than once
//   npm run access -- --no-build           with the app that was built last
//
// It uses the same build of the app as `npm run perf`, with folders of its
// own (scripts/perf/app.mjs). It needs the screen: what is behind another
// window has no focus. How all of this sounds in a screen reader, only a
// person can tell.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, cache, clear, end, fresh, keepTraces, logs, open, ours, picture, sleep, spelled } from "../perf/app.mjs";
import { source } from "../perf/data.mjs";
import { makePdf } from "../perf/pdf.mjs";

/** What each check sets, besides what every run has. */
const CHECKS = {
  dark: { check: "axe", what: "names, roles and contrast, dark" },
  light: { check: "axe", what: "names, roles and contrast, light", settings: { "twominal.appearance.mode": "light" } },
  // Without motion, what an element looks like with the focus is there at once.
  keys: { check: "keys", what: "keys and the focus", settings: { "twominal.motion.level": "off" } },
  // In a window that fits on a small screen.
  zoom: { check: "zoom", what: "everything in sight at zoom 3 and 5", settings: { "twominal.motion.level": "off" }, size: { width: 1024, height: 640 } },
  texts: { check: "texts", what: "texts that cannot be translated", settings: { "twominal.language": "pseudo", "twominal.motion.level": "off" } },
};

/** What is found and is right as it is, and why. */
const KNOWN = [
  // One gets to a setting by the search or the categories, to an agent by the search, and out of both with F6.
  { check: "keys", what: /^Tab stops \d+ times$/, where: /Settings|Agents/ },
  // What the project of this check, its tests, its notebook and its agent say.
  { check: "texts", view: /^Explorer$/, what: /: access$/ },
  { check: "texts", view: /^(Testing|Test Results)$/, what: /: adds \d numbers,/ },
  { check: "texts", view: /^Notebook$/, what: /: (, # Notes|Python)$/ },
  { check: "texts", view: /^(Agents|Harness)$/, what: /: (think The file may be empty\.|Look|Do|Check|Scripted)$/ },
  { check: "texts", view: /^Go to a file$/, what: /: (\.ts(, src)?|src)$/ },
  // Names of programs and extensions, the ids of commands, and the category in a manifest.
  { check: "texts", view: /^Terminal$/, what: /: (zsh|bash|pwsh|powershell|PowerShell)$/ },
  { check: "texts", view: /^Import$/, what: /: (VS Code|Support)$/ },
  { check: "texts", view: /^Keyboard Shortcuts$/, where: /^title of span\.keybinding-cell\.command/ },
  { check: "texts", view: /^Page of an extension$/, what: /: (Other|Base)$/ },
  { check: "texts", view: /^Running extensions$/, where: /^button\.link-button/ },
  { check: "texts", view: /^Commands$/, what: /: (Git|Vim):$/ },
  // UTF-8, LF, the language and the branch are names, and what is said about the language is from its extension.
  { check: "texts", what: /^Not translated: (main\*|UTF-8|LF|JSON|JSON Validation Status: .*)$/, where: /statusbar-item/ },
];

const args = process.argv.slice(2);
const only = args.flatMap((arg) => (arg.startsWith("--view=") ? [arg.slice(7)] : []));
const named = args.filter((arg) => !arg.startsWith("--"));
const unknown = named.filter((name) => !CHECKS[name]);
if (unknown.length) throw new Error(`There is no ${unknown.join(", ")}. There are ${Object.keys(CHECKS).join(", ")}.`);

const result = join(cache, "access.json");

/** A folder with something for each view. */
function makeProject() {
  const folder = join(cache, "access");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, "src"), { recursive: true });
  const project = spelled(realpathSync(folder));
  const write = (name, text) => writeFileSync(join(project, name), text);
  write(".gitignore", "/perf.json\n");
  write("src/files.ts", "export const readFile = async (path: string): Promise<string> => path;\n");
  write("src/big.ts", source(2000));
  write("src/changed.ts", source(200));
  write("broken.json", '{ "one": 1,, "two" }\n');
  write("picture.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="teal"/></svg>\n');
  const cell = (cell_type, text, more) => ({ cell_type, metadata: {}, source: [text], ...more });
  write("notes.ipynb", JSON.stringify({ cells: [cell("markdown", "# Notes"), cell("code", "1 + 1", { execution_count: 1, outputs: [{ output_type: "execute_result", execution_count: 1, data: { "text/plain": ["2"] }, metadata: {} }] })], metadata: { language_info: { name: "python" } }, nbformat: 4, nbformat_minor: 5 }, null, 1));
  write("form.pdf", makePdf({ pages: [["A form"], ["The second page"]], outline: [{ title: "Chapter 1", page: 1, below: [{ title: "Part 1", page: 2 }] }], links: true, form: true, calculated: true }));
  copyFileSync(join(import.meta.dirname, "../perf/video/clip.mp4"), join(project, "clip.mp4"));
  write("junk.mp4", "This is no video.\n");
  const git = (...rest) => execFileSync("git", ["-C", project, "-c", "user.name=Perf", "-c", "user.email=perf@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...rest]);
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "The project");
  write("src/changed.ts", source(200).split("\n").map((line, n) => (n % 9 === 8 ? `${line} // ${n}` : line)).join("\n"));
  write("src/new.ts", "export {};\n");
  return project;
}

async function look(name, project) {
  const { check, settings, size } = CHECKS[name];
  await fresh(project, settings, size);
  rmSync(result, { force: true });
  open(project, { scenario: `access-${check}`, result, only }, { again: !!size });
  for (let last = Date.now() + 120_000, seen = ""; ; await sleep(200)) {
    const text = existsSync(result) ? readFileSync(result, "utf8") : "";
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      // It is not there yet, or is being written.
    }
    if (answer?.found) {
      picture(`access-${name}`);
      return answer.found;
    }
    // As long as it goes from view to view.
    if (text !== seen) [seen, last] = [text, Date.now() + 120_000];
    if (Date.now() > last || (seen && !ours().length)) throw new Error(`The app has stopped${answer ? ` after "${answer.progress}"` : ""}. See ${logs}.`);
  }
}

build(args.includes("--no-build"));
let failed = false;
try {
  const project = makeProject();
  for (const name of named.length ? named : Object.keys(CHECKS)) {
    process.stdout.write(`${name} (${CHECKS[name].what})... `);
    try {
      const views = Object.entries(await look(name, project)).map(([view, found]) => [view, found.filter((one) => !KNOWN.some((known) => known.check === name && (!known.view || known.view.test(view)) && (!known.what || known.what.test(one.what)) && (!known.where || known.where.test(one.where))))]);
      const bad = views.filter(([, found]) => found.length);
      console.log(bad.length ? "" : `nothing to say about ${views.length} views.`);
      for (const [view, found] of bad) {
        failed = true;
        console.log(`  ${view}`);
        for (const [what, all] of Map.groupBy(found, (one) => one.what)) console.log(`    ${what}\n${all.slice(0, 4).map(({ where }) => `      ${where.replace(/\s+/g, " ").slice(0, 180)}`).join("\n")}${all.length > 4 ? `\n      … and ${all.length - 4} more` : ""}`);
      }
    } catch (error) {
      failed = true;
      console.log(`FAILED. ${error.message}`);
      keepTraces(`access-${name}`);
    }
  }
} finally {
  await end();
  rmSync(result, { force: true });
  clear({ keepLogs: true });
}
process.exit(failed ? 1 : 0);
