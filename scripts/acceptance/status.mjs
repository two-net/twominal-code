// What holds of the acceptance criteria (SRS §7), on which system, for one
// version of the app. The results of runs that a test cannot repeat are in
// results.json: those runs write it with `--docs`.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { matrix, root, runs, scenariosOf } from "./matrix.mjs";

export const SYSTEMS = { darwin: "macOS", win32: "Windows", linux: "Linux" };
/** What each of the four profiles has to have done. */
export const STEPS = { install: "installed from the registry", signIn: "signed in", prompt: "prompted", approve: "an edit approved", review: "reviewed", accept: "accepted" };
export const PROFILES = { claude: "Claude", gemini: "Gemini", gpt: "GPT", grok: "Grok" };
/** Of 100 extensions (EXT-13). */
export const ENOUGH = 95;

const file = join(root, "scripts/acceptance/results.json");
export const version = () => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const results = () => JSON.parse(readFileSync(file, "utf8"));

/** What is tried: the version and the commit. A run asks for it when it begins, as somebody may go on working meanwhile. */
export function tried() {
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  // The results themselves, and the pages made of them, do not make it another app.
  const changed = git("status", "--porcelain", "--", "src", "src-tauri", "package.json", "package-lock.json") !== "";
  return { version: version(), commit: `${git("rev-parse", "--short=7", "HEAD")}${changed ? ", with changes" : ""}` };
}

/** Keeps what a run has found on this system. */
export function keep(run, tried, found, system = process.platform) {
  const all = results();
  all[run] = { ...all[run], [system]: { ...tried, date: new Date().toISOString().slice(0, 10), ...found } };
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
}

const list = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * The criteria, each with what is open on each system: nothing, if it holds
 * there. `found` says what it holds with.
 */
export function status({ of = version(), kept = results(), rows = matrix() } = {}) {
  const everywhere = (open, found) => Object.fromEntries(Object.keys(SYSTEMS).map((system) => [system, { open, found }]));
  /** Looks at the result of a run on each system. */
  const each = (run, judge) =>
    Object.fromEntries(
      Object.keys(SYSTEMS).map((system) => {
        const result = kept[run]?.[system];
        if (!result) return [system, { open: "not tried" }];
        if (result.version !== of) return [system, { open: `not tried with ${of}, only with ${result.version}` }];
        return [system, { open: judge(result), found: `${result.date}, ${result.commit}` }];
      }),
    );
  const untested = rows.filter(({ priority, tests }) => priority === "M" && !tests.length).map(({ id }) => id);
  // It is tried in a container, so once for all systems.
  const compat = Object.values(kept.compat ?? {}).find((one) => one.version === of);
  return [
    { name: "Every **M** requirement has a test that passes", systems: everywhere(untested.length ? `${list(untested)} without a test` : "", `${rows.filter(({ priority }) => priority === "M").length} requirements`) },
    {
      name: `At least ${ENOUGH} of 100 extensions work`,
      systems: everywhere(!compat ? `not tried with ${of}` : compat.passed < ENOUGH ? `only ${compat.passed}` : "", compat && `${compat.passed}, ${compat.date}, ${compat.commit}`),
    },
    {
      name: "Each agent profile is installed, signed in, prompted, and its edit approved, reviewed and accepted",
      systems: each("agents", ({ profiles = {} }) =>
        Object.entries(PROFILES)
          .flatMap(([id, name]) => {
            const missing = Object.keys(STEPS).filter((step) => profiles[id]?.steps?.[step] !== true);
            return missing.length === Object.keys(STEPS).length ? [`${name} not tried`] : missing.length ? [`${name}, not shown: ${list(missing.map((step) => STEPS[step]))}`] : [];
          })
          .join("; "),
      ),
    },
    { name: "Two lanes of different agents exchange a message", systems: each("agents", ({ lanes }) => (lanes?.passed === true ? "" : "not shown")) },
    {
      name: "The performance targets are met",
      systems: each("perf", ({ missed, scenarios = [] }) => {
        const left = scenariosOf("perf").filter((one) => runs().perf[one] && !scenarios.includes(one));
        return [missed?.length && `${list(missed)} missed`, left.length && `${list(left)} not measured`].filter(Boolean).join("; ");
      }),
    },
  ];
}

/** What is open, in one line each. */
export const openOf = (criteria) => criteria.flatMap(({ name, systems }, i) => [...Map.groupBy(Object.entries(systems).filter(([, { open }]) => open), ([, { open }]) => open)].map(([open, at]) => `${i + 1}. ${name.replaceAll("**", "")}. ${at.length === 3 ? "All systems" : list(at.map(([system]) => SYSTEMS[system]))}: ${open}.`));

// ---- The page ----

const page = join(root, "docs/acceptance.md");
const link = (name) => `[${name.split("/").at(-1)}](../${name})`;

function statusTable(criteria) {
  const cell = ({ open }) => (open ? `open: ${open}` : "holds");
  return [`For version ${version()}:`, "", `| | Criterion | ${Object.values(SYSTEMS).join(" | ")} |`, "| --- | --- | --- | --- | --- |", ...criteria.map(({ name, systems }, i) => `| ${i + 1} | ${name} | ${Object.keys(SYSTEMS).map((system) => cell(systems[system])).join(" | ")} |`)].join("\n");
}

function matrixTables(rows) {
  const tables = [...Map.groupBy(rows, ({ heading }) => heading)].map(([heading, inside]) => {
    const row = ({ id, priority, tests }) => {
      const files = [...new Set(tests.filter(({ run }) => !run).map(({ file }) => file))].map(link);
      const programs = tests.filter(({ run }) => run).map(({ run }) => `\`${run}\``);
      // Not on every system, if that is true of each of them.
      const some = tests.length && tests.every((one) => one.some) ? " (not on every system)" : "";
      return `| ${id} | ${priority} | ${[...programs, ...files].join(", ") || "none"}${some} |`;
    };
    return [`### ${heading}`, "", "| | | Tested by |", "| --- | --- | --- |", ...inside.map(row)].join("\n");
  });
  return tables.join("\n\n");
}

/** The page with what is between its marks made anew. */
export function pageNow(text = readFileSync(page, "utf8")) {
  for (const [name, part] of Object.entries({ status: statusTable(status()), matrix: matrixTables(matrix()) })) {
    const [start, stop] = [text.indexOf(`<!-- ${name} -->`), text.indexOf(`<!-- /${name} -->`)];
    if (start < 0 || stop < start) throw new Error(`${page} has no place for "${name}".`);
    text = `${text.slice(0, start)}<!-- ${name} -->\n${part}\n${text.slice(stop)}`;
  }
  return text;
}
export const writePage = () => writeFileSync(page, pageNow());
